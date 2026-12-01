import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { db, generateId, isPostgresConfigured, nowIso } from './db.ts';
import type { DbClient } from './db.ts';

export const SESSION_COOKIE_NAME = 'replydesk_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

export type CompanyRole = 'owner' | 'admin' | 'agent';

export const COMPANY_ROLES: readonly CompanyRole[] = ['owner', 'admin', 'agent'];

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  roleTitle: string;
  isDemo: boolean;
}

export interface AuthedRequest extends Request {
  authUser?: AuthUser;
  authSessionId?: string;
}

export function isProductionEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.NODE_ENV || '').trim().toLowerCase() === 'production';
}

export function isValidPublicHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host === '169.254.169.254' ||
      host.endsWith('.local') ||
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

export function validateProductionAppUrl(
  env: NodeJS.ProcessEnv = process.env
): { ok: true; appUrl: string } | { ok: false; missing: boolean; error: string } {
  const rawAppUrl = (env.APP_URL || '').trim().replace(/\/+$/, '');
  const raw =
    rawAppUrl && rawAppUrl !== 'MY_APP_URL'
      ? rawAppUrl
      : (env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');
  if (!raw) {
    return {
      ok: false,
      missing: true,
      error:
        'APP_URL est obligatoire en production pour les checkouts SasPay et doit contenir l’URL publique HTTPS de LEGIW.',
    };
  }
  if (!isValidPublicHttpsUrl(raw)) {
    return {
      ok: false,
      missing: false,
      error:
        'APP_URL invalide en production : une URL publique HTTPS valide (hors localhost/IP privée) est requise.',
    };
  }
  return { ok: true, appUrl: raw };
}

export function evaluateStartupAppUrl(env: NodeJS.ProcessEnv = process.env): {
  status: 'ok' | 'warn_missing' | 'fatal_invalid';
  appUrl?: string;
  error?: string;
} {
  if (!isProductionEnv(env)) {
    return { status: 'ok' };
  }
  const check = validateProductionAppUrl(env);
  if (check.ok) {
    return { status: 'ok', appUrl: check.appUrl };
  }
  if (check.missing) {
    return {
      status: 'warn_missing',
      error: `${check.error} Le serveur démarre pour le premier déploiement Cloud Run, mais les paiements SasPay restent bloqués (503 APP_URL_REQUIRED) tant que APP_URL n’est pas configuré.`,
    };
  }
  return {
    status: 'fatal_invalid',
    error: check.error,
  };
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export async function createSession(
  userId: string,
  client: DbClient = db
): Promise<{ token: string; expiresAt: string }> {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  const id = generateId('sess');
  await client.execute(
    'INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES ($1, $2, $3, $4, $5)',
    [id, userId, tokenHash, expiresAt, nowIso()]
  );
  return { token, expiresAt };
}

export async function deleteSessionByToken(
  token: string,
  client: DbClient = db
): Promise<void> {
  const tokenHash = hashToken(token);
  await client.execute('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string') {
    return proto.split(',')[0].trim().toLowerCase() === 'https';
  }
  return false;
}

export function setSessionCookie(req: Request, res: Response, token: string): void {
  const https = isHttpsRequest(req);
  const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
  const attributes = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    'HttpOnly',
  ];
  if (https) {
    attributes.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attributes.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attributes.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const https = isHttpsRequest(req);
  const attributes = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
  ];
  if (https) {
    attributes.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attributes.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attributes.join('; '));
}

export function extractRequestToken(
  req: Request
): { token: string | null; source: 'bearer' | 'cookie' | null } {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return { token, source: 'bearer' };
  }
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken) {
    return { token: cookieToken, source: 'cookie' };
  }
  return { token: null, source: null };
}

function verifyCsrfForCookieMutation(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }
  if (req.headers['x-requested-with'] === 'XMLHttpRequest') {
    return true;
  }
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host;
  if (origin && host) {
    try {
      const originUrl = new URL(origin);
      return originUrl.host === host;
    } catch {
      return false;
    }
  }
  return false;
}

export async function requireAuth(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { token, source } = extractRequestToken(req);
    if (!token) {
      res.status(401).json({ error: 'Authentification requise. Veuillez vous connecter.' });
      return;
    }

    if (source === 'cookie' && !verifyCsrfForCookieMutation(req)) {
      res.status(403).json({ error: "Requête refusée (vérification d'origine)." });
      return;
    }

    const tokenHash = hashToken(token);
    const row = await db.queryOne<{
      session_id: string;
      expires_at: string;
      id: string;
      email: string;
      full_name: string;
      role_title: string;
      is_demo: boolean | number;
    }>(
      `SELECT s.id AS session_id, s.expires_at, u.id, u.email, u.full_name, u.role_title, u.is_demo
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1`,
      [tokenHash]
    );

    if (!row) {
      res.status(401).json({ error: 'Session invalide ou expirée.' });
      return;
    }

    if (new Date(row.expires_at).getTime() <= Date.now()) {
      await db.execute('DELETE FROM sessions WHERE id = $1', [row.session_id]);
      res.status(401).json({ error: 'Session expirée. Veuillez vous reconnecter.' });
      return;
    }

    req.authSessionId = row.session_id;
    req.authUser = {
      id: row.id,
      email: row.email,
      fullName: row.full_name,
      roleTitle: row.role_title,
      isDemo: Boolean(row.is_demo),
    };
    next();
  } catch (err) {
    next(err);
  }
}

export function normalizeCompanyRole(role: string): CompanyRole | null {
  if (role === 'owner' || role === 'admin' || role === 'agent') {
    return role;
  }
  return null;
}

export async function getCompanyMembership(
  companyId: string,
  userId: string,
  client: DbClient = db
): Promise<{ role: CompanyRole } | null> {
  if (!isValidId(companyId) || !isValidId(userId)) return null;
  const row = await client.queryOne<{ role: string }>(
    'SELECT role FROM company_members WHERE company_id = $1 AND user_id = $2',
    [companyId, userId]
  );
  if (!row) return null;
  const normalized = normalizeCompanyRole(row.role);
  if (!normalized) return null;
  return { role: normalized };
}

export function hasCompanyRole(
  membership: { role: CompanyRole } | null,
  allowedRoles: readonly CompanyRole[]
): boolean {
  if (!membership) return false;
  return allowedRoles.includes(membership.role);
}

export async function requireCompanyAccess(
  companyId: string,
  userId: string,
  allowedRoles: readonly CompanyRole[] = COMPANY_ROLES,
  client: DbClient = db
): Promise<{ ok: true; role: CompanyRole } | { ok: false; status: 403; error: string }> {
  const membership = await getCompanyMembership(companyId, userId, client);
  if (!membership) {
    return { ok: false, status: 403, error: 'Accès refusé à cette entreprise.' };
  }
  if (!hasCompanyRole(membership, allowedRoles)) {
    return {
      ok: false,
      status: 403,
      error: 'Permissions insuffisantes pour effectuer cette opération.',
    };
  }
  return { ok: true, role: membership.role };
}

export async function resolveCompanyAssignee(
  companyId: string,
  rawAssignedUserId: unknown,
  fallbackUserId: string | null,
  client: DbClient = db
): Promise<
  | { ok: true; userId: string | null }
  | { ok: false; status: 400; error: string }
> {
  if (rawAssignedUserId === undefined) {
    return { ok: true, userId: fallbackUserId };
  }
  if (rawAssignedUserId === null || rawAssignedUserId === '') {
    return { ok: true, userId: null };
  }
  if (!isValidId(rawAssignedUserId)) {
    return { ok: false, status: 400, error: "Identifiant d'utilisateur assigné invalide." };
  }
  const targetMembership = await getCompanyMembership(companyId, rawAssignedUserId, client);
  if (!targetMembership) {
    return {
      ok: false,
      status: 400,
      error: "L'utilisateur assigné n'appartient pas à cette entreprise.",
    };
  }
  return { ok: true, userId: rawAssignedUserId };
}

// --- Shared Multi-Instance Rate Limiter (PostgreSQL-backed when configured, memory fallback for offline tests) ---
interface RateBucket {
  count: number;
  resetAtMs: number;
}

const allLimiterStores: Array<Map<string, RateBucket>> = [];

export async function resetRateLimiters(): Promise<void> {
  for (const store of allLimiterStores) {
    store.clear();
  }
  if (isPostgresConfigured()) {
    await db.execute('DELETE FROM rate_limits').catch(() => {});
  }
}

export interface RateLimiterOptions {
  keyPrefix?: string;
  windowMs: number;
  maxRequests: number;
  message: string;
  keyGenerator?: (req: Request) => string;
}

export function createRateLimiter(options: RateLimiterOptions) {
  const store = new Map<string, RateBucket>();
  allLimiterStores.push(store);
  const prefix = options.keyPrefix || `rl_${allLimiterStores.length}`;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const now = Date.now();
      const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
      const rawKey = options.keyGenerator ? options.keyGenerator(req) : clientIp;
      const scopedKey = `${prefix}:${rawKey}`;

      let count = 0;
      let resetAtMs = now + options.windowMs;

      if (isPostgresConfigured()) {
        const nowIsoStr = new Date(now).toISOString();
        const expiresAtIso = new Date(now + options.windowMs).toISOString();

        const row = await db.queryOne<{ count: number; expires_at: string }>(
          `INSERT INTO rate_limits (key, window_start, count, expires_at)
           VALUES ($1, $2::timestamptz, 1, $3::timestamptz)
           ON CONFLICT (key) DO UPDATE SET
             count = CASE
               WHEN rate_limits.expires_at <= $2::timestamptz THEN 1
               ELSE rate_limits.count + 1
             END,
             window_start = CASE
               WHEN rate_limits.expires_at <= $2::timestamptz THEN $2::timestamptz
               ELSE rate_limits.window_start
             END,
             expires_at = CASE
               WHEN rate_limits.expires_at <= $2::timestamptz THEN $3::timestamptz
               ELSE rate_limits.expires_at
             END
           RETURNING count, expires_at`,
          [scopedKey, nowIsoStr, expiresAtIso]
        );

        count = Number(row?.count ?? 1);
        resetAtMs = row?.expires_at ? new Date(row.expires_at).getTime() : resetAtMs;

        // Opportunistic bounded cleanup of expired buckets (~2% of requests, awaited safely)
        if (Math.random() < 0.02) {
          try {
            await db.execute(
              `WITH expired AS (
                 SELECT key FROM rate_limits
                 WHERE expires_at <= NOW()
                 ORDER BY expires_at ASC
                 LIMIT 200
               )
               DELETE FROM rate_limits rl
               USING expired
               WHERE rl.key = expired.key`
            );
          } catch {
            // Non-fatal cleanup error
          }
        }
      } else {
        if (store.size > 5000) {
          for (const [k, bucket] of store.entries()) {
            if (bucket.resetAtMs <= now) store.delete(k);
          }
        }

        let bucket = store.get(scopedKey);
        if (!bucket || bucket.resetAtMs <= now) {
          bucket = { count: 0, resetAtMs: now + options.windowMs };
          store.set(scopedKey, bucket);
        }

        bucket.count += 1;
        count = bucket.count;
        resetAtMs = bucket.resetAtMs;
      }

      const remaining = Math.max(0, options.maxRequests - count);
      const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - now) / 1000));

      res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
      res.setHeader('X-RateLimit-Remaining', String(remaining));
      res.setHeader('X-RateLimit-Reset', String(Math.ceil(resetAtMs / 1000)));

      if (count > options.maxRequests) {
        res.setHeader('Retry-After', String(retryAfterSeconds));
        res.status(429).json({
          code: 'RATE_LIMITED',
          error: options.message,
          retryAfterSeconds,
        });
        return;
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}

export function isValidId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 2 &&
    value.length <= 64 &&
    /^[a-zA-Z0-9_-]+$/.test(value)
  );
}

export function cleanString(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

export function isValidEmail(email: string): boolean {
  return email.length >= 5 && email.length <= 180 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function pickEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T
): T {
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) {
    return value as T;
  }
  return fallback;
}
