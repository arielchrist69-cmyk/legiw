import crypto from 'node:crypto';
import { db, generateId, getCheckoutLockPool, logActivity, nowIso } from './db.ts';
import {
  createSasPayCheckoutSession,
  fetchSasPaySessionStatus,
  getSasPayConfigStatus,
  MOBILE_MONEY_OPERATORS,
  SASPAY_PLANS,
  verifySasPayWebhookRequest,
  type FetchLike,
  type SasPayCurrency,
  type SasPayMethod,
} from './saspay.ts';

const STATUS_CHECK_COOLDOWN_MS = 5_000;
const CHECKOUT_DEDUP_WINDOW_MS = 45_000;
const SUBSCRIPTION_DURATION_MS = 30 * 86_400_000;
const CHECKOUT_LOCK_MAX_WAIT_MS = 16_000;

export class SasPayValidationError extends Error {
  statusCode: number;
  readonly isBusinessValidation = true;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'SasPayValidationError';
    this.statusCode = statusCode;
  }
}

export interface AdvisoryLockClientLike {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[]
  ): Promise<{ rows: T[] }>;
  release(destroy?: boolean | Error): void;
}

export async function releaseCheckoutAdvisoryLock(
  client: AdvisoryLockClientLike,
  lockKey: string
): Promise<{ unlocked: boolean; destroyed: boolean }> {
  let unlocked = false;
  let destroyConnection = false;
  try {
    const res = await client.query<{ unlocked?: boolean }>(
      'SELECT pg_advisory_unlock(hashtextextended($1, 0)) AS unlocked',
      [lockKey]
    );
    unlocked = Boolean(res.rows[0]?.unlocked);
    if (!unlocked) {
      destroyConnection = true;
    }
  } catch {
    destroyConnection = true;
  }
  // Destroy the connection if unlock failed or returned false so PostgreSQL drops the session lock
  client.release(destroyConnection);
  return { unlocked, destroyed: destroyConnection };
}

export type PublicSasPayTransaction = Omit<SasPayTransactionRow, 'raw_payload'> & {
  client_name?: string | null;
};

export function sanitizeSasPayTransactionForClient<T extends { raw_payload?: unknown }>(
  tx: T
): Omit<T, 'raw_payload'> {
  const { raw_payload: _omitted, ...safe } = tx;
  return safe;
}

export interface SasPayTransactionRow {
  id: string;
  company_id: string;
  user_id: string;
  reference: string;
  provider_tx_id: string;
  checkout_session_id: string;
  saspay_tx_id: string;
  checkout_url: string;
  tx_type: string;
  client_id: string | null;
  conversation_id: string | null;
  plan_id: string;
  description: string;
  amount: number;
  currency: string;
  country: string;
  payment_method: string;
  operator_label: string;
  ussd_code: string;
  customer_phone: string;
  customer_email: string;
  status: string;
  mode: string;
  failure_reason: string;
  paid_at: string | null;
  subscription_start_at: string | null;
  subscription_end_at: string | null;
  last_status_check_at: string | null;
  raw_payload: string;
  created_at: string;
  updated_at: string;
}

export interface CreateReplyDeskCheckoutParams {
  companyId: string;
  companyName: string;
  userId: string;
  userFullName: string;
  userEmail: string;
  txType: 'subscription' | 'client_payment';
  planId: 'pro' | 'enterprise' | '';
  currency: SasPayCurrency;
  country: string;
  paymentMethod: SasPayMethod;
  customerPhone: string;
  customerEmail: string;
  description?: string;
  customAmount?: number;
  clientId?: string | null;
  conversationId?: string | null;
  returnUrl: string;
  fetchImpl?: FetchLike;
}

export async function initiateReplyDeskSasPayCheckout(params: CreateReplyDeskCheckoutParams) {
  const status = getSasPayConfigStatus();
  if (!status.secretKeyConfigured) {
    const err = new Error(
      'SasPay non configuré : définissez SASPAY_SECRET_KEY côté serveur.'
    ) as Error & { code?: string; statusCode?: number };
    err.code = 'SASPAY_NOT_CONFIGURED';
    err.statusCode = 503;
    throw err;
  }

  let amount = 0;
  let description = '';
  let effectivePlanId = '';

  if (params.txType === 'subscription') {
    const plan = SASPAY_PLANS.find(
      (p) => (p.id === 'pro' || p.id === 'enterprise') && p.id === params.planId
    );
    if (!plan) {
      const err = new Error('Offre d’abonnement LEGIW invalide.') as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }
    effectivePlanId = plan.id;
    amount = params.currency === 'EUR' ? plan.priceEur : plan.priceXaf;
    description = `LEGIW - Abonnement mensuel ${plan.name}`;
  } else {
    const rawAmount = Number(params.customAmount);
    if (!Number.isFinite(rawAmount) || rawAmount < 100 || rawAmount > 50_000_000) {
      const err = new Error('Montant invalide (minimum 100).') as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }
    amount = Math.round(rawAmount);
    description = (params.description || '').trim() || 'LEGIW - Règlement facture client';
  }

  const normalizedClientId =
    params.txType === 'client_payment' ? params.clientId || null : null;
  const normalizedConversationId =
    params.txType === 'client_payment' ? params.conversationId || null : null;

  const dedupKey = `${params.companyId}:${params.userId}:${params.txType}:${effectivePlanId}:${amount}:${params.currency}:${normalizedClientId || ''}:${normalizedConversationId || ''}`;
  const lockKey = `saspay_checkout:${dedupKey}`;

  const findExistingPending = async (): Promise<SasPayTransactionRow | undefined> => {
    const cutoffIso = new Date(Date.now() - CHECKOUT_DEDUP_WINDOW_MS).toISOString();
    return db.queryOne<SasPayTransactionRow>(
      `SELECT id, company_id, user_id, reference, provider_tx_id, checkout_session_id,
              saspay_tx_id, checkout_url, tx_type, client_id, conversation_id, plan_id,
              description, amount, currency, country, payment_method, operator_label,
              ussd_code, customer_phone, customer_email, status, mode, failure_reason,
              paid_at, subscription_start_at, subscription_end_at, last_status_check_at,
              created_at, updated_at
       FROM saspay_transactions
       WHERE company_id = $1 AND user_id = $2 AND tx_type = $3 AND plan_id = $4
         AND amount = $5 AND currency = $6
         AND client_id IS NOT DISTINCT FROM $7::text
         AND conversation_id IS NOT DISTINCT FROM $8::text
         AND status = 'pending'
         AND checkout_url <> '' AND created_at >= $9::timestamptz
       ORDER BY created_at DESC LIMIT 1`,
      [
        params.companyId,
        params.userId,
        params.txType,
        effectivePlanId,
        amount,
        params.currency,
        normalizedClientId,
        normalizedConversationId,
        cutoffIso,
      ]
    );
  };

  // Shared multi-instance advisory lock in PostgreSQL without holding a connection during retry waits
  const lockStartMs = Date.now();
  let lockClient: import('pg').PoolClient | null = null;
  let attempt = 0;
  while (!lockClient) {
    const existingPending = await findExistingPending();
    if (existingPending) {
      return {
        transaction: sanitizeSasPayTransactionForClient(existingPending),
        sessionId: existingPending.checkout_session_id,
        checkoutUrl: existingPending.checkout_url,
        mode: existingPending.mode,
        deduplicated: true,
      };
    }

    const candidate = await getCheckoutLockPool().connect();
    try {
      const lockRes = await candidate.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS acquired',
        [lockKey]
      );
      if (lockRes.rows[0]?.acquired) {
        lockClient = candidate;
        break;
      }
      candidate.release();
    } catch (err) {
      candidate.release(true);
      throw err;
    }

    if (Date.now() - lockStartMs >= CHECKOUT_LOCK_MAX_WAIT_MS) {
      const err = new Error(
        'Une création de session SasPay est déjà en cours pour cette offre. Veuillez patienter.'
      ) as Error & { statusCode?: number };
      err.statusCode = 409;
      throw err;
    }

    const backoffMs = Math.min(400, 200 + attempt * 50);
    attempt += 1;
    await new Promise((resolve) => setTimeout(resolve, backoffMs));
  }

  try {
    // Re-check deduplication window once advisory lock is held
    const existingPending = await findExistingPending();
    if (existingPending) {
      return {
        transaction: sanitizeSasPayTransactionForClient(existingPending),
        sessionId: existingPending.checkout_session_id,
        checkoutUrl: existingPending.checkout_url,
        mode: existingPending.mode,
        deduplicated: true,
      };
    }

    const reference = `SP-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const operator = MOBILE_MONEY_OPERATORS[params.paymentMethod];

    const session = await createSasPayCheckoutSession(
      {
        amount,
        currency: params.currency,
        description,
        country: params.country,
        customerEmail: params.customerEmail,
        customerName: params.userFullName,
        returnUrl: params.returnUrl,
        metadata: {
          user_id: params.userId,
          company_id: params.companyId,
          plan_id: effectivePlanId,
          reference,
        },
      },
      params.fetchImpl
    );

    const txId = generateId('tx');
    const now = nowIso();
    await db.execute(
      `INSERT INTO saspay_transactions (
        id, company_id, user_id, reference, provider_tx_id, checkout_session_id,
        saspay_tx_id, checkout_url, tx_type, client_id, conversation_id, plan_id,
        description, amount, currency, country, payment_method, operator_label,
        ussd_code, customer_phone, customer_email, status, mode, failure_reason,
        raw_payload, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, '', $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, 'pending', $21, '', $22, $23, $24)`,
      [
        txId,
        params.companyId,
        params.userId,
        reference,
        session.sessionId,
        session.sessionId,
        session.checkoutUrl,
        params.txType,
        params.clientId || null,
        params.conversationId || null,
        effectivePlanId,
        description,
        amount,
        params.currency,
        params.country,
        params.paymentMethod,
        operator.label,
        operator.ussdCode,
        params.customerPhone,
        params.customerEmail,
        status.environment === 'production' ? 'live' : 'sandbox',
        session.rawPayload,
        now,
        now,
      ]
    );

    if (params.txType === 'client_payment' && params.conversationId) {
      const msgBody = `Lien de paiement SasPay créé (${amount.toLocaleString('fr-FR')} ${params.currency}) pour "${description}". Référence : ${reference}.`;
      await db.execute(
        `INSERT INTO messages (id, company_id, conversation_id, sender_type, sender_name, sender_user_id, message_type, body, created_at)
         VALUES ($1, $2, $3, 'agent', $4, $5, 'reply', $6, $7)`,
        [
          generateId('msg'),
          params.companyId,
          params.conversationId,
          params.userFullName,
          params.userId,
          msgBody,
          now,
        ]
      );
      await db.execute(
        'UPDATE conversations SET last_message_preview = $1, last_message_at = $2 WHERE id = $3',
        [msgBody.slice(0, 140), now, params.conversationId]
      );
    }

    await logActivity(
      params.companyId,
      params.userFullName,
      'saspay_initiated',
      `Session checkout SasPay ${reference} créée (${status.environment})`
    );

    const transaction = await db.queryOne<PublicSasPayTransaction>(
      `SELECT tx.id, tx.company_id, tx.user_id, tx.reference, tx.provider_tx_id, tx.checkout_session_id,
              tx.saspay_tx_id, tx.checkout_url, tx.tx_type, tx.client_id, tx.conversation_id, tx.plan_id,
              tx.description, tx.amount, tx.currency, tx.country, tx.payment_method, tx.operator_label,
              tx.ussd_code, tx.customer_phone, tx.customer_email, tx.status, tx.mode, tx.failure_reason,
              tx.paid_at, tx.subscription_start_at, tx.subscription_end_at, tx.last_status_check_at,
              tx.created_at, tx.updated_at,
              cl.full_name AS client_name
       FROM saspay_transactions tx
       LEFT JOIN clients cl ON cl.id = tx.client_id
       WHERE tx.id = $1`,
      [txId]
    );

    return {
      transaction,
      sessionId: session.sessionId,
      checkoutUrl: session.checkoutUrl,
      mode: status.environment === 'production' ? 'live' : 'sandbox',
      deduplicated: false,
    };
  } finally {
    await releaseCheckoutAdvisoryLock(lockClient, lockKey);
  }
}

export interface ActivationOutcome {
  duplicate: boolean;
  activated: boolean;
  transaction: SasPayTransactionRow;
  subscriptionStartAt?: string | null;
  subscriptionEndAt?: string | null;
}

export async function applyConfirmedSasPayPayment(params: {
  txId: string;
  saspayTxId: string;
  paidAt: string | null;
  rawPayload: string;
  verifiedAmount?: number | null;
  verifiedCurrency?: string;
}): Promise<ActivationOutcome> {
  const now = nowIso();
  const effectivePaidAt = params.paidAt || now;
  const effectiveTxKey = params.saspayTxId.trim();

  if (!effectiveTxKey) {
    throw new SasPayValidationError('Identifiant unique de transaction SasPay manquant.');
  }

  const runActivationTx = () =>
    db.withTransaction(async (pgTx) => {
      const tx = await pgTx.queryOne<SasPayTransactionRow>(
        'SELECT * FROM saspay_transactions WHERE id = $1 FOR UPDATE',
        [params.txId]
      );

      if (!tx) {
        throw new SasPayValidationError('Transaction introuvable.', 404);
      }

      // Validate amount & currency against server-created transaction
      if (
        params.verifiedAmount !== undefined &&
        params.verifiedAmount !== null &&
        Math.round(params.verifiedAmount) !== Math.round(tx.amount)
      ) {
        throw new SasPayValidationError(
          'Montant du paiement incohérent avec la session créée côté serveur.'
        );
      }
      if (
        params.verifiedCurrency &&
        params.verifiedCurrency.toUpperCase() !== tx.currency.toUpperCase()
      ) {
        throw new SasPayValidationError(
          'Devise du paiement incohérente avec la session créée côté serveur.'
        );
      }

    // Strict idempotency check: already finalized or same saspay_tx_id already processed
    const existingSub = await pgTx.queryOne<{ id: string }>(
      'SELECT id FROM subscriptions WHERE saspay_tx_id = $1',
      [effectiveTxKey]
    );

    const existingTxWithId = await pgTx.queryOne<{ id: string }>(
      'SELECT id FROM saspay_transactions WHERE saspay_tx_id = $1 AND id <> $2',
      [effectiveTxKey, tx.id]
    );

    if (tx.status === 'succeeded' || existingSub || existingTxWithId) {
      return {
        duplicate: true,
        activated: false,
        transaction: tx,
        subscriptionStartAt: tx.subscription_start_at,
        subscriptionEndAt: tx.subscription_end_at,
      };
    }

    let startsAt: string | null = null;
    let endsAt: string | null = null;
    let activated = false;

    if (
      tx.tx_type === 'subscription' &&
      (tx.plan_id === 'pro' || tx.plan_id === 'enterprise')
    ) {
      const company = await pgTx.queryOne<{
        plan: string;
        plan_status: string;
        next_billing_at: string | null;
      }>('SELECT plan, plan_status, next_billing_at FROM companies WHERE id = $1 FOR UPDATE', [
        tx.company_id,
      ]);

      const currentEndMs =
        company?.plan === tx.plan_id &&
        company?.plan_status === 'active' &&
        company?.next_billing_at
          ? new Date(company.next_billing_at).getTime()
          : 0;

      const startMs = currentEndMs > Date.now() ? currentEndMs : Date.now();
      startsAt = new Date(startMs).toISOString();
      endsAt = new Date(startMs + SUBSCRIPTION_DURATION_MS).toISOString();

      await pgTx.execute(
        `INSERT INTO subscriptions (
          id, company_id, user_id, plan_id, status, saspay_session_id,
          saspay_tx_id, reference, amount, currency, paid_at, starts_at,
          ends_at, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, 'active', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          generateId('sub'),
          tx.company_id,
          tx.user_id,
          tx.plan_id,
          tx.checkout_session_id || tx.reference,
          effectiveTxKey,
          tx.reference,
          tx.amount,
          tx.currency,
          effectivePaidAt,
          startsAt,
          endsAt,
          now,
          now,
        ]
      );

      await pgTx.execute(
        `UPDATE companies
         SET plan = $1, plan_status = 'active', next_billing_at = $2, updated_at = $3
         WHERE id = $4`,
        [tx.plan_id, endsAt, now, tx.company_id]
      );

      activated = true;
    }

    await pgTx.execute(
      `UPDATE saspay_transactions
       SET status = 'succeeded',
           saspay_tx_id = $1,
           provider_tx_id = $2,
           paid_at = $3,
           subscription_start_at = $4,
           subscription_end_at = $5,
           failure_reason = '',
           raw_payload = $6,
           updated_at = $7
       WHERE id = $8`,
      [
        effectiveTxKey,
        effectiveTxKey,
        effectivePaidAt,
        startsAt,
        endsAt,
        params.rawPayload.slice(0, 4000),
        now,
        tx.id,
      ]
    );

    if (tx.conversation_id) {
      await pgTx.execute(
        `INSERT INTO messages (id, company_id, conversation_id, sender_type, sender_name, sender_user_id, message_type, body, created_at)
         VALUES ($1, $2, $3, 'system', 'SasPay', NULL, 'internal_note', $4, $5)`,
        [
          generateId('msg'),
          tx.company_id,
          tx.conversation_id,
          `Paiement SasPay ${tx.reference} confirmé (${tx.amount.toLocaleString('fr-FR')} ${tx.currency}). Transaction : ${effectiveTxKey}.`,
          now,
        ]
      );
    }

    await logActivity(
      tx.company_id,
      'SasPay Webhook',
      'saspay_succeeded',
      `Paiement ${tx.reference} confirmé (${effectiveTxKey})${activated ? ` · Plan ${tx.plan_id} activé` : ''}`,
      pgTx
    );

    const updatedTx = (await pgTx.queryOne<SasPayTransactionRow>(
      'SELECT * FROM saspay_transactions WHERE id = $1',
      [tx.id]
    )) as SasPayTransactionRow;

    return {
      duplicate: false,
      activated,
      transaction: updatedTx,
      subscriptionStartAt: startsAt,
      subscriptionEndAt: endsAt,
    };
  });

  try {
    return await runActivationTx();
  } catch (err) {
    const pgCode =
      typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
    if (pgCode === '23505') {
      // Check in a fresh read whether this saspay_tx_id was concurrently committed (idempotent duplicate)
      const existingSub = await db.queryOne<{ id: string }>(
        'SELECT id FROM subscriptions WHERE saspay_tx_id = $1',
        [effectiveTxKey]
      );
      const existingTx = await db.queryOne<SasPayTransactionRow>(
        'SELECT * FROM saspay_transactions WHERE saspay_tx_id = $1 OR id = $2 LIMIT 1',
        [effectiveTxKey, params.txId]
      );
      if (existingSub || existingTx?.saspay_tx_id === effectiveTxKey || existingTx?.status === 'succeeded') {
        return {
          duplicate: true,
          activated: false,
          transaction: existingTx as SasPayTransactionRow,
          subscriptionStartAt: existingTx?.subscription_start_at || null,
          subscriptionEndAt: existingTx?.subscription_end_at || null,
        };
      }
    }
    throw err;
  }
}

export async function recordNonSuccessSasPayOutcome(params: {
  txId: string;
  outcome: 'failed' | 'cancelled';
  saspayTxId?: string;
  failureReason?: string;
  rawPayload: string;
}): Promise<{ updated: boolean; duplicate: boolean; transaction: SasPayTransactionRow }> {
  const now = nowIso();
  return db.withTransaction(async (pgTx) => {
    const tx = await pgTx.queryOne<SasPayTransactionRow>(
      'SELECT * FROM saspay_transactions WHERE id = $1 FOR UPDATE',
      [params.txId]
    );
    if (!tx) {
      throw new SasPayValidationError('Transaction introuvable.', 404);
    }

    // Never downgrade an already succeeded payment or re-process an identical non-success state
    if (tx.status === 'succeeded' || tx.status === params.outcome) {
      return { updated: false, duplicate: true, transaction: tx };
    }

    const txKey = (params.saspayTxId || '').trim();
    if (txKey) {
      const collision = await pgTx.queryOne<{ id: string }>(
        'SELECT id FROM saspay_transactions WHERE saspay_tx_id = $1 AND id <> $2',
        [txKey, tx.id]
      );
      if (collision) {
        return { updated: false, duplicate: true, transaction: tx };
      }
    }

    const reason =
      (params.failureReason || '').trim() ||
      (params.outcome === 'cancelled'
        ? 'Paiement annulé par le client sur SasPay.'
        : 'Paiement refusé ou expiré sur SasPay.');

    await pgTx.execute(
      `UPDATE saspay_transactions
       SET status = $1,
           saspay_tx_id = CASE WHEN $2::text <> '' THEN $2::text ELSE saspay_tx_id END,
           failure_reason = $3,
           raw_payload = $4,
           updated_at = $5
       WHERE id = $6`,
      [
        params.outcome,
        txKey,
        reason.slice(0, 240),
        params.rawPayload.slice(0, 4000),
        now,
        tx.id,
      ]
    );

    await logActivity(
      tx.company_id,
      'SasPay Webhook',
      `saspay_${params.outcome}`,
      `Paiement ${tx.reference} ${params.outcome === 'cancelled' ? 'annulé' : 'échoué'}`,
      pgTx
    );

    const updatedTx = (await pgTx.queryOne<SasPayTransactionRow>(
      'SELECT * FROM saspay_transactions WHERE id = $1',
      [tx.id]
    )) as SasPayTransactionRow;

    return { updated: true, duplicate: false, transaction: updatedTx };
  });
}

export async function processSasPayWebhook(params: {
  rawBody: string;
  signatureHeader: string | undefined;
  timestampHeader: string | undefined;
  eventHeader: string | undefined;
  parsedBody: Record<string, unknown> | null;
  nowSeconds?: number;
  applyPaymentFn?: typeof applyConfirmedSasPayPayment;
  recordNonSuccessFn?: typeof recordNonSuccessSasPayOutcome;
  lookupTxFn?: (sessionId: string, reference: string) => Promise<SasPayTransactionRow | undefined>;
  hasProcessedTxFn?: (saspayTxId: string) => Promise<boolean>;
}): Promise<{
  statusCode: number;
  body: Record<string, unknown>;
}> {
  const verification = verifySasPayWebhookRequest({
    rawBody: params.rawBody,
    signatureHeader: params.signatureHeader,
    timestampHeader: params.timestampHeader,
    eventHeader: params.eventHeader,
    parsedBody: params.parsedBody,
    nowSeconds: params.nowSeconds,
  });

  if (!verification.valid || !verification.event) {
    return {
      statusCode: verification.statusCode || 401,
      body: { error: verification.reason || 'Webhook SasPay refusé.' },
    };
  }

  const event = verification.event;
  if (event === 'webhook.test') {
    return {
      statusCode: 200,
      body: { received: true, event: 'webhook.test' },
    };
  }

  if (
    event !== 'transaction.success' &&
    event !== 'transaction.failed' &&
    event !== 'transaction.cancelled'
  ) {
    // Ignore payout/disbursement or non-subscribed events safely
    return {
      statusCode: 200,
      body: { received: true, ignored: true, event },
    };
  }

  const payload = params.parsedBody!;
  const dataNode =
    payload.data && typeof payload.data === 'object'
      ? (payload.data as Record<string, unknown>)
      : payload;
  const metaNode =
    dataNode.metadata && typeof dataNode.metadata === 'object'
      ? (dataNode.metadata as Record<string, unknown>)
      : payload.metadata && typeof payload.metadata === 'object'
        ? (payload.metadata as Record<string, unknown>)
        : {};

  const sessionId = String(
    dataNode.checkout_session_id ||
      dataNode.session_id ||
      payload.checkout_session_id ||
      payload.session_id ||
      ''
  ).trim();

  const reference = String(
    dataNode.reference || metaNode.reference || payload.reference || ''
  ).trim();

  const saspayTxId = String(
    dataNode.transaction_id ||
      dataNode.saspay_tx_id ||
      dataNode.id ||
      payload.transaction_id ||
      ''
  ).trim();

  // Cross-verify against a server-created checkout session in PostgreSQL; NEVER activate from untrusted metadata alone
  let tx: SasPayTransactionRow | undefined;
  if (params.lookupTxFn) {
    tx = await params.lookupTxFn(sessionId, reference);
  } else {
    if (sessionId) {
      tx = await db.queryOne<SasPayTransactionRow>(
        'SELECT * FROM saspay_transactions WHERE checkout_session_id = $1',
        [sessionId]
      );
    }
    if (!tx && reference) {
      tx = await db.queryOne<SasPayTransactionRow>(
        'SELECT * FROM saspay_transactions WHERE reference = $1',
        [reference]
      );
    }
  }

  if (!tx) {
    return {
      statusCode: 404,
      body: { error: 'Session de paiement introuvable côté serveur.' },
    };
  }

  const metaCompanyId = typeof metaNode.company_id === 'string' ? metaNode.company_id.trim() : '';
  const metaUserId = typeof metaNode.user_id === 'string' ? metaNode.user_id.trim() : '';
  const metaPlanId = typeof metaNode.plan_id === 'string' ? metaNode.plan_id.trim() : '';
  if (
    (metaCompanyId && metaCompanyId !== tx.company_id) ||
    (metaUserId && tx.user_id && metaUserId !== tx.user_id) ||
    (metaPlanId && tx.plan_id && metaPlanId !== tx.plan_id)
  ) {
    return {
      statusCode: 400,
      body: { error: 'Métadonnées du webhook incohérentes avec la session créée côté serveur.' },
    };
  }

  if (event === 'transaction.success') {
    const rawAmount = dataNode.amount !== undefined ? Number(dataNode.amount) : null;
    const rawCurrency =
      typeof dataNode.currency === 'string' ? dataNode.currency.trim().toUpperCase() : '';
    const paidAt =
      typeof dataNode.paid_at === 'string' && dataNode.paid_at ? dataNode.paid_at : null;

    if (!saspayTxId) {
      return {
        statusCode: 400,
        body: { error: 'Identifiant unique de transaction SasPay manquant.' },
      };
    }

    try {
      const applyPayment = params.applyPaymentFn ?? applyConfirmedSasPayPayment;
      const outcome = await applyPayment({
        txId: tx.id,
        saspayTxId,
        paidAt,
        rawPayload: params.rawBody,
        verifiedAmount: rawAmount !== null && Number.isFinite(rawAmount) ? rawAmount : null,
        verifiedCurrency: rawCurrency,
      });

      return {
        statusCode: 200,
        body: {
          received: true,
          event,
          duplicate: outcome.duplicate,
          activated: outcome.activated,
          subscriptionStartAt: outcome.subscriptionStartAt || null,
          subscriptionEndAt: outcome.subscriptionEndAt || null,
        },
      };
    } catch (err) {
      if (err instanceof SasPayValidationError) {
        return {
          statusCode: err.statusCode,
          body: {
            code: 'SASPAY_VALIDATION_ERROR',
            error: err.message,
          },
        };
      }

      const pgCode =
        typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
      if (pgCode === '23505') {
        const alreadyProcessed = params.hasProcessedTxFn
          ? await params.hasProcessedTxFn(saspayTxId).catch(() => false)
          : Boolean(
              await db
                .queryOne<{ id: string }>(
                  'SELECT id FROM subscriptions WHERE saspay_tx_id = $1 UNION ALL SELECT id FROM saspay_transactions WHERE saspay_tx_id = $1 LIMIT 1',
                  [saspayTxId]
                )
                .catch(() => undefined)
            );
        if (alreadyProcessed) {
          return {
            statusCode: 200,
            body: {
              received: true,
              event,
              duplicate: true,
              activated: false,
            },
          };
        }
      }

      console.error(
        `[SASPAY_WEBHOOK_DB_ERROR] tx=${tx.id} code=${String(pgCode || 'unknown')} message=${err instanceof Error ? err.message : 'unexpected'}`
      );
      return {
        statusCode: 500,
        body: {
          code: 'INTERNAL_ERROR',
          error: 'Erreur interne lors du traitement du webhook SasPay.',
        },
      };
    }
  }

  const outcomeName = event === 'transaction.cancelled' ? 'cancelled' : 'failed';
  const failureReason = String(
    dataNode.failure_reason || dataNode.reason || dataNode.message || ''
  ).trim();

  try {
    const recordOutcome = params.recordNonSuccessFn ?? recordNonSuccessSasPayOutcome;
    const nonSuccess = await recordOutcome({
      txId: tx.id,
      outcome: outcomeName,
      saspayTxId,
      failureReason,
      rawPayload: params.rawBody,
    });

    return {
      statusCode: 200,
      body: {
        received: true,
        event,
        duplicate: nonSuccess.duplicate,
        activated: false,
        status: nonSuccess.transaction.status,
      },
    };
  } catch (err) {
    if (err instanceof SasPayValidationError) {
      return {
        statusCode: err.statusCode,
        body: {
          code: 'SASPAY_VALIDATION_ERROR',
          error: err.message,
        },
      };
    }

    const pgCode =
      typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
    if (pgCode === '23505' && saspayTxId) {
      const alreadyProcessed = params.hasProcessedTxFn
        ? await params.hasProcessedTxFn(saspayTxId).catch(() => false)
        : Boolean(
            await db
              .queryOne<{ id: string }>(
                'SELECT id FROM saspay_transactions WHERE saspay_tx_id = $1 LIMIT 1',
                [saspayTxId]
              )
              .catch(() => undefined)
          );
      if (alreadyProcessed) {
        return {
          statusCode: 200,
          body: {
            received: true,
            event,
            duplicate: true,
            activated: false,
          },
        };
      }
    }

    console.error(
      `[SASPAY_WEBHOOK_DB_ERROR] tx=${tx.id} code=${String(pgCode || 'unknown')} message=${err instanceof Error ? err.message : 'unexpected'}`
    );
    return {
      statusCode: 500,
      body: {
        code: 'INTERNAL_ERROR',
        error: 'Erreur interne lors du traitement du webhook SasPay.',
      },
    };
  }
}

export async function verifySasPayCheckoutSessionStatus(params: {
  companyId: string;
  sessionId: string;
  fetchImpl?: FetchLike;
}) {
  const gate = await db.withTransaction(async (pgTx) => {
    const tx = await pgTx.queryOne<SasPayTransactionRow>(
      'SELECT * FROM saspay_transactions WHERE company_id = $1 AND checkout_session_id = $2 FOR UPDATE',
      [params.companyId, params.sessionId]
    );

    if (!tx) {
      const err = new Error('Session de paiement SasPay introuvable.') as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }

    if (tx.status === 'succeeded' || tx.status === 'failed' || tx.status === 'cancelled') {
      return {
        proceed: false as const,
        cached: true,
        throttled: false,
        tx,
      };
    }

    if (tx.last_status_check_at) {
      const elapsed = Date.now() - new Date(tx.last_status_check_at).getTime();
      if (elapsed >= 0 && elapsed < STATUS_CHECK_COOLDOWN_MS) {
        return {
          proceed: false as const,
          cached: true,
          throttled: true,
          tx,
        };
      }
    }

    const now = nowIso();
    await pgTx.execute('UPDATE saspay_transactions SET last_status_check_at = $1 WHERE id = $2', [
      now,
      tx.id,
    ]);

    return {
      proceed: true as const,
      tx,
    };
  });

  if (!gate.proceed) {
    return {
      cached: true,
      ...(gate.throttled ? { throttled: true } : {}),
      transaction: sanitizeSasPayTransactionForClient(gate.tx),
      activated: false,
    };
  }

  const remote = await fetchSasPaySessionStatus(params.sessionId, params.fetchImpl);

  if (remote.normalizedStatus === 'paid') {
    const confirmedTxId = remote.saspayTxId || `SESSION_${params.sessionId}`;
    const outcome = await applyConfirmedSasPayPayment({
      txId: gate.tx.id,
      saspayTxId: confirmedTxId,
      paidAt: remote.paidAt,
      rawPayload: remote.rawPayload,
      verifiedAmount: remote.amount,
      verifiedCurrency: remote.currency,
    });
    return {
      cached: false,
      remoteStatus: remote.rawStatus,
      duplicate: outcome.duplicate,
      activated: outcome.activated,
      transaction: sanitizeSasPayTransactionForClient(outcome.transaction),
    };
  }

  if (remote.normalizedStatus === 'failed' || remote.normalizedStatus === 'cancelled') {
    const res = await recordNonSuccessSasPayOutcome({
      txId: gate.tx.id,
      outcome: remote.normalizedStatus,
      saspayTxId: remote.saspayTxId,
      rawPayload: remote.rawPayload,
    });
    return {
      cached: false,
      remoteStatus: remote.rawStatus,
      duplicate: res.duplicate,
      activated: false,
      transaction: sanitizeSasPayTransactionForClient(res.transaction),
    };
  }

  const refreshed = await db.queryOne<PublicSasPayTransaction>(
    `SELECT id, company_id, user_id, reference, provider_tx_id, checkout_session_id,
            saspay_tx_id, checkout_url, tx_type, client_id, conversation_id, plan_id,
            description, amount, currency, country, payment_method, operator_label,
            ussd_code, customer_phone, customer_email, status, mode, failure_reason,
            paid_at, subscription_start_at, subscription_end_at, last_status_check_at,
            created_at, updated_at
     FROM saspay_transactions WHERE id = $1`,
    [gate.tx.id]
  );

  return {
    cached: false,
    remoteStatus: remote.rawStatus,
    activated: false,
    transaction: refreshed as PublicSasPayTransaction,
  };
}
