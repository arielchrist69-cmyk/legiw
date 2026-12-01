import express from 'express';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

process.env.SASPAY_ENVIRONMENT = 'sandbox';
process.env.SASPAY_API_BASE_URL = 'https://sandbox-api.saspay.me/api/v1';
process.env.SASPAY_SECRET_KEY = 'sk_sandbox_test_ephemeral_not_real';
process.env.SASPAY_WEBHOOK_SECRET = 'whsec_sandbox_test_ephemeral_not_real';

const {
  checkPostgresConnection,
  closePool,
  db,
  generateId,
  isPostgresConfigured,
  nowIso,
} = await import('../server/db.ts');
const { runPostgresMigrations } = await import('../server/migrate.ts');
const {
  createSasPayCheckoutSession,
  fetchSasPaySessionStatus,
  getSasPayConfigStatus,
  verifySasPayWebhookRequest,
} = await import('../server/saspay.ts');
const {
  initiateReplyDeskSasPayCheckout,
  processSasPayWebhook,
  releaseCheckoutAdvisoryLock,
  SasPayValidationError,
  verifySasPayCheckoutSessionStatus,
} = await import('../server/saspayService.ts');

function signWebhook(
  rawBody: string,
  timestamp: string,
  secret = process.env.SASPAY_WEBHOOK_SECRET!
): string {
  return crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex');
}

function makeJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('REPLYDESK - Intégration complète SASPAY (PostgreSQL)', () => {
  let pgAvailable = false;
  let userId = '';
  let companyId = '';
  let firstSessionId = '';
  let firstReference = '';
  const firstSasPayTxId = `sp_tx_confirmed_${Date.now()}`;

  before(async () => {
    if (isPostgresConfigured()) {
      const check = await checkPostgresConnection();
      pgAvailable = check.ok;
    }
    if (!pgAvailable) {
      return;
    }

    await runPostgresMigrations();
    const now = nowIso();
    userId = generateId('usr');
    companyId = generateId('cmp');
    const uniqueSuffix = crypto.randomBytes(4).toString('hex');

    await db.execute(
      `INSERT INTO users (id, email, full_name, role_title, password_hash, is_demo, created_at, updated_at)
       VALUES ($1, $2, $3, 'Fondateur', 'hash_test', FALSE, $4, $5)`,
      [userId, `owner.${uniqueSuffix}@replydesk.test`, 'Kofi Mensah', now, now]
    );

    await db.execute(
      `INSERT INTO companies (id, owner_id, name, slug, sector, currency, plan, plan_status, created_at, updated_at)
       VALUES ($1, $2, 'Lomé Support', $3, 'SaaS', 'XOF', 'starter', 'active', $4, $5)`,
      [companyId, userId, `lome-support-${uniqueSuffix}`, now, now]
    );

    await db.execute(
      `INSERT INTO company_members (id, company_id, user_id, role, member_name, member_email, created_at)
       VALUES ($1, $2, $3, 'owner', 'Kofi Mensah', $4, $5)`,
      [generateId('mbr'), companyId, userId, `owner.${uniqueSuffix}@replydesk.test`, now]
    );
  });

  after(async () => {
    if (pgAvailable && userId) {
      await db.execute('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
    }
    await closePool();
  });

  it('1. Expose la configuration sandbox et refuse production + URL sandbox sans exposer les clés secrètes', async () => {
    const cfg = getSasPayConfigStatus();
    assert.equal(cfg.configured, true);
    assert.equal(cfg.environment, 'sandbox');
    assert.equal(cfg.baseUrl, 'https://sandbox-api.saspay.me/api/v1');
    assert.equal(cfg.secretKeyConfigured, true);
    assert.equal(cfg.webhookConfigured, true);
    assert.equal(JSON.stringify(cfg).includes(process.env.SASPAY_SECRET_KEY!), false);
    assert.equal(JSON.stringify(cfg).includes(process.env.SASPAY_WEBHOOK_SECRET!), false);

    const prevEnv = process.env.SASPAY_ENVIRONMENT;
    const prevBase = process.env.SASPAY_API_BASE_URL;
    try {
      process.env.SASPAY_ENVIRONMENT = 'production';
      delete process.env.SASPAY_API_BASE_URL;
      const prodCfg = getSasPayConfigStatus();
      assert.equal(prodCfg.configured, true);
      assert.equal(prodCfg.environment, 'production');
      assert.equal(prodCfg.mode, 'live');
      assert.equal(prodCfg.baseUrl, 'https://api.saspay.me/api/v1');

      process.env.SASPAY_API_BASE_URL = 'https://sandbox-api.saspay.me/api/v1';
      const mismatchCfg = getSasPayConfigStatus();
      assert.equal(mismatchCfg.configured, false);

      await assert.rejects(
        () =>
          createSasPayCheckoutSession({
            amount: 15000,
            currency: 'XOF',
            description: 'Guard test',
            country: 'TG',
            customerEmail: 'owner@replydesk.test',
            customerName: 'Owner',
            returnUrl: 'https://replydesk.example.com/saspay/return',
            metadata: {
              user_id: 'usr_1',
              company_id: 'cmp_1',
              plan_id: 'pro',
              reference: 'SP-GUARD',
            },
          }),
        /ne peut pas utiliser une URL sandbox/i
      );

      process.env.SASPAY_ENVIRONMENT = 'sandbox';
      process.env.SASPAY_API_BASE_URL = 'https://api.saspay.me/api/v1';
      const sandboxProdMismatch = getSasPayConfigStatus();
      assert.equal(sandboxProdMismatch.configured, false);

      await assert.rejects(
        () =>
          createSasPayCheckoutSession({
            amount: 15000,
            currency: 'XOF',
            description: 'Guard test 2',
            country: 'TG',
            customerEmail: 'owner@replydesk.test',
            customerName: 'Owner',
            returnUrl: 'https://replydesk.example.com/saspay/return',
            metadata: {
              user_id: 'usr_1',
              company_id: 'cmp_1',
              plan_id: 'pro',
              reference: 'SP-GUARD-2',
            },
          }),
        /ne peut pas utiliser une URL Live production/i
      );
    } finally {
      process.env.SASPAY_ENVIRONMENT = prevEnv;
      process.env.SASPAY_API_BASE_URL = prevBase;
    }
  });

  it('1b. Applique un timeout de 15s (504) sur les appels HTTP SasPay sans exposer la clé secrète', async () => {
    let capturedSignal: AbortSignal | null | undefined;
    const timeoutFetch: typeof fetch = async (_url, init) => {
      capturedSignal = init?.signal;
      const err = new Error('The operation timed out.');
      err.name = 'TimeoutError';
      throw err;
    };

    await assert.rejects(
      () =>
        createSasPayCheckoutSession(
          {
            amount: 15000,
            currency: 'XOF',
            description: 'Timeout test',
            country: 'TG',
            customerEmail: 'owner@replydesk.test',
            customerName: 'Owner',
            returnUrl: 'https://replydesk.example.com/saspay/return',
            metadata: {
              user_id: 'usr_1',
              company_id: 'cmp_1',
              plan_id: 'pro',
              reference: 'SP-TIMEOUT',
            },
          },
          timeoutFetch
        ),
      (err: Error & { statusCode?: number }) => {
        assert.equal(err.statusCode, 504);
        assert.equal(err.message.includes(process.env.SASPAY_SECRET_KEY!), false);
        return true;
      }
    );
    assert.ok(capturedSignal instanceof AbortSignal);

    await assert.rejects(
      () => fetchSasPaySessionStatus('sess_timeout', timeoutFetch),
      (err: Error & { statusCode?: number }) => {
        assert.equal(err.statusCode, 504);
        assert.equal(err.message.includes(process.env.SASPAY_SECRET_KEY!), false);
        return true;
      }
    );
  });

  it('2. Crée une session de paiement, retourne checkout_url, protège contre les doubles soumissions et n’active pas avant paiement [PostgreSQL]', async (t) => {
    if (!pgAvailable) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }

    let calls = 0;
    let capturedBody: Record<string, unknown> = {};
    let capturedAuth = '';
    const sessionId = `sess_pro_${Date.now()}`;

    const mockFetch: typeof fetch = async (input, init) => {
      calls += 1;
      assert.equal(String(input), 'https://sandbox-api.saspay.me/api/v1/checkout-sessions/');
      capturedAuth = String((init?.headers as Record<string, string>)?.Authorization || '');
      capturedBody = JSON.parse(String(init?.body || '{}'));
      return makeJsonResponse(201, {
        id: sessionId,
        status: 'pending',
        checkout_url: `https://sandbox-api.saspay.me/checkout/${sessionId}`,
      });
    };

    const res1 = await initiateReplyDeskSasPayCheckout({
      companyId,
      companyName: 'Lomé Support',
      userId,
      userFullName: 'Kofi Mensah',
      userEmail: 'owner@replydesk.test',
      txType: 'subscription',
      planId: 'pro',
      currency: 'XOF',
      country: 'TG',
      paymentMethod: 'mtn_momo',
      customerPhone: '+22890000001',
      customerEmail: 'owner@replydesk.test',
      returnUrl: 'https://replydesk.example.com/saspay/return',
      fetchImpl: mockFetch,
    });

    assert.equal(calls, 1);
    assert.equal(capturedAuth, `Bearer ${process.env.SASPAY_SECRET_KEY}`);
    assert.equal(capturedBody.amount, '15000.00');
    assert.equal(capturedBody.currency, 'XOF');
    assert.equal(capturedBody.country, 'TG');
    assert.equal(res1.sessionId, sessionId);
    assert.equal(res1.checkoutUrl, `https://sandbox-api.saspay.me/checkout/${sessionId}`);
    assert.equal(res1.deduplicated, false);
    assert.equal('raw_payload' in (res1.transaction as Record<string, unknown>), false);

    firstSessionId = res1.sessionId;
    firstReference = (res1.transaction as { reference: string }).reference;

    const res2 = await initiateReplyDeskSasPayCheckout({
      companyId,
      companyName: 'Lomé Support',
      userId,
      userFullName: 'Kofi Mensah',
      userEmail: 'owner@replydesk.test',
      txType: 'subscription',
      planId: 'pro',
      currency: 'XOF',
      country: 'TG',
      paymentMethod: 'mtn_momo',
      customerPhone: '+22890000001',
      customerEmail: 'owner@replydesk.test',
      returnUrl: 'https://replydesk.example.com/saspay/return',
      fetchImpl: mockFetch,
    });
    assert.equal(calls, 1);
    assert.equal(res2.deduplicated, true);
    assert.equal(res2.checkoutUrl, res1.checkoutUrl);
    assert.equal('raw_payload' in (res2.transaction as Record<string, unknown>), false);

    const companyRow = await db.queryOne<{ plan: string; plan_status: string }>(
      'SELECT plan, plan_status FROM companies WHERE id = $1',
      [companyId]
    );
    assert.equal(companyRow?.plan, 'starter');
  });

  it('2b. Déduplique deux checkouts simultanés via verrou PostgreSQL partagé [PostgreSQL]', async (t) => {
    if (!pgAvailable) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }

    let calls = 0;
    const concSessionId = `sess_conc_${Date.now()}`;
    const slowFetch: typeof fetch = async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 80));
      return makeJsonResponse(201, {
        id: concSessionId,
        status: 'pending',
        checkout_url: `https://sandbox-api.saspay.me/checkout/${concSessionId}`,
      });
    };

    const [a, b] = await Promise.all([
      initiateReplyDeskSasPayCheckout({
        companyId,
        companyName: 'Lomé Support',
        userId,
        userFullName: 'Kofi Mensah',
        userEmail: 'owner@replydesk.test',
        txType: 'subscription',
        planId: 'enterprise',
        currency: 'EUR',
        country: 'FR',
        paymentMethod: 'card',
        customerPhone: '',
        customerEmail: 'owner@replydesk.test',
        returnUrl: 'https://replydesk.example.com/saspay/return',
        fetchImpl: slowFetch,
      }),
      initiateReplyDeskSasPayCheckout({
        companyId,
        companyName: 'Lomé Support',
        userId,
        userFullName: 'Kofi Mensah',
        userEmail: 'owner@replydesk.test',
        txType: 'subscription',
        planId: 'enterprise',
        currency: 'EUR',
        country: 'FR',
        paymentMethod: 'card',
        customerPhone: '',
        customerEmail: 'owner@replydesk.test',
        returnUrl: 'https://replydesk.example.com/saspay/return',
        fetchImpl: slowFetch,
      }),
    ]);

    assert.equal(calls, 1);
    assert.equal(a.sessionId, concSessionId);
    assert.equal(b.sessionId, concSessionId);
    assert.equal([a.deduplicated, b.deduplicated].filter(Boolean).length, 1);
  });

  it('2c. Détruit la connexion du pool via release(true) si pg_advisory_unlock échoue ou renvoie false', async () => {
    let releaseCalls: Array<boolean | Error | undefined> = [];
    const okClient = {
      query: async <T = Record<string, unknown>>() => ({ rows: [{ unlocked: true } as unknown as T] }),
      release: (destroy?: boolean | Error) => {
        releaseCalls.push(destroy);
      },
    };
    const okRes = await releaseCheckoutAdvisoryLock(okClient, 'saspay_checkout:ok');
    assert.deepEqual(okRes, { unlocked: true, destroyed: false });
    assert.deepEqual(releaseCalls, [false]);

    releaseCalls = [];
    const falseUnlockClient = {
      query: async <T = Record<string, unknown>>() => ({ rows: [{ unlocked: false } as unknown as T] }),
      release: (destroy?: boolean | Error) => {
        releaseCalls.push(destroy);
      },
    };
    const falseRes = await releaseCheckoutAdvisoryLock(falseUnlockClient, 'saspay_checkout:false');
    assert.deepEqual(falseRes, { unlocked: false, destroyed: true });
    assert.deepEqual(releaseCalls, [true]);

    releaseCalls = [];
    const throwingUnlockClient = {
      query: async () => {
        throw new Error('PG connection terminated unexpectedly');
      },
      release: (destroy?: boolean | Error) => {
        releaseCalls.push(destroy);
      },
    };
    const throwRes = await releaseCheckoutAdvisoryLock(throwingUnlockClient, 'saspay_checkout:err');
    assert.deepEqual(throwRes, { unlocked: false, destroyed: true });
    assert.deepEqual(releaseCalls, [true]);
  });

  it('2d. Ne partage jamais un lien client_payment entre deux clients distincts pour un montant identique [PostgreSQL]', async (t) => {
    if (!pgAvailable) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }

    const now = nowIso();
    const clientA = generateId('cli');
    const clientB = generateId('cli');
    await db.execute(
      `INSERT INTO clients (id, company_id, full_name, email, phone, organization, preferred_channel, status, notes, created_at, updated_at)
       VALUES ($1, $2, 'Client Alpha', 'alpha@cli.test', '', 'Alpha', 'whatsapp', 'active', '', $3, $4),
              ($5, $2, 'Client Beta', 'beta@cli.test', '', 'Beta', 'whatsapp', 'active', '', $3, $4)`,
      [clientA, companyId, now, now, clientB]
    );

    let calls = 0;
    const multiFetch: typeof fetch = async () => {
      calls += 1;
      const sid = `sess_cli_${calls}_${Date.now()}`;
      return makeJsonResponse(201, {
        id: sid,
        status: 'pending',
        checkout_url: `https://sandbox-api.saspay.me/checkout/${sid}`,
      });
    };

    const payA = await initiateReplyDeskSasPayCheckout({
      companyId,
      companyName: 'Lomé Support',
      userId,
      userFullName: 'Kofi Mensah',
      userEmail: 'owner@replydesk.test',
      txType: 'client_payment',
      planId: '',
      customAmount: 12500,
      description: 'Facture identique',
      clientId: clientA,
      currency: 'XOF',
      country: 'TG',
      paymentMethod: 'mtn_momo',
      customerPhone: '+22890000010',
      customerEmail: 'alpha@cli.test',
      returnUrl: 'https://replydesk.example.com/saspay/return',
      fetchImpl: multiFetch,
    });

    const payB = await initiateReplyDeskSasPayCheckout({
      companyId,
      companyName: 'Lomé Support',
      userId,
      userFullName: 'Kofi Mensah',
      userEmail: 'owner@replydesk.test',
      txType: 'client_payment',
      planId: '',
      customAmount: 12500,
      description: 'Facture identique',
      clientId: clientB,
      currency: 'XOF',
      country: 'TG',
      paymentMethod: 'mtn_momo',
      customerPhone: '+22890000011',
      customerEmail: 'beta@cli.test',
      returnUrl: 'https://replydesk.example.com/saspay/return',
      fetchImpl: multiFetch,
    });

    assert.equal(calls, 2);
    assert.equal(payA.deduplicated, false);
    assert.equal(payB.deduplicated, false);
    assert.notEqual(payA.sessionId, payB.sessionId);
    assert.notEqual(payA.checkoutUrl, payB.checkoutUrl);

    const repeatA = await initiateReplyDeskSasPayCheckout({
      companyId,
      companyName: 'Lomé Support',
      userId,
      userFullName: 'Kofi Mensah',
      userEmail: 'owner@replydesk.test',
      txType: 'client_payment',
      planId: '',
      customAmount: 12500,
      description: 'Facture identique',
      clientId: clientA,
      currency: 'XOF',
      country: 'TG',
      paymentMethod: 'mtn_momo',
      customerPhone: '+22890000010',
      customerEmail: 'alpha@cli.test',
      returnUrl: 'https://replydesk.example.com/saspay/return',
      fetchImpl: multiFetch,
    });
    assert.equal(calls, 2);
    assert.equal(repeatA.deduplicated, true);
    assert.equal(repeatA.sessionId, payA.sessionId);
  });

  it('3. Rejette les signatures invalides, timestamps expirés/futurs et incohérences d’événement', async () => {
    const now = 1_750_000_000;
    const payload = {
      event: 'webhook.test',
      data: { ping: true },
    };
    const rawBody = JSON.stringify(payload);

    const badSig = verifySasPayWebhookRequest({
      rawBody,
      signatureHeader: '0'.repeat(64),
      timestampHeader: String(now),
      eventHeader: 'webhook.test',
      parsedBody: payload,
      nowSeconds: now,
    });
    assert.equal(badSig.valid, false);
    assert.equal(badSig.statusCode, 401);

    const expiredTs = String(now - 301);
    const expiredCheck = verifySasPayWebhookRequest({
      rawBody,
      signatureHeader: signWebhook(rawBody, expiredTs),
      timestampHeader: expiredTs,
      eventHeader: 'webhook.test',
      parsedBody: payload,
      nowSeconds: now,
    });
    assert.equal(expiredCheck.valid, false);
    assert.equal(expiredCheck.statusCode, 401);

    const futureTs = String(now + 301);
    const futureCheck = verifySasPayWebhookRequest({
      rawBody,
      signatureHeader: signWebhook(rawBody, futureTs),
      timestampHeader: futureTs,
      eventHeader: 'webhook.test',
      parsedBody: payload,
      nowSeconds: now,
    });
    assert.equal(futureCheck.valid, false);
    assert.equal(futureCheck.statusCode, 401);

    const validTs = String(now - 20);
    const mismatch = verifySasPayWebhookRequest({
      rawBody,
      signatureHeader: signWebhook(rawBody, validTs),
      timestampHeader: validTs,
      eventHeader: 'transaction.success',
      parsedBody: payload,
      nowSeconds: now,
    });
    assert.equal(mismatch.valid, false);
    assert.equal(mismatch.statusCode, 400);

    const tamperedBody = `${rawBody} `;
    const tampered = verifySasPayWebhookRequest({
      rawBody: tamperedBody,
      signatureHeader: signWebhook(rawBody, validTs),
      timestampHeader: validTs,
      eventHeader: 'webhook.test',
      parsedBody: payload,
      nowSeconds: now,
    });
    assert.equal(tampered.valid, false);
    assert.equal(tampered.statusCode, 401);

    const okTest = await processSasPayWebhook({
      rawBody,
      signatureHeader: signWebhook(rawBody, validTs),
      timestampHeader: validTs,
      eventHeader: 'webhook.test',
      parsedBody: payload,
      nowSeconds: now,
    });
    assert.equal(okTest.statusCode, 200);
    assert.equal(okTest.body.received, true);
    assert.equal(okTest.body.event, 'webhook.test');
  });

  it('4. Refuse les webhooks forgés (montant, metadata ou session inconnue) avant activation [PostgreSQL]', async (t) => {
    if (!pgAvailable) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }

    const now = 1_750_000_100;
    const ts = String(now);

    const unknownSession = {
      event: 'transaction.success',
      data: {
        checkout_session_id: 'sess_inexistante',
        transaction_id: 'sp_tx_fake_999',
        amount: '15000.00',
        currency: 'XOF',
      },
    };
    const unknownRaw = JSON.stringify(unknownSession);
    const resUnknown = await processSasPayWebhook({
      rawBody: unknownRaw,
      signatureHeader: signWebhook(unknownRaw, ts),
      timestampHeader: ts,
      eventHeader: 'transaction.success',
      parsedBody: unknownSession,
      nowSeconds: now,
    });
    assert.equal(resUnknown.statusCode, 404);

    const forgedPlanMeta = {
      event: 'transaction.success',
      data: {
        checkout_session_id: firstSessionId,
        transaction_id: 'sp_tx_forged_meta',
        amount: '15000.00',
        currency: 'XOF',
        metadata: {
          user_id: userId,
          company_id: companyId,
          plan_id: 'enterprise',
          reference: firstReference,
        },
      },
    };
    const forgedMetaRaw = JSON.stringify(forgedPlanMeta);
    const resMeta = await processSasPayWebhook({
      rawBody: forgedMetaRaw,
      signatureHeader: signWebhook(forgedMetaRaw, ts),
      timestampHeader: ts,
      eventHeader: 'transaction.success',
      parsedBody: forgedPlanMeta,
      nowSeconds: now,
    });
    assert.equal(resMeta.statusCode, 400);

    const forgedAmount = {
      event: 'transaction.success',
      data: {
        checkout_session_id: firstSessionId,
        transaction_id: 'sp_tx_forged_amount',
        amount: '100.00',
        currency: 'XOF',
        metadata: {
          user_id: userId,
          company_id: companyId,
          plan_id: 'pro',
          reference: firstReference,
        },
      },
    };
    const forgedAmtRaw = JSON.stringify(forgedAmount);
    const resAmt = await processSasPayWebhook({
      rawBody: forgedAmtRaw,
      signatureHeader: signWebhook(forgedAmtRaw, ts),
      timestampHeader: ts,
      eventHeader: 'transaction.success',
      parsedBody: forgedAmount,
      nowSeconds: now,
    });
    assert.equal(resAmt.statusCode, 400);
  });

  it('5. Active automatiquement l’abonnement sur transaction.success valide et garantit l’idempotence sur webhooks dupliqués [PostgreSQL]', async (t) => {
    if (!pgAvailable) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }

    const now = 1_750_000_200;
    const ts = String(now);
    const payload = {
      event: 'transaction.success',
      data: {
        checkout_session_id: firstSessionId,
        transaction_id: firstSasPayTxId,
        reference: firstReference,
        amount: '15000.00',
        currency: 'XOF',
        paid_at: '2026-11-24T08:00:00.000Z',
        metadata: {
          user_id: userId,
          company_id: companyId,
          plan_id: 'pro',
          reference: firstReference,
        },
      },
    };
    const rawBody = JSON.stringify(payload);
    const sig = signWebhook(rawBody, ts);

    const first = await processSasPayWebhook({
      rawBody,
      signatureHeader: sig,
      timestampHeader: ts,
      eventHeader: 'transaction.success',
      parsedBody: payload,
      nowSeconds: now,
    });

    assert.equal(first.statusCode, 200);
    assert.equal(first.body.activated, true);
    assert.equal(first.body.duplicate, false);
    assert.ok(first.body.subscriptionStartAt);
    assert.ok(first.body.subscriptionEndAt);

    const companyAfterFirst = await db.queryOne<{
      plan: string;
      plan_status: string;
      next_billing_at: string;
    }>('SELECT plan, plan_status, next_billing_at FROM companies WHERE id = $1', [companyId]);
    assert.equal(companyAfterFirst?.plan, 'pro');
    assert.equal(companyAfterFirst?.plan_status, 'active');
    assert.equal(companyAfterFirst?.next_billing_at, first.body.subscriptionEndAt);

    const second = await processSasPayWebhook({
      rawBody,
      signatureHeader: sig,
      timestampHeader: ts,
      eventHeader: 'transaction.success',
      parsedBody: payload,
      nowSeconds: now,
    });
    assert.equal(second.statusCode, 200);
    assert.equal(second.body.duplicate, true);
    assert.equal(second.body.activated, false);

    const subCountRow = await db.queryOne<{ c: number }>(
      'SELECT COUNT(*)::int AS c FROM subscriptions WHERE company_id = $1',
      [companyId]
    );
    assert.equal(subCountRow?.c, 1);

    const companyAfterReplay = await db.queryOne<{ next_billing_at: string }>(
      'SELECT next_billing_at FROM companies WHERE id = $1',
      [companyId]
    );
    assert.equal(companyAfterReplay?.next_billing_at, companyAfterFirst?.next_billing_at);
  });

  it('5b. Garantit une activation unique face à deux webhooks transaction.success simultanés [PostgreSQL]', async (t) => {
    if (!pgAvailable) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }

    const sessionId = `sess_wh_conc_${Date.now()}`;
    const checkout = await initiateReplyDeskSasPayCheckout({
      companyId,
      companyName: 'Lomé Support',
      userId,
      userFullName: 'Kofi Mensah',
      userEmail: 'owner@replydesk.test',
      txType: 'subscription',
      planId: 'pro',
      currency: 'EUR',
      country: 'FR',
      paymentMethod: 'card',
      customerPhone: '',
      customerEmail: 'owner@replydesk.test',
      returnUrl: 'https://replydesk.example.com/saspay/return',
      fetchImpl: async () =>
        makeJsonResponse(201, {
          id: sessionId,
          status: 'pending',
          checkout_url: `https://sandbox-api.saspay.me/checkout/${sessionId}`,
        }),
    });

    const now = 1_750_000_250;
    const ts = String(now);
    const txKey = `sp_tx_conc_${Date.now()}`;
    const payload = {
      event: 'transaction.success',
      data: {
        checkout_session_id: checkout.sessionId,
        transaction_id: txKey,
        amount: '24.00',
        currency: 'EUR',
      },
    };
    const rawBody = JSON.stringify(payload);
    const sig = signWebhook(rawBody, ts);

    const [w1, w2] = await Promise.all([
      processSasPayWebhook({
        rawBody,
        signatureHeader: sig,
        timestampHeader: ts,
        eventHeader: 'transaction.success',
        parsedBody: payload,
        nowSeconds: now,
      }),
      processSasPayWebhook({
        rawBody,
        signatureHeader: sig,
        timestampHeader: ts,
        eventHeader: 'transaction.success',
        parsedBody: payload,
        nowSeconds: now,
      }),
    ]);

    assert.equal(w1.statusCode, 200);
    assert.equal(w2.statusCode, 200);
    assert.equal([w1.body.activated, w2.body.activated].filter(Boolean).length, 1);
    assert.equal([w1.body.duplicate, w2.body.duplicate].filter(Boolean).length, 1);

    const countRow = await db.queryOne<{ c: number }>(
      'SELECT COUNT(*)::int AS c FROM subscriptions WHERE saspay_tx_id = $1',
      [txKey]
    );
    assert.equal(countRow?.c, 1);
  });

  it('6. Bloque la réutilisation d’un saspay_tx_id déjà traité sur une autre session [PostgreSQL]', async (t) => {
    if (!pgAvailable) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }

    const sessionId = `sess_ent_reuse_${Date.now()}`;
    const res = await initiateReplyDeskSasPayCheckout({
      companyId,
      companyName: 'Lomé Support',
      userId,
      userFullName: 'Kofi Mensah',
      userEmail: 'owner@replydesk.test',
      txType: 'subscription',
      planId: 'enterprise',
      currency: 'XOF',
      country: 'TG',
      paymentMethod: 'orange_money',
      customerPhone: '+22890000001',
      customerEmail: 'owner@replydesk.test',
      returnUrl: 'https://replydesk.example.com/saspay/return',
      fetchImpl: async () =>
        makeJsonResponse(201, {
          id: sessionId,
          status: 'pending',
          checkout_url: `https://sandbox-api.saspay.me/checkout/${sessionId}`,
        }),
    });

    const now = 1_750_000_300;
    const ts = String(now);
    const payload = {
      event: 'transaction.success',
      data: {
        checkout_session_id: res.sessionId,
        transaction_id: firstSasPayTxId,
        amount: '45000.00',
        currency: 'XOF',
      },
    };
    const rawBody = JSON.stringify(payload);
    const webhookRes = await processSasPayWebhook({
      rawBody,
      signatureHeader: signWebhook(rawBody, ts),
      timestampHeader: ts,
      eventHeader: 'transaction.success',
      parsedBody: payload,
      nowSeconds: now,
    });

    assert.equal(webhookRes.statusCode, 200);
    assert.equal(webhookRes.body.duplicate, true);
    assert.equal(webhookRes.body.activated, false);

    const company = await db.queryOne<{ plan: string }>(
      'SELECT plan FROM companies WHERE id = $1',
      [companyId]
    );
    assert.equal(company?.plan, 'pro');
  });

  it('6b. Distingue validation métier (400), collision 23505 et erreur PostgreSQL (500 générique sans fuite) dans webhook', async () => {
    const now = 1_750_000_350;
    const ts = String(now);
    const fakeTx = {
      id: 'tx_mock_1',
      company_id: 'cmp_mock_1',
      user_id: 'usr_mock_1',
      reference: 'SP-MOCK-1',
      provider_tx_id: 'sess_mock_1',
      checkout_session_id: 'sess_mock_1',
      saspay_tx_id: '',
      checkout_url: 'https://sandbox-api.saspay.me/checkout/sess_mock_1',
      tx_type: 'subscription',
      client_id: null,
      conversation_id: null,
      plan_id: 'pro',
      description: 'Mock',
      amount: 15000,
      currency: 'XOF',
      country: 'TG',
      payment_method: 'card',
      operator_label: 'Carte Visa / Mastercard',
      ussd_code: '3DS',
      customer_phone: '',
      customer_email: 'owner@replydesk.test',
      status: 'pending',
      mode: 'sandbox',
      failure_reason: '',
      paid_at: null,
      subscription_start_at: null,
      subscription_end_at: null,
      last_status_check_at: null,
      raw_payload: '{}',
      created_at: '2026-11-25T10:00:00.000Z',
      updated_at: '2026-11-25T10:00:00.000Z',
    };

    const payload = {
      event: 'transaction.success',
      data: {
        checkout_session_id: 'sess_mock_1',
        transaction_id: 'sp_tx_err_1',
        amount: '15000.00',
        currency: 'XOF',
      },
    };
    const rawBody = JSON.stringify(payload);
    const sig = signWebhook(rawBody, ts);

    // 1. Erreur de validation métier SasPayValidationError -> HTTP 400
    const validationRes = await processSasPayWebhook({
      rawBody,
      signatureHeader: sig,
      timestampHeader: ts,
      eventHeader: 'transaction.success',
      parsedBody: payload,
      nowSeconds: now,
      lookupTxFn: async () => fakeTx,
      applyPaymentFn: async () => {
        throw new SasPayValidationError('Montant incohérent métier.', 400);
      },
    });
    assert.equal(validationRes.statusCode, 400);
    assert.equal(validationRes.body.code, 'SASPAY_VALIDATION_ERROR');

    // 2. Collision 23505 sur saspay_tx_id déjà enregistré -> 200 idempotent (duplicate: true, activated: false)
    const dup23505Res = await processSasPayWebhook({
      rawBody,
      signatureHeader: sig,
      timestampHeader: ts,
      eventHeader: 'transaction.success',
      parsedBody: payload,
      nowSeconds: now,
      lookupTxFn: async () => fakeTx,
      applyPaymentFn: async () => {
        const uniqErr = new Error('duplicate key value violates unique constraint') as Error & {
          code?: string;
        };
        uniqErr.code = '23505';
        throw uniqErr;
      },
      hasProcessedTxFn: async () => true,
    });
    assert.equal(dup23505Res.statusCode, 200);
    assert.equal(dup23505Res.body.duplicate, true);
    assert.equal(dup23505Res.body.activated, false);

    // 3. Erreur PostgreSQL interne -> HTTP 500 générique SANS fuite de message SQL / table / IP
    const pgErrRes = await processSasPayWebhook({
      rawBody,
      signatureHeader: sig,
      timestampHeader: ts,
      eventHeader: 'transaction.success',
      parsedBody: payload,
      nowSeconds: now,
      lookupTxFn: async () => fakeTx,
      applyPaymentFn: async () => {
        const dbErr = new Error(
          'FATAL: connection to Cloud SQL PostgreSQL /cloudsql/secret-proj failed on relation saspay_transactions'
        ) as Error & { code?: string };
        dbErr.code = '08006';
        throw dbErr;
      },
    });
    assert.equal(pgErrRes.statusCode, 500);
    assert.equal(pgErrRes.body.code, 'INTERNAL_ERROR');
    assert.equal(JSON.stringify(pgErrRes.body).includes('Cloud SQL'), false);
    assert.equal(JSON.stringify(pgErrRes.body).includes('saspay_transactions'), false);
    assert.equal(JSON.stringify(pgErrRes.body).includes('08006'), false);

    // 4. Erreurs dans recordNonSuccessSasPayOutcome (transaction.failed) -> capturées proprement sans fuite
    const failedPayload = {
      event: 'transaction.failed',
      data: {
        checkout_session_id: 'sess_unit_6',
        transaction_id: 'sp_tx_unit_fail_6',
      },
    };
    const failedRaw = JSON.stringify(failedPayload);
    const failedSig = signWebhook(failedRaw, ts);

    const failValRes = await processSasPayWebhook({
      rawBody: failedRaw,
      signatureHeader: failedSig,
      timestampHeader: ts,
      eventHeader: 'transaction.failed',
      parsedBody: failedPayload,
      nowSeconds: now,
      lookupTxFn: async () => fakeTx,
      recordNonSuccessFn: async () => {
        throw new SasPayValidationError('Transaction introuvable.', 404);
      },
    });
    assert.equal(failValRes.statusCode, 404);
    assert.equal(failValRes.body.code, 'SASPAY_VALIDATION_ERROR');

    const failPgRes = await processSasPayWebhook({
      rawBody: failedRaw,
      signatureHeader: failedSig,
      timestampHeader: ts,
      eventHeader: 'transaction.failed',
      parsedBody: failedPayload,
      nowSeconds: now,
      lookupTxFn: async () => fakeTx,
      recordNonSuccessFn: async () => {
        const dbErr = new Error('FATAL: relation saspay_transactions unavailable') as Error & {
          code?: string;
        };
        dbErr.code = '57P01';
        throw dbErr;
      },
    });
    assert.equal(failPgRes.statusCode, 500);
    assert.equal(failPgRes.body.code, 'INTERNAL_ERROR');
    assert.equal(JSON.stringify(failPgRes.body).includes('saspay_transactions'), false);
    assert.equal(JSON.stringify(failPgRes.body).includes('57P01'), false);
  });

  it('7. Enregistre transaction.failed et transaction.cancelled sans activer d’abonnement [PostgreSQL]', async (t) => {
    if (!pgAvailable) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }

    const now = 1_750_000_400;
    const ts = String(now);
    const suffix = Date.now();

    const failedSession = await initiateReplyDeskSasPayCheckout({
      companyId,
      companyName: 'Lomé Support',
      userId,
      userFullName: 'Kofi Mensah',
      userEmail: 'owner@replydesk.test',
      txType: 'subscription',
      planId: 'enterprise',
      currency: 'EUR',
      country: 'FR',
      paymentMethod: 'card',
      customerPhone: '',
      customerEmail: 'owner@replydesk.test',
      returnUrl: 'https://replydesk.example.com/saspay/return',
      fetchImpl: async () =>
        makeJsonResponse(201, {
          id: `sess_failed_${suffix}`,
          status: 'pending',
          checkout_url: `https://sandbox-api.saspay.me/checkout/sess_failed_${suffix}`,
        }),
    });

    const failedPayload = {
      event: 'transaction.failed',
      data: {
        checkout_session_id: failedSession.sessionId,
        transaction_id: `sp_tx_failed_${suffix}`,
        failure_reason: 'Solde insuffisant',
      },
    };
    const failedRaw = JSON.stringify(failedPayload);
    const failedRes = await processSasPayWebhook({
      rawBody: failedRaw,
      signatureHeader: signWebhook(failedRaw, ts),
      timestampHeader: ts,
      eventHeader: 'transaction.failed',
      parsedBody: failedPayload,
      nowSeconds: now,
    });
    assert.equal(failedRes.statusCode, 200);
    assert.equal(failedRes.body.activated, false);
    assert.equal(failedRes.body.status, 'failed');

    const cancelledSession = await initiateReplyDeskSasPayCheckout({
      companyId,
      companyName: 'Lomé Support',
      userId,
      userFullName: 'Kofi Mensah',
      userEmail: 'owner@replydesk.test',
      txType: 'subscription',
      planId: 'pro',
      currency: 'EUR',
      country: 'FR',
      paymentMethod: 'card',
      customerPhone: '',
      customerEmail: 'owner@replydesk.test',
      returnUrl: 'https://replydesk.example.com/saspay/return',
      fetchImpl: async () =>
        makeJsonResponse(201, {
          id: `sess_cancelled_${suffix}`,
          status: 'pending',
          checkout_url: `https://sandbox-api.saspay.me/checkout/sess_cancelled_${suffix}`,
        }),
    });

    const cancelledPayload = {
      event: 'transaction.cancelled',
      data: {
        checkout_session_id: cancelledSession.sessionId,
        transaction_id: `sp_tx_cancelled_${suffix}`,
        reason: 'Abandon client',
      },
    };
    const cancelledRaw = JSON.stringify(cancelledPayload);
    const cancelledRes = await processSasPayWebhook({
      rawBody: cancelledRaw,
      signatureHeader: signWebhook(cancelledRaw, ts),
      timestampHeader: ts,
      eventHeader: 'transaction.cancelled',
      parsedBody: cancelledPayload,
      nowSeconds: now,
    });
    assert.equal(cancelledRes.statusCode, 200);
    assert.equal(cancelledRes.body.activated, false);
    assert.equal(cancelledRes.body.status, 'cancelled');

    const company = await db.queryOne<{ plan: string }>(
      'SELECT plan FROM companies WHERE id = $1',
      [companyId]
    );
    assert.equal(company?.plan, 'pro');
  });

  it('8. Vérifie le statut via GET /checkout-sessions/{id}/status/, évite les appels répétitifs et active sur PAID [PostgreSQL]', async (t) => {
    if (!pgAvailable) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }

    const verifySessionId = `sess_verify_${Date.now()}`;
    const session = await initiateReplyDeskSasPayCheckout({
      companyId,
      companyName: 'Lomé Support',
      userId,
      userFullName: 'Kofi Mensah',
      userEmail: 'owner@replydesk.test',
      txType: 'subscription',
      planId: 'enterprise',
      currency: 'XAF',
      country: 'CM',
      paymentMethod: 'wave',
      customerPhone: '+237690000001',
      customerEmail: 'owner@replydesk.test',
      returnUrl: 'https://replydesk.example.com/saspay/return',
      fetchImpl: async () =>
        makeJsonResponse(201, {
          id: verifySessionId,
          status: 'pending',
          checkout_url: `https://sandbox-api.saspay.me/checkout/${verifySessionId}`,
        }),
    });

    let statusApiCalls = 0;
    const pendingFetch: typeof fetch = async (input) => {
      statusApiCalls += 1;
      assert.equal(
        String(input),
        `https://sandbox-api.saspay.me/api/v1/checkout-sessions/${verifySessionId}/status/`
      );
      return makeJsonResponse(200, {
        id: verifySessionId,
        payment_status: 'PENDING',
      });
    };

    const checkPending = await verifySasPayCheckoutSessionStatus({
      companyId,
      sessionId: session.sessionId,
      fetchImpl: pendingFetch,
    });
    assert.equal(statusApiCalls, 1);
    assert.equal(checkPending.activated, false);
    assert.equal('raw_payload' in (checkPending.transaction as Record<string, unknown>), false);

    const throttled = await verifySasPayCheckoutSessionStatus({
      companyId,
      sessionId: session.sessionId,
      fetchImpl: pendingFetch,
    });
    assert.equal(statusApiCalls, 1);
    assert.equal('throttled' in throttled ? throttled.throttled : undefined, true);
    assert.equal(throttled.activated, false);
    assert.equal('raw_payload' in (throttled.transaction as Record<string, unknown>), false);

    await db.execute(
      'UPDATE saspay_transactions SET last_status_check_at = NULL WHERE checkout_session_id = $1',
      [session.sessionId]
    );

    const paidFetch: typeof fetch = async () => {
      statusApiCalls += 1;
      return makeJsonResponse(200, {
        id: verifySessionId,
        payment_status: 'PAID',
        transaction_id: `sp_tx_status_paid_${Date.now()}`,
        amount: '45000.00',
        currency: 'XAF',
        paid_at: '2026-11-24T08:15:00.000Z',
      });
    };

    const checkPaid = await verifySasPayCheckoutSessionStatus({
      companyId,
      sessionId: session.sessionId,
      fetchImpl: paidFetch,
    });
    assert.equal(statusApiCalls, 2);
    assert.equal(checkPaid.activated, true);
    assert.equal('raw_payload' in (checkPaid.transaction as Record<string, unknown>), false);

    const company = await db.queryOne<{ plan: string; plan_status: string }>(
      'SELECT plan, plan_status FROM companies WHERE id = $1',
      [companyId]
    );
    assert.equal(company?.plan, 'enterprise');
    assert.equal(company?.plan_status, 'active');

    const cachedCheck = await verifySasPayCheckoutSessionStatus({
      companyId,
      sessionId: session.sessionId,
      fetchImpl: paidFetch,
    });
    assert.equal(statusApiCalls, 2);
    assert.equal(cachedCheck.cached, true);
    assert.equal(cachedCheck.activated, false);
    assert.equal('raw_payload' in (cachedCheck.transaction as Record<string, unknown>), false);
  });

  it('9. Route HTTP Express POST /webhooks/saspay capture le rawBody exact avant parsing JSON', async () => {
    const app = express();
    interface RawReq extends express.Request {
      rawBody?: string;
    }
    app.use(
      express.json({
        limit: '1mb',
        verify: (req: RawReq, _res, buf) => {
          req.rawBody = buf.toString('utf8');
        },
      })
    );
    app.post('/webhooks/saspay', async (req: RawReq, res) => {
      const parsedBody =
        req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : null;
      const result = await processSasPayWebhook({
        rawBody: req.rawBody || '',
        signatureHeader: req.headers['x-webhook-signature'] as string | undefined,
        timestampHeader: req.headers['x-webhook-timestamp'] as string | undefined,
        eventHeader: req.headers['x-webhook-event'] as string | undefined,
        parsedBody,
      });
      res.status(result.statusCode).json(result.body);
    });

    const server = await new Promise<import('node:http').Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const address = server.address() as { port: number };
      const webhookUrl = `http://127.0.0.1:${address.port}/webhooks/saspay`;
      const nowSec = String(Math.floor(Date.now() / 1000));
      const prettyRawBody =
        '{\n  "event": "webhook.test",\n  "data": { "source": "http_roundtrip" }\n}';
      const sig = signWebhook(prettyRawBody, nowSec);

      const okRes = await fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Signature': sig,
          'X-Webhook-Timestamp': nowSec,
          'X-Webhook-Event': 'webhook.test',
        },
        body: prettyRawBody,
      });
      assert.equal(okRes.status, 200);
      const okJson = (await okRes.json()) as { received: boolean; event: string };
      assert.equal(okJson.received, true);
      assert.equal(okJson.event, 'webhook.test');

      const badRes = await fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Signature': 'deadbeef'.repeat(8),
          'X-Webhook-Timestamp': nowSec,
          'X-Webhook-Event': 'webhook.test',
        },
        body: prettyRawBody,
      });
      assert.equal(badRes.status, 401);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
