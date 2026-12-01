import crypto from 'node:crypto';

export type SasPayMethod = 'mtn_momo' | 'orange_money' | 'wave' | 'card';
export type SasPayEnvironment = 'sandbox' | 'production';
export type SasPayCurrency = 'XOF' | 'XAF' | 'EUR';

export const SASPAY_DEFAULT_SANDBOX_URL = 'https://sandbox-api.saspay.me/api/v1';
export const SASPAY_DEFAULT_PROD_URL = 'https://api.saspay.me/api/v1';
export const SASPAY_WEBHOOK_TOLERANCE_SECONDS = 300;
export const SASPAY_HTTP_TIMEOUT_MS = 15_000;

export interface SasPayPlan {
  id: 'starter' | 'pro' | 'enterprise';
  name: string;
  tagline: string;
  priceXaf: number;
  priceEur: number;
  limits: {
    agents: string;
    clients: string;
    channels: string;
    sla: string;
  };
}

export const SASPAY_PLANS: readonly SasPayPlan[] = [
  {
    id: 'starter',
    name: 'Starter',
    tagline: 'Pour démarrer et tester votre support client',
    priceXaf: 0,
    priceEur: 0,
    limits: {
      agents: '2 agents inclus',
      clients: "Jusqu'à 150 clients",
      channels: 'Email & Chat Web',
      sla: 'Historique 30 jours',
    },
  },
  {
    id: 'pro',
    name: 'Pro',
    tagline: 'Pour les équipes en croissance multicanale',
    priceXaf: 15000,
    priceEur: 24,
    limits: {
      agents: '10 agents inclus',
      clients: 'Clients illimités',
      channels: 'WhatsApp, Email, Web & Téléphone',
      sla: 'Historique illimité · Règles SLA',
    },
  },
  {
    id: 'enterprise',
    name: 'Entreprise',
    tagline: 'Pour les opérations multi-entreprises exigeantes',
    priceXaf: 45000,
    priceEur: 69,
    limits: {
      agents: 'Agents illimités',
      clients: 'Multi-entités illimitées',
      channels: 'Tous canaux + Webhooks API',
      sla: 'Support prioritaire dédié 24/7',
    },
  },
];

export const MOBILE_MONEY_OPERATORS: Record<
  SasPayMethod,
  { label: string; ussdCode: string; instructions: string }
> = {
  mtn_momo: {
    label: 'MTN Mobile Money',
    ussdCode: '*126#',
    instructions: 'Composez *126# ou validez la notification Push MoMo sur votre téléphone.',
  },
  orange_money: {
    label: 'Orange Money',
    ussdCode: '#150*50#',
    instructions: 'Composez #150*50# pour confirmer le débit marchand SasPay.',
  },
  wave: {
    label: 'Wave Mobile',
    ussdCode: 'App Wave',
    instructions: 'Ouvrez votre application Wave pour autoriser la demande de paiement.',
  },
  card: {
    label: 'Carte Visa / Mastercard',
    ussdCode: '3D Secure',
    instructions: 'Validation par code OTP bancaire 3D Secure.',
  },
};

export interface SasPayConfigStatus {
  configured: boolean;
  environment: SasPayEnvironment;
  mode: 'live' | 'sandbox';
  baseUrl: string;
  secretKeyConfigured: boolean;
  webhookConfigured: boolean;
  supportedMethods: SasPayMethod[];
}

function resolveSasPayEnvironment(): SasPayEnvironment {
  const raw = (process.env.SASPAY_ENVIRONMENT || process.env.SASPAY_MODE || 'sandbox')
    .trim()
    .toLowerCase();
  return raw === 'production' || raw === 'live' ? 'production' : 'sandbox';
}

function resolveSasPaySecretKey(): string {
  return (process.env.SASPAY_SECRET_KEY || process.env.SASPAY_API_KEY || '').trim();
}

function resolveSasPayBaseUrl(env: SasPayEnvironment): string {
  const explicit = (process.env.SASPAY_API_BASE_URL || '').trim().replace(/\/+$/, '');
  if (explicit) return explicit;
  return env === 'production' ? SASPAY_DEFAULT_PROD_URL : SASPAY_DEFAULT_SANDBOX_URL;
}

function isLiveSasPayHostname(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).hostname.toLowerCase() === 'api.saspay.me';
  } catch {
    return false;
  }
}

export function getSasPayConfigStatus(): SasPayConfigStatus {
  const environment = resolveSasPayEnvironment();
  const baseUrl = resolveSasPayBaseUrl(environment);
  const secretKey = resolveSasPaySecretKey();
  const webhookSecret = (process.env.SASPAY_WEBHOOK_SECRET || '').trim();
  const prodSandboxConflict = environment === 'production' && /sandbox/i.test(baseUrl);
  const sandboxProdConflict = environment === 'sandbox' && isLiveSasPayHostname(baseUrl);

  return {
    configured: Boolean(
      secretKey &&
        isSafeExternalHttpsUrl(baseUrl) &&
        !prodSandboxConflict &&
        !sandboxProdConflict
    ),
    environment,
    mode: environment === 'production' && Boolean(secretKey) ? 'live' : 'sandbox',
    baseUrl,
    secretKeyConfigured: Boolean(secretKey),
    webhookConfigured: Boolean(webhookSecret),
    supportedMethods: ['mtn_momo', 'orange_money', 'wave', 'card'],
  };
}

export function isSafeExternalHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '169.254.169.254' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export interface SasPayCheckoutSessionInput {
  amount: number;
  currency: SasPayCurrency;
  description: string;
  country: string;
  customerEmail: string;
  customerName: string;
  returnUrl: string;
  metadata: {
    user_id: string;
    company_id: string;
    plan_id: string;
    reference: string;
  };
}

export interface SasPayCheckoutSessionResult {
  sessionId: string;
  checkoutUrl: string;
  status: string;
  rawPayload: string;
}

export type FetchLike = typeof fetch;

export async function createSasPayCheckoutSession(
  input: SasPayCheckoutSessionInput,
  fetchImpl: FetchLike = fetch
): Promise<SasPayCheckoutSessionResult> {
  const status = getSasPayConfigStatus();
  const secretKey = resolveSasPaySecretKey();
  if (!secretKey) {
    throw new Error('SASPAY_NOT_CONFIGURED');
  }
  if (status.environment === 'production' && /sandbox/i.test(status.baseUrl)) {
    throw new Error(
      'Configuration SasPay invalide : SASPAY_ENVIRONMENT=production ne peut pas utiliser une URL sandbox.'
    );
  }
  if (status.environment === 'sandbox' && isLiveSasPayHostname(status.baseUrl)) {
    throw new Error(
      'Configuration SasPay invalide : SASPAY_ENVIRONMENT=sandbox ne peut pas utiliser une URL Live production.'
    );
  }
  if (!isSafeExternalHttpsUrl(status.baseUrl)) {
    throw new Error('SASPAY_API_BASE_URL invalide : une URL HTTPS publique SasPay est requise.');
  }

  const requestBody = {
    amount: input.amount.toFixed(2),
    currency: input.currency,
    description: input.description,
    country: input.country || 'TG',
    customer_email: input.customerEmail,
    customer_name: input.customerName,
    return_url: input.returnUrl,
    metadata: input.metadata,
  };

  let response: Response;
  try {
    response = await fetchImpl(`${status.baseUrl}/checkout-sessions/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${secretKey}`,
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(SASPAY_HTTP_TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      const timeoutErr = new Error(
        "Délai d'attente dépassé lors de la création de session SasPay (15s)."
      ) as Error & { statusCode?: number };
      timeoutErr.statusCode = 504;
      throw timeoutErr;
    }
    throw err;
  }

  const rawText = await response.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
  } catch {
    parsed = {};
  }

  if (!response.ok) {
    const errMsg =
      (typeof parsed.detail === 'string' && parsed.detail) ||
      (typeof parsed.message === 'string' && parsed.message) ||
      (typeof parsed.error === 'string' && parsed.error) ||
      `Erreur SasPay (${response.status})`;
    throw new Error(errMsg);
  }

  const dataNode =
    parsed.data && typeof parsed.data === 'object'
      ? (parsed.data as Record<string, unknown>)
      : parsed;

  const sessionId = String(
    dataNode.id ||
      dataNode.session_id ||
      dataNode.checkout_session_id ||
      parsed.id ||
      parsed.session_id ||
      ''
  ).trim();

  const checkoutUrl = String(
    dataNode.checkout_url || parsed.checkout_url || ''
  ).trim();

  if (!sessionId || !isSafeExternalHttpsUrl(checkoutUrl)) {
    throw new Error('Réponse SasPay invalide : sessionId ou checkout_url HTTPS manquant.');
  }

  return {
    sessionId,
    checkoutUrl,
    status: String(dataNode.status || parsed.status || 'pending').toLowerCase(),
    rawPayload: rawText.slice(0, 4000),
  };
}

export interface SasPaySessionStatusResult {
  sessionId: string;
  rawStatus: string;
  normalizedStatus: 'paid' | 'failed' | 'cancelled' | 'pending';
  saspayTxId: string;
  amount: number | null;
  currency: string;
  paidAt: string | null;
  rawPayload: string;
}

export function normalizeSasPayStatus(
  raw: string
): 'paid' | 'failed' | 'cancelled' | 'pending' {
  const s = raw.trim().toUpperCase();
  if (s === 'PAID' || s === 'SUCCESS' || s === 'SUCCEEDED' || s === 'COMPLETED') {
    return 'paid';
  }
  if (s === 'CANCELLED' || s === 'CANCELED' || s === 'EXPIRED') {
    return 'cancelled';
  }
  if (s === 'FAILED' || s === 'ERROR' || s === 'DECLINED') {
    return 'failed';
  }
  return 'pending';
}

export async function fetchSasPaySessionStatus(
  sessionId: string,
  fetchImpl: FetchLike = fetch
): Promise<SasPaySessionStatusResult> {
  const status = getSasPayConfigStatus();
  const secretKey = resolveSasPaySecretKey();
  if (!secretKey) {
    throw new Error('SASPAY_NOT_CONFIGURED');
  }
  if (status.environment === 'production' && /sandbox/i.test(status.baseUrl)) {
    throw new Error(
      'Configuration SasPay invalide : SASPAY_ENVIRONMENT=production ne peut pas utiliser une URL sandbox.'
    );
  }
  if (status.environment === 'sandbox' && isLiveSasPayHostname(status.baseUrl)) {
    throw new Error(
      'Configuration SasPay invalide : SASPAY_ENVIRONMENT=sandbox ne peut pas utiliser une URL Live production.'
    );
  }
  if (!isSafeExternalHttpsUrl(status.baseUrl)) {
    throw new Error('SASPAY_API_BASE_URL invalide : une URL HTTPS publique SasPay est requise.');
  }

  const safeSessionId = encodeURIComponent(sessionId.trim());
  let response: Response;
  try {
    response = await fetchImpl(`${status.baseUrl}/checkout-sessions/${safeSessionId}/status/`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${secretKey}`,
      },
      signal: AbortSignal.timeout(SASPAY_HTTP_TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      const timeoutErr = new Error(
        "Délai d'attente dépassé lors de la vérification du statut SasPay (15s)."
      ) as Error & { statusCode?: number };
      timeoutErr.statusCode = 504;
      throw timeoutErr;
    }
    throw err;
  }

  const rawText = await response.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
  } catch {
    parsed = {};
  }

  if (!response.ok) {
    const errMsg =
      (typeof parsed.detail === 'string' && parsed.detail) ||
      (typeof parsed.message === 'string' && parsed.message) ||
      `Erreur vérification SasPay (${response.status})`;
    throw new Error(errMsg);
  }

  const dataNode =
    parsed.data && typeof parsed.data === 'object'
      ? (parsed.data as Record<string, unknown>)
      : parsed;

  const rawStatus = String(
    dataNode.payment_status || dataNode.status || parsed.status || 'PENDING'
  );
  const saspayTxId = String(
    dataNode.transaction_id ||
      dataNode.saspay_tx_id ||
      dataNode.payment_id ||
      parsed.transaction_id ||
      ''
  ).trim();
  const parsedAmount = dataNode.amount !== undefined ? Number(dataNode.amount) : null;

  return {
    sessionId: String(dataNode.id || dataNode.session_id || sessionId),
    rawStatus,
    normalizedStatus: normalizeSasPayStatus(rawStatus),
    saspayTxId,
    amount: parsedAmount !== null && Number.isFinite(parsedAmount) ? parsedAmount : null,
    currency: String(dataNode.currency || parsed.currency || '').toUpperCase(),
    paidAt:
      typeof dataNode.paid_at === 'string' && dataNode.paid_at ? dataNode.paid_at : null,
    rawPayload: rawText.slice(0, 4000),
  };
}

export interface WebhookVerificationInput {
  rawBody: string;
  signatureHeader: string | undefined;
  timestampHeader: string | undefined;
  eventHeader: string | undefined;
  parsedBody: Record<string, unknown> | null;
  nowSeconds?: number;
}

export interface WebhookVerificationResult {
  valid: boolean;
  reason?: string;
  statusCode?: 400 | 401 | 503;
  event?: string;
}

export function verifySasPayWebhookRequest(
  input: WebhookVerificationInput
): WebhookVerificationResult {
  const secret = (process.env.SASPAY_WEBHOOK_SECRET || '').trim();
  if (!secret) {
    return {
      valid: false,
      statusCode: 503,
      reason: 'SASPAY_WEBHOOK_SECRET non configuré.',
    };
  }

  const signatureHeader = input.signatureHeader?.trim();
  const timestampHeader = input.timestampHeader?.trim();
  const eventHeader = input.eventHeader?.trim();

  if (!input.rawBody || !signatureHeader || !timestampHeader || !eventHeader) {
    return {
      valid: false,
      statusCode: 401,
      reason: 'En-têtes webhook SasPay obligatoires manquants.',
    };
  }

  if (!/^\d{9,13}(?:\.\d+)?$/.test(timestampHeader)) {
    return {
      valid: false,
      statusCode: 401,
      reason: 'Timestamp webhook invalide.',
    };
  }

  const intPart = timestampHeader.split('.')[0];
  const parsedTs = Number(timestampHeader);
  const tsSeconds = intPart.length >= 13 ? Math.floor(parsedTs / 1000) : Math.floor(parsedTs);
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);

  if (Math.abs(nowSeconds - tsSeconds) > SASPAY_WEBHOOK_TOLERANCE_SECONDS) {
    return {
      valid: false,
      statusCode: 401,
      reason: 'Timestamp webhook expiré ou hors fenêtre autorisée (300s).',
    };
  }

  const signedPayload = `${timestampHeader}.${input.rawBody}`;
  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(signedPayload, 'utf8')
    .digest('hex');

  const providedHex = signatureHeader.replace(/^sha256=/i, '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(providedHex)) {
    return {
      valid: false,
      statusCode: 401,
      reason: 'Format de signature HMAC invalide.',
    };
  }

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const providedBuf = Buffer.from(providedHex, 'hex');
  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return {
      valid: false,
      statusCode: 401,
      reason: 'Signature webhook SasPay invalide.',
    };
  }

  if (!input.parsedBody || typeof input.parsedBody !== 'object') {
    return {
      valid: false,
      statusCode: 400,
      reason: 'Payload JSON webhook invalide.',
    };
  }

  const payloadEvent =
    typeof input.parsedBody.event === 'string'
      ? input.parsedBody.event.trim()
      : typeof input.parsedBody.event_type === 'string'
        ? input.parsedBody.event_type.trim()
        : typeof input.parsedBody.type === 'string'
          ? input.parsedBody.type.trim()
          : '';

  if (payloadEvent && payloadEvent !== eventHeader) {
    return {
      valid: false,
      statusCode: 400,
      reason: "Incohérence entre l'en-tête X-Webhook-Event et le contenu du payload.",
    };
  }

  return {
    valid: true,
    event: eventHeader,
  };
}
