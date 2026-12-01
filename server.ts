import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  checkPostgresConnection,
  closePool,
  db,
  generateId,
  isPostgresConfigured,
  logActivity,
  nowIso,
} from './server/db.ts';
import type { DbClient } from './server/db.ts';
import {
  cleanString,
  clearSessionCookie,
  createRateLimiter,
  createSession,
  deleteSessionByToken,
  evaluateStartupAppUrl,
  extractRequestToken,
  hashPassword,
  isProductionEnv,
  isValidEmail,
  isValidId,
  pickEnum,
  requireAuth,
  requireCompanyAccess,
  resolveCompanyAssignee,
  setSessionCookie,
  validateProductionAppUrl,
  verifyPassword,
} from './server/security.ts';
import type { AuthedRequest } from './server/security.ts';
import {
  getSasPayConfigStatus,
  MOBILE_MONEY_OPERATORS,
  SASPAY_PLANS,
} from './server/saspay.ts';
import {
  initiateReplyDeskSasPayCheckout,
  processSasPayWebhook,
  verifySasPayCheckoutSessionStatus,
} from './server/saspayService.ts';
import { seedDefaultCannedResponses, seedSampleWorkspaceData } from './server/seed.ts';
import { DEMO_ACCOUNTS, seedTwoDemoWorkspaces } from './server/demoAccounts.ts';

function resolveServerPort(): number {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--port' && args[i + 1]) {
      const parsed = Number(args[i + 1]);
      if (Number.isInteger(parsed) && parsed > 0) return parsed;
    } else if (arg.startsWith('--port=')) {
      const parsed = Number(arg.slice('--port='.length));
      if (Number.isInteger(parsed) && parsed > 0) return parsed;
    }
  }

  const nginxPort = Number(process.env.NGINX_PORT);
  const defaultAppPort = Number(process.env.DEFAULT_APP_PORT);
  const envPort = Number(process.env.PORT);

  // If running behind NGINX (e.g. AI Studio preview container), NGINX listens on NGINX_PORT (8080).
  // The app dev server MUST bind to DEFAULT_APP_PORT (3000) to prevent EADDRINUSE collisions.
  if (Number.isInteger(nginxPort) && envPort === nginxPort) {
    return Number.isInteger(defaultAppPort) && defaultAppPort > 0 ? defaultAppPort : 3000;
  }

  // In development, default to port 3000 (or DEFAULT_APP_PORT if configured)
  if (!isProductionEnv()) {
    return Number.isInteger(defaultAppPort) && defaultAppPort > 0 ? defaultAppPort : 3000;
  }

  // In standalone production (e.g. Render, Cloud Run), use the host-assigned PORT
  return Number.isInteger(envPort) && envPort > 0 ? envPort : 3000;
}

const PORT = resolveServerPort();
const INVITE_TTL_MS = 7 * 86_400_000;

interface RawBodyRequest extends Request {
  rawBody?: string;
}

export interface RateLimitConfigOverrides {
  loginIpMax?: number;
  loginAccountMax?: number;
  registerMax?: number;
  checkoutMax?: number;
  demoMax?: number;
}

export interface CreateAppOptions {
  rateLimits?: RateLimitConfigOverrides;
  injectTestErrorRoute?: boolean;
}

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void> | void
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

async function getUserCompanies(userId: string) {
  return db.query(
    `SELECT c.id, c.owner_id, c.name, c.slug, c.sector, c.currency, c.support_email,
            c.support_phone, c.ticket_prefix, c.plan, c.plan_status, c.next_billing_at,
            c.created_at, cm.role
     FROM companies c
     JOIN company_members cm ON cm.company_id = c.id
     WHERE cm.user_id = $1
     ORDER BY c.created_at ASC`,
    [userId]
  );
}

function makeSlug(name: string): string {
  const base = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return `${base || 'entreprise'}-${crypto.randomBytes(2).toString('hex')}`;
}

function isPgUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505';
}

async function nextTicketReference(
  companyId: string,
  fallbackPrefix: string,
  tx: DbClient
): Promise<string> {
  const row = await tx.queryOne<{ ticket_prefix: string; ticket_seq: number }>(
    `UPDATE companies
     SET ticket_seq = ticket_seq + 1
     WHERE id = $1
     RETURNING ticket_prefix, ticket_seq`,
    [companyId]
  );
  const prefix = row?.ticket_prefix || fallbackPrefix || 'RD';
  const num = 1000 + Number(row?.ticket_seq ?? 1);
  return `#${prefix}-${num}`;
}

export function resolveTicketDueDate(
  rawDueDate: unknown,
  defaultDueDate = new Date(Date.now() + 172800_000).toISOString().slice(0, 10)
): string | null {
  if (rawDueDate === undefined) {
    return defaultDueDate;
  }
  if (rawDueDate === null) {
    return null;
  }
  return cleanString(rawDueDate, 20) || null;
}

export function createReplyDeskApp(options: CreateAppOptions = {}) {
  const app = express();
  app.set('trust proxy', 1);

  const limits = {
    loginIpMax: options.rateLimits?.loginIpMax ?? 20,
    loginAccountMax: options.rateLimits?.loginAccountMax ?? 8,
    registerMax: options.rateLimits?.registerMax ?? 6,
    checkoutMax: options.rateLimits?.checkoutMax ?? 6,
    demoMax: options.rateLimits?.demoMax ?? 8,
  };

  const loginIpLimiter = createRateLimiter({
    keyPrefix: 'login_ip',
    windowMs: 15 * 60_000,
    maxRequests: limits.loginIpMax,
    message: 'Trop de tentatives de connexion depuis cette adresse. Réessayez plus tard.',
  });

  const loginAccountLimiter = createRateLimiter({
    keyPrefix: 'login_acct',
    windowMs: 15 * 60_000,
    maxRequests: limits.loginAccountMax,
    keyGenerator: (req) => {
      const ip = req.ip || req.socket?.remoteAddress || 'unknown';
      const email = cleanString(req.body?.email, 180).toLowerCase() || 'unknown';
      return `${ip}:${email}`;
    },
    message: 'Trop de tentatives de connexion pour ce compte. Réessayez dans quelques minutes.',
  });

  const registerLimiter = createRateLimiter({
    keyPrefix: 'register',
    windowMs: 15 * 60_000,
    maxRequests: limits.registerMax,
    message: "Trop de tentatives d'inscription. Veuillez patienter avant de réessayer.",
  });

  const checkoutLimiter = createRateLimiter({
    keyPrefix: 'checkout',
    windowMs: 5 * 60_000,
    maxRequests: limits.checkoutMax,
    keyGenerator: (req) => {
      const authed = req as AuthedRequest;
      const companyId = req.params?.companyId || 'unknown';
      const userId = authed.authUser?.id || req.ip || 'unknown';
      return `${companyId}:${userId}`;
    },
    message: 'Trop de demandes de paiement initiées. Veuillez patienter quelques minutes.',
  });

  const demoLimiter = createRateLimiter({
    keyPrefix: 'demo',
    windowMs: 15 * 60_000,
    maxRequests: limits.demoMax,
    message: 'Trop de demandes de session de démonstration.',
  });

  app.use(
    express.json({
      limit: '1mb',
      verify: (req: RawBodyRequest, _res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    })
  );

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // --- Health check ---
  app.get('/api/health', async (_req, res) => {
    const dbCheck = await checkPostgresConnection();
    const statusCode = isProductionEnv() && !dbCheck.ok ? 503 : 200;
    res.status(statusCode).json({
      ok: dbCheck.ok,
      service: 'replydesk',
      database: 'postgresql',
      databaseStatus: dbCheck.ok ? 'connected' : 'unavailable',
      environment: process.env.NODE_ENV || 'development',
      timestamp: nowIso(),
    });
  });

  // --- Auth routes ---
  app.post(
    '/api/auth/register',
    registerLimiter,
    asyncHandler(async (req: Request, res: Response) => {
      const email = cleanString(req.body?.email, 180).toLowerCase();
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const fullName = cleanString(req.body?.fullName, 120);
      const companyName = cleanString(req.body?.companyName, 120);
      const roleTitle = cleanString(req.body?.roleTitle, 80) || 'Responsable Support';
      const companyCurrency = pickEnum(req.body?.currency, ['XOF', 'XAF', 'EUR', 'USD'] as const, 'XAF');

      if (!isValidEmail(email)) {
        res.status(400).json({ error: 'Adresse email invalide.' });
        return;
      }
      if (password.length < 8 || password.length > 128) {
        res.status(400).json({ error: 'Le mot de passe doit contenir entre 8 et 128 caractères.' });
        return;
      }
      if (fullName.length < 2) {
        res.status(400).json({ error: 'Veuillez saisir votre nom complet.' });
        return;
      }

      const userId = generateId('usr');
      const now = nowIso();
      const passwordHash = hashPassword(password);

      try {
        await db.withTransaction(async (tx) => {
          const existing = await tx.queryOne<{ id: string }>(
            'SELECT id FROM users WHERE LOWER(email) = $1',
            [email]
          );
          if (existing) {
            const conflict = new Error('Un compte existe déjà avec cette adresse email.') as Error & {
              statusCode?: number;
              code?: string;
            };
            conflict.statusCode = 409;
            conflict.code = 'EMAIL_ALREADY_EXISTS';
            throw conflict;
          }

          await tx.execute(
            `INSERT INTO users (id, email, full_name, role_title, password_hash, is_demo, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, FALSE, $6, $7)`,
            [userId, email, fullName, roleTitle, passwordHash, now, now]
          );

          if (companyName.length >= 2) {
            const companyId = generateId('cmp');
            const prefix = companyName.replace(/[^a-zA-Z]/g, '').slice(0, 3).toUpperCase() || 'RD';
            await tx.execute(
              `INSERT INTO companies (id, owner_id, name, slug, sector, currency, support_email, support_phone, ticket_prefix, plan, plan_status, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'starter', 'active', $10, $11)`,
              [
                companyId,
                userId,
                companyName,
                makeSlug(companyName),
                'Services & Support',
                companyCurrency,
                email,
                '',
                prefix,
                now,
                now,
              ]
            );

            await tx.execute(
              `INSERT INTO company_members (id, company_id, user_id, role, member_name, member_email, created_at)
               VALUES ($1, $2, $3, 'owner', $4, $5, $6)`,
              [generateId('mem'), companyId, userId, fullName, email, now]
            );
            await seedDefaultCannedResponses(companyId, tx);
            await logActivity(companyId, fullName, 'company_created', `Entreprise "${companyName}" créée`, tx);
          }

          // Attach any valid pending invitations matching this email
          const pendingInvites = await tx.query<{ id: string; company_id: string; role: string }>(
            `SELECT id, company_id, role
             FROM company_invites
             WHERE LOWER(email) = $1 AND status = 'pending'
               AND (expires_at IS NULL OR expires_at > $2::timestamptz)
             FOR UPDATE`,
            [email, now]
          );

          for (const inv of pendingInvites) {
            const normalizedRole = inv.role === 'admin' ? 'admin' : 'agent';
            await tx.execute(
              `INSERT INTO company_members (id, company_id, user_id, role, member_name, member_email, created_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7)
               ON CONFLICT (company_id, user_id) DO NOTHING`,
              [generateId('mem'), inv.company_id, userId, normalizedRole, fullName, email, now]
            );

            await tx.execute(
              `UPDATE company_invites SET status = 'accepted', accepted_at = $1 WHERE id = $2`,
              [now, inv.id]
            );

            await logActivity(
              inv.company_id,
              fullName,
              'invite_accepted',
              `${fullName} a rejoint l'entreprise via invitation`,
              tx
            );
          }
        });
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          res.status(409).json({
            code: 'EMAIL_ALREADY_EXISTS',
            error: 'Un compte existe déjà avec cette adresse email.',
          });
          return;
        }
        throw err;
      }

      const { token } = await createSession(userId);
      setSessionCookie(req, res, token);

      res.status(201).json({
        token,
        user: { id: userId, email, fullName, roleTitle, isDemo: false },
        companies: await getUserCompanies(userId),
      });
    })
  );

  app.post(
    '/api/auth/login',
    loginIpLimiter,
    loginAccountLimiter,
    asyncHandler(async (req: Request, res: Response) => {
      const email = cleanString(req.body?.email, 180).toLowerCase();
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!isValidEmail(email) || !password) {
        res.status(400).json({ error: 'Email et mot de passe requis.' });
        return;
      }

      const userRow = await db.queryOne<{
        id: string;
        email: string;
        full_name: string;
        role_title: string;
        password_hash: string;
        is_demo: boolean | number;
      }>(
        'SELECT id, email, full_name, role_title, password_hash, is_demo FROM users WHERE LOWER(email) = $1',
        [email]
      );

      if (!userRow || !verifyPassword(password, userRow.password_hash)) {
        res.status(401).json({ error: 'Identifiants incorrects.' });
        return;
      }

      const { token } = await createSession(userRow.id);
      setSessionCookie(req, res, token);

      res.json({
        token,
        user: {
          id: userRow.id,
          email: userRow.email,
          fullName: userRow.full_name,
          roleTitle: userRow.role_title,
          isDemo: Boolean(userRow.is_demo),
        },
        companies: await getUserCompanies(userRow.id),
      });
    })
  );

  const blockDemoInProduction: RequestHandler = (_req, res, next) => {
    if (isProductionEnv()) {
      res.status(403).json({
        code: 'DEMO_DISABLED_IN_PRODUCTION',
        error: 'Le mode démonstration est désactivé en production.',
      });
      return;
    }
    next();
  };

  app.post(
    '/api/auth/demo',
    blockDemoInProduction,
    demoLimiter,
    asyncHandler(async (req: Request, res: Response) => {
      const suffix = crypto.randomBytes(3).toString('hex');
      const userId = generateId('usr');
      const now = nowIso();
      const demoEmail = `demo.${suffix}@replydesk.app`;
      const demoName = 'Ariel Christ (Test)';
      const tempSecret = crypto.randomBytes(24).toString('hex');
      const companyId = generateId('cmp');

      await db.withTransaction(async (tx) => {
        await tx.execute(
          `INSERT INTO users (id, email, full_name, role_title, password_hash, is_demo, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7)`,
          [userId, demoEmail, demoName, 'Fondateur & Admin', hashPassword(tempSecret), now, now]
        );

        await tx.execute(
          `INSERT INTO companies (id, owner_id, name, slug, sector, currency, support_email, support_phone, ticket_prefix, plan, plan_status, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pro', 'trial', $10, $11)`,
          [
            companyId,
            userId,
            'Atelier Digital Express',
            makeSlug('Atelier Digital Express'),
            'E-commerce & Services B2B',
            'XAF',
            'support@atelierdigital.cm',
            '+237 6 70 00 11 22',
            'RD',
            now,
            now,
          ]
        );

        await tx.execute(
          `INSERT INTO company_members (id, company_id, user_id, role, member_name, member_email, created_at)
           VALUES ($1, $2, $3, 'owner', $4, $5, $6)`,
          [generateId('mem'), companyId, userId, demoName, demoEmail, now]
        );
      });

      await seedSampleWorkspaceData(companyId, userId, demoName);

      const { token } = await createSession(userId);
      setSessionCookie(req, res, token);

      res.status(201).json({
        token,
        user: {
          id: userId,
          email: demoEmail,
          fullName: demoName,
          roleTitle: 'Fondateur & Admin',
          isDemo: true,
        },
        companies: await getUserCompanies(userId),
      });
    })
  );

  app.get(
    '/api/auth/demo-accounts',
    (_req: Request, res: Response) => {
      if (isProductionEnv()) {
        res.status(403).json({
          code: 'DEMO_DISABLED_IN_PRODUCTION',
          error: 'Le mode démonstration est désactivé en production.',
        });
        return;
      }
      res.json({
        ok: true,
        accounts: DEMO_ACCOUNTS.map((acc) => ({
          key: acc.key,
          email: acc.email,
          fullName: acc.fullName,
          role: acc.role,
          companyName: acc.companyName,
          companyId: acc.companyId,
          currency: acc.currency,
          sector: acc.sector,
          badge: acc.badge,
        })),
      });
    }
  );

  app.post(
    '/api/auth/demo-login',
    blockDemoInProduction,
    demoLimiter,
    asyncHandler(async (req: Request, res: Response) => {
      const key = cleanString(req.body?.key, 32) || 'atelier_owner';
      const target = DEMO_ACCOUNTS.find((a) => a.key === key) || DEMO_ACCOUNTS[0];

      await seedTwoDemoWorkspaces();

      const userRow = await db.queryOne<{
        id: string;
        email: string;
        full_name: string;
        role_title: string;
        is_demo: boolean;
      }>(
        'SELECT id, email, full_name, role_title, is_demo FROM users WHERE LOWER(email) = $1',
        [target.email.toLowerCase()]
      );

      if (!userRow) {
        res.status(404).json({ error: 'Compte de démonstration introuvable.' });
        return;
      }

      const { token } = await createSession(userRow.id);
      setSessionCookie(req, res, token);

      res.json({
        token,
        user: {
          id: userRow.id,
          email: userRow.email,
          fullName: userRow.full_name,
          roleTitle: userRow.role_title,
          isDemo: true,
        },
        companies: await getUserCompanies(userRow.id),
      });
    })
  );

  app.post(
    '/api/auth/logout',
    asyncHandler(async (req: Request, res: Response) => {
      const { token } = extractRequestToken(req);
      if (token) {
        await deleteSessionByToken(token);
      }
      clearSessionCookie(req, res);
      res.json({ ok: true });
    })
  );

  app.get(
    '/api/auth/me',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const user = req.authUser!;
      res.json({
        user,
        companies: await getUserCompanies(user.id),
      });
    })
  );

  app.patch(
    '/api/auth/me',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const user = req.authUser!;
      const fullName = cleanString(req.body?.fullName, 120);
      const roleTitle = cleanString(req.body?.roleTitle, 80);
      const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
      const currentPassword =
        typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';

      const now = nowIso();
      const nextName = fullName.length >= 2 ? fullName : user.fullName;
      const nextRole = roleTitle.length >= 2 ? roleTitle : user.roleTitle;

      if (newPassword) {
        if (newPassword.length < 8 || newPassword.length > 128) {
          res.status(400).json({
            error: 'Le nouveau mot de passe doit contenir entre 8 et 128 caractères.',
          });
          return;
        }
        if (!user.isDemo || isProductionEnv()) {
          const row = await db.queryOne<{ password_hash: string }>(
            'SELECT password_hash FROM users WHERE id = $1',
            [user.id]
          );
          if (!row || !verifyPassword(currentPassword, row.password_hash)) {
            res.status(400).json({ error: 'Mot de passe actuel incorrect.' });
            return;
          }
        }
        await db.execute(
          'UPDATE users SET full_name = $1, role_title = $2, password_hash = $3, is_demo = FALSE, updated_at = $4 WHERE id = $5',
          [nextName, nextRole, hashPassword(newPassword), now, user.id]
        );
      } else {
        await db.execute(
          'UPDATE users SET full_name = $1, role_title = $2, updated_at = $3 WHERE id = $4',
          [nextName, nextRole, now, user.id]
        );
      }

      await db.execute('UPDATE company_members SET member_name = $1 WHERE user_id = $2', [
        nextName,
        user.id,
      ]);

      res.json({
        user: {
          ...user,
          fullName: nextName,
          roleTitle: nextRole,
          isDemo: newPassword ? false : user.isDemo,
        },
      });
    })
  );

  // --- User Pending Invitations (self-service for already registered users) ---
  app.get(
    '/api/invitations',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const user = req.authUser!;
      const now = nowIso();
      const invitations = await db.query(
        `SELECT ci.id, ci.company_id, ci.full_name, ci.email, ci.role, ci.status, ci.created_at, ci.expires_at,
                c.name AS company_name
         FROM company_invites ci
         JOIN companies c ON c.id = ci.company_id
         WHERE LOWER(ci.email) = $1 AND ci.status = 'pending'
           AND (ci.expires_at IS NULL OR ci.expires_at > $2::timestamptz)
         ORDER BY ci.created_at DESC`,
        [user.email.toLowerCase(), now]
      );

      res.json({ invitations });
    })
  );

  app.post(
    '/api/invitations/:inviteId/accept',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const user = req.authUser!;
      const { inviteId } = req.params;
      if (!isValidId(inviteId)) {
        res.status(400).json({ error: "Identifiant d'invitation invalide." });
        return;
      }

      const now = nowIso();
      const outcome = await db.withTransaction(async (tx) => {
        const invite = await tx.queryOne<{
          id: string;
          company_id: string;
          email: string;
          role: string;
          status: string;
          expires_at: string | null;
        }>('SELECT * FROM company_invites WHERE id = $1 FOR UPDATE', [inviteId]);

        if (!invite || invite.email.toLowerCase() !== user.email.toLowerCase()) {
          return { status: 404, body: { error: 'Invitation introuvable.' } };
        }
        if (invite.status !== 'pending') {
          return { status: 409, body: { error: "Cette invitation n'est plus en attente." } };
        }
        if (invite.expires_at && new Date(invite.expires_at).getTime() <= Date.now()) {
          await tx.execute("UPDATE company_invites SET status = 'expired' WHERE id = $1", [
            invite.id,
          ]);
          return { status: 410, body: { error: 'Cette invitation a expiré.' } };
        }

        const normalizedRole = invite.role === 'admin' ? 'admin' : 'agent';
        await tx.execute(
          `INSERT INTO company_members (id, company_id, user_id, role, member_name, member_email, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (company_id, user_id) DO NOTHING`,
          [
            generateId('mem'),
            invite.company_id,
            user.id,
            normalizedRole,
            user.fullName,
            user.email,
            now,
          ]
        );

        await tx.execute(
          "UPDATE company_invites SET status = 'accepted', accepted_at = $1 WHERE id = $2",
          [now, invite.id]
        );
        await logActivity(
          invite.company_id,
          user.fullName,
          'invite_accepted',
          `${user.fullName} a accepté l'invitation`,
          tx
        );

        return { status: 200, body: null };
      });

      if (outcome.status !== 200) {
        res.status(outcome.status).json(outcome.body);
        return;
      }

      res.json({ ok: true, companies: await getUserCompanies(user.id) });
    })
  );

  app.post(
    '/api/invitations/:inviteId/decline',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const user = req.authUser!;
      const { inviteId } = req.params;
      if (!isValidId(inviteId)) {
        res.status(400).json({ error: "Identifiant d'invitation invalide." });
        return;
      }

      const outcome = await db.withTransaction(async (tx) => {
        const invite = await tx.queryOne<{
          id: string;
          email: string;
          status: string;
          expires_at: string | null;
        }>('SELECT id, email, status, expires_at FROM company_invites WHERE id = $1 FOR UPDATE', [
          inviteId,
        ]);

        if (!invite || invite.email.toLowerCase() !== user.email.toLowerCase()) {
          return { status: 404, body: { error: 'Invitation introuvable.' } };
        }
        if (invite.status !== 'pending') {
          return { status: 409, body: { error: "Cette invitation n'est plus en attente." } };
        }
        if (invite.expires_at && new Date(invite.expires_at).getTime() <= Date.now()) {
          await tx.execute("UPDATE company_invites SET status = 'expired' WHERE id = $1", [
            invite.id,
          ]);
          return { status: 410, body: { error: 'Cette invitation a expiré.' } };
        }

        await tx.execute("UPDATE company_invites SET status = 'declined' WHERE id = $1", [invite.id]);
        return { status: 200, body: { ok: true } };
      });

      res.status(outcome.status).json(outcome.body);
    })
  );

  // --- Companies routes ---
  app.get(
    '/api/companies',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      res.json({ companies: await getUserCompanies(req.authUser!.id) });
    })
  );

  app.post(
    '/api/companies',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const user = req.authUser!;
      const name = cleanString(req.body?.name, 120);
      const sector = cleanString(req.body?.sector, 100) || 'Services & Commerce';
      const currency = pickEnum(req.body?.currency, ['XOF', 'XAF', 'EUR', 'USD'] as const, 'XAF');
      const supportEmail = cleanString(req.body?.supportEmail, 180) || user.email;
      const supportPhone = cleanString(req.body?.supportPhone, 40);
      const rawPrefix = cleanString(req.body?.ticketPrefix, 6)
        .replace(/[^a-zA-Z0-9]/g, '')
        .toUpperCase();
      const ticketPrefix = rawPrefix.length >= 2 ? rawPrefix : 'RD';
      const populateSample = Boolean(req.body?.populateSample);

      if (name.length < 2) {
        res
          .status(400)
          .json({ error: "Le nom de l'entreprise doit contenir au moins 2 caractères." });
        return;
      }

      const companyId = generateId('cmp');
      const now = nowIso();

      await db.withTransaction(async (tx) => {
        await tx.execute(
          `INSERT INTO companies (id, owner_id, name, slug, sector, currency, support_email, support_phone, ticket_prefix, plan, plan_status, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'starter', 'active', $10, $11)`,
          [
            companyId,
            user.id,
            name,
            makeSlug(name),
            sector,
            currency,
            supportEmail,
            supportPhone,
            ticketPrefix,
            now,
            now,
          ]
        );

        await tx.execute(
          `INSERT INTO company_members (id, company_id, user_id, role, member_name, member_email, created_at)
           VALUES ($1, $2, $3, 'owner', $4, $5, $6)`,
          [generateId('mem'), companyId, user.id, user.fullName, user.email, now]
        );

        await seedDefaultCannedResponses(companyId, tx);
        await logActivity(companyId, user.fullName, 'company_created', `Entreprise "${name}" créée`, tx);
      });

      if (populateSample && !isProductionEnv()) {
        await seedSampleWorkspaceData(companyId, user.id, user.fullName);
      }

      const company = await db.queryOne(
        `SELECT c.id, c.owner_id, c.name, c.slug, c.sector, c.currency, c.support_email,
                c.support_phone, c.ticket_prefix, c.plan, c.plan_status, c.next_billing_at,
                c.created_at, cm.role
         FROM companies c
         JOIN company_members cm ON cm.company_id = c.id
         WHERE c.id = $1 AND cm.user_id = $2`,
        [companyId, user.id]
      );

      res.status(201).json({ company });
    })
  );

  app.patch(
    '/api/companies/:companyId',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id, ['owner', 'admin']);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }

      const current = await db.queryOne<Record<string, string>>(
        'SELECT * FROM companies WHERE id = $1',
        [companyId]
      );
      if (!current) {
        res.status(404).json({ error: 'Entreprise introuvable.' });
        return;
      }

      const name = cleanString(req.body?.name, 120) || current.name;
      const sector = cleanString(req.body?.sector, 100) || current.sector;
      const currency = pickEnum(
        req.body?.currency,
        ['XOF', 'XAF', 'EUR', 'USD'] as const,
        (['XOF', 'XAF', 'EUR', 'USD'].includes(current.currency)
          ? current.currency
          : 'XAF') as 'XOF' | 'XAF' | 'EUR' | 'USD'
      );
      const supportEmail = cleanString(req.body?.supportEmail, 180) || current.support_email;
      const supportPhone =
        req.body?.supportPhone !== undefined
          ? cleanString(req.body.supportPhone, 40)
          : current.support_phone;
      const rawPrefix = cleanString(req.body?.ticketPrefix, 6)
        .replace(/[^a-zA-Z0-9]/g, '')
        .toUpperCase();
      const ticketPrefix = rawPrefix.length >= 2 ? rawPrefix : current.ticket_prefix;

      await db.execute(
        `UPDATE companies
         SET name = $1, sector = $2, currency = $3, support_email = $4, support_phone = $5, ticket_prefix = $6, updated_at = $7
         WHERE id = $8`,
        [name, sector, currency, supportEmail, supportPhone, ticketPrefix, nowIso(), companyId]
      );

      await logActivity(
        companyId,
        req.authUser!.fullName,
        'company_updated',
        `Paramètres de l'entreprise "${name}" mis à jour`
      );

      const updated = await db.queryOne(
        `SELECT c.id, c.owner_id, c.name, c.slug, c.sector, c.currency, c.support_email,
                c.support_phone, c.ticket_prefix, c.plan, c.plan_status, c.next_billing_at,
                c.created_at, cm.role
         FROM companies c
         JOIN company_members cm ON cm.company_id = c.id
         WHERE c.id = $1 AND cm.user_id = $2`,
        [companyId, req.authUser!.id]
      );

      res.json({ company: updated });
    })
  );

  app.get(
    '/api/companies/:companyId/members',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id, [
        'owner',
        'admin',
        'agent',
      ]);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }

      const members = await db.query(
        'SELECT id, user_id, role, member_name, member_email, created_at FROM company_members WHERE company_id = $1 ORDER BY created_at ASC',
        [companyId]
      );

      const now = nowIso();
      const invites =
        access.role === 'owner' || access.role === 'admin'
          ? await db.query(
              `SELECT id, full_name, email, role, status, created_at, expires_at
               FROM company_invites
               WHERE company_id = $1 AND status = 'pending'
                 AND (expires_at IS NULL OR expires_at > $2::timestamptz)
               ORDER BY created_at DESC`,
              [companyId, now]
            )
          : [];

      res.json({ members, invites });
    })
  );

  app.post(
    '/api/companies/:companyId/members',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id, ['owner', 'admin']);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }

      const fullName = cleanString(req.body?.fullName, 120);
      const email = cleanString(req.body?.email, 180).toLowerCase();
      const role = pickEnum(req.body?.role, ['admin', 'agent'] as const, 'agent');

      // Only the company owner can invite or add administrators
      if (role === 'admin' && access.role !== 'owner') {
        res.status(403).json({
          error: 'Seul le propriétaire de l’entreprise peut ajouter ou inviter un administrateur.',
        });
        return;
      }

      if (fullName.length < 2 || !isValidEmail(email)) {
        res.status(400).json({ error: 'Nom et email valides requis.' });
        return;
      }

      const now = nowIso();
      const expiresAt = new Date(Date.now() + INVITE_TTL_MS).toISOString();

      try {
        const result = await db.withTransaction(async (tx) => {
          // Serialize member/invite mutations per company to prevent concurrent duplicate inserts
          await tx.execute('SELECT id FROM companies WHERE id = $1 FOR UPDATE', [companyId]);

          const existingUser = await tx.queryOne<{ id: string; full_name: string; email: string }>(
            'SELECT id, full_name, email FROM users WHERE LOWER(email) = $1',
            [email]
          );

          if (existingUser) {
            const already = await tx.queryOne<{ id: string }>(
              'SELECT id FROM company_members WHERE company_id = $1 AND user_id = $2',
              [companyId, existingUser.id]
            );
            if (already) {
              return {
                status: 409 as const,
                body: { error: "Cet utilisateur fait déjà partie de l'entreprise." },
              };
            }

            const id = generateId('mem');
            await tx.execute(
              'INSERT INTO company_members (id, company_id, user_id, role, member_name, member_email, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
              [id, companyId, existingUser.id, role, existingUser.full_name, existingUser.email, now]
            );

            await tx.execute(
              `UPDATE company_invites
               SET status = 'accepted', accepted_at = $1
               WHERE company_id = $2 AND LOWER(email) = $3 AND status = 'pending'`,
              [now, companyId, email]
            );

            await logActivity(
              companyId,
              req.authUser!.fullName,
              'member_added',
              `${existingUser.full_name} ajouté comme ${role}`,
              tx
            );

            return { status: 201 as const, body: { type: 'member', id } };
          }

          await tx.execute(
            `UPDATE company_invites
             SET status = 'expired'
             WHERE company_id = $1 AND LOWER(email) = $2 AND status = 'pending'
               AND expires_at IS NOT NULL AND expires_at <= $3::timestamptz`,
            [companyId, email, now]
          );

          const existingPendingInvite = await tx.queryOne<{ id: string }>(
            `SELECT id FROM company_invites
             WHERE company_id = $1 AND LOWER(email) = $2 AND status = 'pending'`,
            [companyId, email]
          );

          if (existingPendingInvite) {
            return {
              status: 409 as const,
              body: { error: 'Une invitation est déjà en attente pour cette adresse email.' },
            };
          }

          const inviteId = generateId('inv');
          await tx.execute(
            `INSERT INTO company_invites (id, company_id, full_name, email, role, status, invited_by_user_id, expires_at, created_at)
             VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7, $8)`,
            [inviteId, companyId, fullName, email, role, req.authUser!.id, expiresAt, now]
          );

          await logActivity(
            companyId,
            req.authUser!.fullName,
            'member_invited',
            `Invitation envoyée à ${email} (${role})`,
            tx
          );

          return {
            status: 201 as const,
            body: {
              type: 'invite',
              invite: {
                id: inviteId,
                full_name: fullName,
                email,
                role,
                status: 'pending',
                expires_at: expiresAt,
                created_at: now,
              },
            },
          };
        });

        res.status(result.status).json(result.body);
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          res.status(409).json({
            code: 'CONFLICT',
            error: 'Ce membre ou cette invitation existe déjà pour cette entreprise.',
          });
          return;
        }
        throw err;
      }
    })
  );

  app.patch(
    '/api/companies/:companyId/members/:memberId',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId, memberId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id, ['owner']);
      if (!access.ok || !isValidId(memberId)) {
        res.status(403).json({
          error: access.ok ? 'Identifiant membre invalide.' : access.error,
        });
        return;
      }

      const target = await db.queryOne<{
        id: string;
        user_id: string;
        role: string;
        member_name: string;
      }>('SELECT id, user_id, role, member_name FROM company_members WHERE id = $1 AND company_id = $2', [
        memberId,
        companyId,
      ]);

      if (!target) {
        res.status(404).json({ error: 'Membre introuvable.' });
        return;
      }
      if (target.role === 'owner') {
        res.status(400).json({ error: 'Le rôle du propriétaire ne peut pas être rétrogradé.' });
        return;
      }

      const nextRole = pickEnum(req.body?.role, ['admin', 'agent'] as const, 'agent');
      await db.execute('UPDATE company_members SET role = $1 WHERE id = $2 AND company_id = $3', [
        nextRole,
        memberId,
        companyId,
      ]);

      await logActivity(
        companyId,
        req.authUser!.fullName,
        'member_role_updated',
        `Rôle de ${target.member_name} modifié vers ${nextRole}`
      );

      const updated = await db.queryOne(
        'SELECT id, user_id, role, member_name, member_email, created_at FROM company_members WHERE id = $1',
        [memberId]
      );

      res.json({ member: updated });
    })
  );

  app.delete(
    '/api/companies/:companyId/members/:memberId',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId, memberId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id, ['owner', 'admin']);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      if (!isValidId(memberId)) {
        res.status(400).json({ error: 'Identifiant membre invalide.' });
        return;
      }

      const target = await db.queryOne<{
        id: string;
        user_id: string;
        role: string;
        member_name: string;
      }>('SELECT id, user_id, role, member_name FROM company_members WHERE id = $1 AND company_id = $2', [
        memberId,
        companyId,
      ]);

      if (!target) {
        res.status(404).json({ error: 'Membre introuvable.' });
        return;
      }
      if (target.role === 'owner') {
        res.status(403).json({ error: 'Le propriétaire de l’entreprise ne peut pas être retiré.' });
        return;
      }
      if (access.role === 'admin' && target.role === 'admin') {
        res.status(403).json({
          error: 'Un administrateur ne peut pas retirer un autre administrateur.',
        });
        return;
      }

      await db.execute('DELETE FROM company_members WHERE id = $1 AND company_id = $2', [
        memberId,
        companyId,
      ]);
      await logActivity(
        companyId,
        req.authUser!.fullName,
        'member_removed',
        `${target.member_name} retiré de l'entreprise`
      );
      res.json({ ok: true });
    })
  );

  app.delete(
    '/api/companies/:companyId/invites/:inviteId',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId, inviteId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id, ['owner', 'admin']);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      if (!isValidId(inviteId)) {
        res.status(400).json({ error: "Identifiant d'invitation invalide." });
        return;
      }

      const invite = await db.queryOne<{
        id: string;
        email: string;
        role: string;
        status: string;
      }>('SELECT id, email, role, status FROM company_invites WHERE id = $1 AND company_id = $2', [
        inviteId,
        companyId,
      ]);

      if (!invite || invite.status !== 'pending') {
        res.status(404).json({ error: 'Invitation en attente introuvable.' });
        return;
      }

      if (access.role === 'admin' && invite.role === 'admin') {
        res.status(403).json({
          error: 'Seul le propriétaire peut annuler une invitation administrateur.',
        });
        return;
      }

      await db.execute(
        "UPDATE company_invites SET status = 'revoked' WHERE id = $1 AND company_id = $2",
        [inviteId, companyId]
      );

      await logActivity(
        companyId,
        req.authUser!.fullName,
        'invite_revoked',
        `Invitation annulée pour ${invite.email}`
      );
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/companies/:companyId/seed',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      if (isProductionEnv()) {
        res.status(403).json({
          code: 'SEED_DISABLED_IN_PRODUCTION',
          error: 'Le remplissage de démonstration est désactivé en production.',
        });
        return;
      }

      const { companyId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id, ['owner', 'admin']);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }

      await seedSampleWorkspaceData(companyId, req.authUser!.id, req.authUser!.fullName);
      res.json({ ok: true });
    })
  );

  // --- Dashboard ---
  app.get(
    '/api/companies/:companyId/dashboard',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id, [
        'owner',
        'admin',
        'agent',
      ]);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }

      const canViewBilling = access.role === 'owner' || access.role === 'admin';

      const [
        summaryCounts,
        channelBreakdown,
        recentConversations,
        recentTickets,
        recentActivity,
        mobileMoneyRow,
      ] = await Promise.all([
        db.queryOne<{
          clients_count: number;
          open_convs: number;
          pending_convs: number;
          resolved_convs: number;
          active_tickets: number;
          urgent_tickets: number;
          resolved_tickets: number;
        }>(
          `SELECT
             (SELECT COUNT(*)::int FROM clients WHERE company_id = $1) AS clients_count,
             (SELECT COUNT(*) FILTER (WHERE status = 'open')::int FROM conversations WHERE company_id = $1) AS open_convs,
             (SELECT COUNT(*) FILTER (WHERE status = 'pending')::int FROM conversations WHERE company_id = $1) AS pending_convs,
             (SELECT COUNT(*) FILTER (WHERE status = 'resolved')::int FROM conversations WHERE company_id = $1) AS resolved_convs,
             (SELECT COUNT(*) FILTER (WHERE status IN ('new', 'in_progress', 'waiting_client'))::int FROM tickets WHERE company_id = $1) AS active_tickets,
             (SELECT COUNT(*) FILTER (WHERE priority IN ('high', 'urgent') AND status NOT IN ('resolved', 'closed'))::int FROM tickets WHERE company_id = $1) AS urgent_tickets,
             (SELECT COUNT(*) FILTER (WHERE status IN ('resolved', 'closed'))::int FROM tickets WHERE company_id = $1) AS resolved_tickets`,
          [companyId]
        ),
        db.query(
          'SELECT channel, COUNT(*)::int AS count FROM conversations WHERE company_id = $1 GROUP BY channel',
          [companyId]
        ),
        db.query(
          `SELECT cv.id, cv.subject, cv.channel, cv.status, cv.priority, cv.unread_count, cv.last_message_preview, cv.last_message_at,
                  cl.full_name AS client_name, cl.organization AS client_org
           FROM conversations cv
           JOIN clients cl ON cl.id = cv.client_id
           WHERE cv.company_id = $1
           ORDER BY cv.last_message_at DESC
           LIMIT 5`,
          [companyId]
        ),
        db.query(
          `SELECT t.id, t.reference, t.title, t.category, t.priority, t.status, t.due_date, t.updated_at,
                  cl.full_name AS client_name
           FROM tickets t
           JOIN clients cl ON cl.id = t.client_id
           WHERE t.company_id = $1
           ORDER BY t.updated_at DESC
           LIMIT 5`,
          [companyId]
        ),
        db.query(
          `SELECT id, actor_name, action_type, summary, created_at
           FROM activity_logs
           WHERE company_id = $1
           ORDER BY created_at DESC
           LIMIT 8`,
          [companyId]
        ),
        canViewBilling
          ? db.queryOne<{ total: number }>(
              "SELECT COALESCE(SUM(amount), 0)::bigint AS total FROM saspay_transactions WHERE company_id = $1 AND status = 'succeeded'",
              [companyId]
            )
          : Promise.resolve({ total: 0 }),
      ]);

      const clientsCount = Number(summaryCounts?.clients_count ?? 0);
      const openConvs = Number(summaryCounts?.open_convs ?? 0);
      const pendingConvs = Number(summaryCounts?.pending_convs ?? 0);
      const resolvedConvs = Number(summaryCounts?.resolved_convs ?? 0);
      const totalConvs = openConvs + pendingConvs + resolvedConvs;

      const activeTickets = Number(summaryCounts?.active_tickets ?? 0);
      const urgentTickets = Number(summaryCounts?.urgent_tickets ?? 0);
      const resolvedTickets = Number(summaryCounts?.resolved_tickets ?? 0);
      const totalTickets = activeTickets + resolvedTickets;

      const resolutionRate =
        totalTickets + totalConvs === 0
          ? 0
          : Math.round(((resolvedTickets + resolvedConvs) / (totalTickets + totalConvs)) * 100);

      const mobileMoneyTotal = canViewBilling ? Number(mobileMoneyRow?.total ?? 0) : 0;

      res.json({
        metrics: {
          clientsCount,
          openConversations: openConvs,
          pendingConversations: pendingConvs,
          totalConversations: totalConvs,
          activeTickets,
          urgentTickets,
          resolvedTickets,
          resolutionRate,
          mobileMoneyTotal,
        },
        channelBreakdown,
        recentConversations,
        recentTickets,
        recentActivity,
      });
    })
  );

  // --- Canned Responses ---
  app.get(
    '/api/companies/:companyId/canned-responses',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      await seedDefaultCannedResponses(companyId);
      const templates = await db.query(
        'SELECT id, title, shortcut, body, created_at FROM canned_responses WHERE company_id = $1 ORDER BY created_at ASC',
        [companyId]
      );
      res.json({ templates });
    })
  );

  app.post(
    '/api/companies/:companyId/canned-responses',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      const title = cleanString(req.body?.title, 80);
      const shortcut = cleanString(req.body?.shortcut, 30);
      const body = cleanString(req.body?.body, 2000);
      if (title.length < 2 || body.length < 2) {
        res.status(400).json({ error: 'Titre et texte du modèle requis.' });
        return;
      }
      const id = generateId('tpl');
      const now = nowIso();
      await db.execute(
        'INSERT INTO canned_responses (id, company_id, title, shortcut, body, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
        [id, companyId, title, shortcut, body, now]
      );
      res.status(201).json({ template: { id, title, shortcut, body, created_at: now } });
    })
  );

  app.delete(
    '/api/companies/:companyId/canned-responses/:templateId',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId, templateId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      if (!isValidId(templateId)) {
        res.status(400).json({ error: 'Identifiant modèle invalide.' });
        return;
      }
      await db.execute('DELETE FROM canned_responses WHERE id = $1 AND company_id = $2', [
        templateId,
        companyId,
      ]);
      res.json({ ok: true });
    })
  );

  // --- Clients ---
  app.get(
    '/api/companies/:companyId/clients',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }

      const clients = await db.query(
        `SELECT c.*,
                (SELECT COUNT(*)::int FROM conversations cv WHERE cv.client_id = c.id) AS conversations_count,
                (SELECT COUNT(*)::int FROM tickets t WHERE t.client_id = c.id) AS tickets_count
         FROM clients c
         WHERE c.company_id = $1
         ORDER BY c.updated_at DESC`,
        [companyId]
      );

      res.json({ clients });
    })
  );

  app.post(
    '/api/companies/:companyId/clients',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }

      const fullName = cleanString(req.body?.fullName, 120);
      const email = cleanString(req.body?.email, 180);
      const phone = cleanString(req.body?.phone, 40);
      const organization = cleanString(req.body?.organization, 120);
      const preferredChannel = pickEnum(
        req.body?.preferredChannel,
        ['whatsapp', 'email', 'web', 'phone'] as const,
        'whatsapp'
      );
      const status = pickEnum(req.body?.status, ['active', 'vip', 'inactive'] as const, 'active');
      const notes = cleanString(req.body?.notes, 1000);

      if (fullName.length < 2) {
        res.status(400).json({ error: 'Le nom du client est obligatoire.' });
        return;
      }
      if (email && !isValidEmail(email)) {
        res.status(400).json({ error: "Format d'email client invalide." });
        return;
      }

      const id = generateId('cli');
      const now = nowIso();
      await db.execute(
        `INSERT INTO clients (id, company_id, full_name, email, phone, organization, preferred_channel, status, notes, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          id,
          companyId,
          fullName,
          email,
          phone,
          organization,
          preferredChannel,
          status,
          notes,
          now,
          now,
        ]
      );

      await logActivity(companyId, req.authUser!.fullName, 'client_added', `Client "${fullName}" ajouté`);
      const client = await db.queryOne(
        'SELECT *, 0::int AS conversations_count, 0::int AS tickets_count FROM clients WHERE id = $1',
        [id]
      );
      res.status(201).json({ client });
    })
  );

  app.patch(
    '/api/companies/:companyId/clients/:clientId',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId, clientId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      if (!isValidId(clientId)) {
        res.status(400).json({ error: 'Identifiant client invalide.' });
        return;
      }

      const existing = await db.queryOne<Record<string, string>>(
        'SELECT * FROM clients WHERE id = $1 AND company_id = $2',
        [clientId, companyId]
      );
      if (!existing) {
        res.status(404).json({ error: 'Client introuvable.' });
        return;
      }

      const fullName = cleanString(req.body?.fullName, 120) || existing.full_name;
      const email = req.body?.email !== undefined ? cleanString(req.body.email, 180) : existing.email;
      const phone = req.body?.phone !== undefined ? cleanString(req.body.phone, 40) : existing.phone;
      const organization =
        req.body?.organization !== undefined
          ? cleanString(req.body.organization, 120)
          : existing.organization;
      const preferredChannel = pickEnum(
        req.body?.preferredChannel,
        ['whatsapp', 'email', 'web', 'phone'] as const,
        existing.preferred_channel as 'whatsapp' | 'email' | 'web' | 'phone'
      );
      const status = pickEnum(
        req.body?.status,
        ['active', 'vip', 'inactive'] as const,
        existing.status as 'active' | 'vip' | 'inactive'
      );
      const notes = req.body?.notes !== undefined ? cleanString(req.body.notes, 1000) : existing.notes;

      if (email && !isValidEmail(email)) {
        res.status(400).json({ error: "Format d'email client invalide." });
        return;
      }

      await db.execute(
        `UPDATE clients SET full_name = $1, email = $2, phone = $3, organization = $4, preferred_channel = $5, status = $6, notes = $7, updated_at = $8
         WHERE id = $9 AND company_id = $10`,
        [
          fullName,
          email,
          phone,
          organization,
          preferredChannel,
          status,
          notes,
          nowIso(),
          clientId,
          companyId,
        ]
      );

      const client = await db.queryOne(
        `SELECT c.*,
                (SELECT COUNT(*)::int FROM conversations cv WHERE cv.client_id = c.id) AS conversations_count,
                (SELECT COUNT(*)::int FROM tickets t WHERE t.client_id = c.id) AS tickets_count
         FROM clients c WHERE c.id = $1`,
        [clientId]
      );
      res.json({ client });
    })
  );

  app.delete(
    '/api/companies/:companyId/clients/:clientId',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId, clientId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id, ['owner', 'admin']);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      if (!isValidId(clientId)) {
        res.status(400).json({ error: 'Identifiant client invalide.' });
        return;
      }
      const result = await db.execute(
        'DELETE FROM clients WHERE id = $1 AND company_id = $2',
        [clientId, companyId]
      );
      if (result.rowCount === 0) {
        res.status(404).json({ error: 'Client introuvable.' });
        return;
      }
      res.json({ ok: true });
    })
  );

  // --- Conversations & Messages ---
  app.get(
    '/api/companies/:companyId/conversations',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }

      const conversations = await db.query(
        `SELECT cv.*, cl.full_name AS client_name, cl.email AS client_email, cl.phone AS client_phone, cl.organization AS client_org
         FROM conversations cv
         JOIN clients cl ON cl.id = cv.client_id
         WHERE cv.company_id = $1
         ORDER BY cv.last_message_at DESC`,
        [companyId]
      );

      res.json({ conversations });
    })
  );

  app.post(
    '/api/companies/:companyId/conversations',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId } = req.params;
      const user = req.authUser!;
      const access = await requireCompanyAccess(companyId, user.id);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }

      const clientId = cleanString(req.body?.clientId, 64);
      const subject = cleanString(req.body?.subject, 180);
      const channel = pickEnum(
        req.body?.channel,
        ['whatsapp', 'email', 'web', 'phone'] as const,
        'whatsapp'
      );
      const priority = pickEnum(
        req.body?.priority,
        ['low', 'normal', 'high', 'urgent'] as const,
        'normal'
      );
      const initialMessage = cleanString(req.body?.initialMessage, 4000);
      const senderRole = pickEnum(req.body?.senderRole, ['client', 'agent'] as const, 'agent');

      const assigneeCheck = await resolveCompanyAssignee(
        companyId,
        req.body?.assignedUserId,
        user.id
      );
      if (!assigneeCheck.ok) {
        res.status(assigneeCheck.status).json({ error: assigneeCheck.error });
        return;
      }

      if (!isValidId(clientId)) {
        res.status(400).json({ error: 'Client invalide.' });
        return;
      }
      const client = await db.queryOne<{ id: string; full_name: string }>(
        'SELECT id, full_name FROM clients WHERE id = $1 AND company_id = $2',
        [clientId, companyId]
      );
      if (!client) {
        res.status(404).json({ error: 'Client introuvable dans cette entreprise.' });
        return;
      }
      if (subject.length < 2) {
        res.status(400).json({ error: 'Sujet de conversation requis.' });
        return;
      }

      const convId = generateId('conv');
      const now = nowIso();
      const preview = initialMessage ? initialMessage.slice(0, 140) : 'Nouvelle conversation ouverte';

      await db.withTransaction(async (tx) => {
        await tx.execute(
          `INSERT INTO conversations (id, company_id, client_id, assigned_user_id, channel, subject, status, priority, unread_count, last_message_preview, last_message_at, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, 'open', $7, $8, $9, $10, $11)`,
          [
            convId,
            companyId,
            clientId,
            assigneeCheck.userId,
            channel,
            subject,
            priority,
            senderRole === 'client' ? 1 : 0,
            preview,
            now,
            now,
          ]
        );

        if (initialMessage) {
          await tx.execute(
            `INSERT INTO messages (id, company_id, conversation_id, sender_type, sender_name, sender_user_id, message_type, body, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, 'reply', $7, $8)`,
            [
              generateId('msg'),
              companyId,
              convId,
              senderRole,
              senderRole === 'client' ? client.full_name : user.fullName,
              senderRole === 'agent' ? user.id : null,
              initialMessage,
              now,
            ]
          );
        }
      });

      const conversation = await db.queryOne(
        `SELECT cv.*, cl.full_name AS client_name, cl.email AS client_email, cl.phone AS client_phone, cl.organization AS client_org
         FROM conversations cv
         JOIN clients cl ON cl.id = cv.client_id
         WHERE cv.id = $1`,
        [convId]
      );

      res.status(201).json({ conversation });
    })
  );

  app.patch(
    '/api/companies/:companyId/conversations/:convId',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId, convId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      if (!isValidId(convId)) {
        res.status(400).json({ error: 'Identifiant conversation invalide.' });
        return;
      }

      const existing = await db.queryOne<{
        status: string;
        priority: string;
        unread_count: number;
        assigned_user_id: string | null;
      }>('SELECT * FROM conversations WHERE id = $1 AND company_id = $2', [convId, companyId]);
      if (!existing) {
        res.status(404).json({ error: 'Conversation introuvable.' });
        return;
      }

      const assigneeCheck = await resolveCompanyAssignee(
        companyId,
        req.body?.assignedUserId,
        existing.assigned_user_id
      );
      if (!assigneeCheck.ok) {
        res.status(assigneeCheck.status).json({ error: assigneeCheck.error });
        return;
      }

      const status = pickEnum(
        req.body?.status,
        ['open', 'pending', 'resolved'] as const,
        existing.status as 'open' | 'pending' | 'resolved'
      );
      const priority = pickEnum(
        req.body?.priority,
        ['low', 'normal', 'high', 'urgent'] as const,
        existing.priority as 'low' | 'normal' | 'high' | 'urgent'
      );
      const markRead = req.body?.markRead === true;

      await db.execute(
        'UPDATE conversations SET status = $1, priority = $2, unread_count = $3, assigned_user_id = $4 WHERE id = $5 AND company_id = $6',
        [
          status,
          priority,
          markRead ? 0 : existing.unread_count,
          assigneeCheck.userId,
          convId,
          companyId,
        ]
      );

      const conversation = await db.queryOne(
        `SELECT cv.*, cl.full_name AS client_name, cl.email AS client_email, cl.phone AS client_phone, cl.organization AS client_org
         FROM conversations cv
         JOIN clients cl ON cl.id = cv.client_id
         WHERE cv.id = $1`,
        [convId]
      );

      res.json({ conversation });
    })
  );

  app.get(
    '/api/companies/:companyId/conversations/:convId/messages',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId, convId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      if (!isValidId(convId)) {
        res.status(400).json({ error: 'Identifiant conversation invalide.' });
        return;
      }

      const conv = await db.queryOne<{ id: string }>(
        'SELECT id FROM conversations WHERE id = $1 AND company_id = $2',
        [convId, companyId]
      );
      if (!conv) {
        res.status(404).json({ error: 'Conversation introuvable.' });
        return;
      }

      await db.execute(
        'UPDATE conversations SET unread_count = 0 WHERE id = $1 AND company_id = $2',
        [convId, companyId]
      );

      const messages = await db.query(
        'SELECT * FROM messages WHERE conversation_id = $1 AND company_id = $2 ORDER BY created_at ASC',
        [convId, companyId]
      );

      res.json({ messages });
    })
  );

  app.post(
    '/api/companies/:companyId/conversations/:convId/messages',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId, convId } = req.params;
      const user = req.authUser!;
      const access = await requireCompanyAccess(companyId, user.id);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      if (!isValidId(convId)) {
        res.status(400).json({ error: 'Identifiant conversation invalide.' });
        return;
      }

      const conv = await db.queryOne<{ id: string; status: string; client_name: string }>(
        `SELECT cv.id, cv.status, cl.full_name AS client_name
         FROM conversations cv
         JOIN clients cl ON cl.id = cv.client_id
         WHERE cv.id = $1 AND cv.company_id = $2`,
        [convId, companyId]
      );

      if (!conv) {
        res.status(404).json({ error: 'Conversation introuvable.' });
        return;
      }

      const body = cleanString(req.body?.body, 4000);
      const mode = pickEnum(
        req.body?.mode,
        ['reply', 'internal_note', 'simulate_client'] as const,
        'reply'
      );

      if (!body) {
        res.status(400).json({ error: 'Le message ne peut pas être vide.' });
        return;
      }

      const msgId = generateId('msg');
      const now = nowIso();
      const senderType = mode === 'simulate_client' ? 'client' : 'agent';
      const senderName = mode === 'simulate_client' ? conv.client_name : user.fullName;
      const messageType = mode === 'internal_note' ? 'internal_note' : 'reply';
      const nextStatus =
        mode === 'simulate_client' && conv.status === 'resolved' ? 'open' : conv.status;

      await db.withTransaction(async (tx) => {
        await tx.execute(
          `INSERT INTO messages (id, company_id, conversation_id, sender_type, sender_name, sender_user_id, message_type, body, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            msgId,
            companyId,
            convId,
            senderType,
            senderName,
            senderType === 'agent' ? user.id : null,
            messageType,
            body,
            now,
          ]
        );

        await tx.execute(
          `UPDATE conversations
           SET last_message_preview = $1,
               last_message_at = $2,
               status = $3,
               unread_count = CASE WHEN $4::text = 'client' THEN unread_count + 1 ELSE 0 END
           WHERE id = $5 AND company_id = $6`,
          [
            mode === 'internal_note' ? `[Note] ${body.slice(0, 120)}` : body.slice(0, 140),
            now,
            nextStatus,
            senderType,
            convId,
            companyId,
          ]
        );
      });

      const message = await db.queryOne('SELECT * FROM messages WHERE id = $1', [msgId]);
      res.status(201).json({ message });
    })
  );

  // --- Tickets ---
  app.get(
    '/api/companies/:companyId/tickets',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }

      const tickets = await db.query(
        `SELECT t.*, cl.full_name AS client_name, cl.organization AS client_org, cl.email AS client_email
         FROM tickets t
         JOIN clients cl ON cl.id = t.client_id
         WHERE t.company_id = $1
         ORDER BY t.updated_at DESC`,
        [companyId]
      );

      res.json({ tickets });
    })
  );

  app.post(
    '/api/companies/:companyId/tickets',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId } = req.params;
      const user = req.authUser!;
      const access = await requireCompanyAccess(companyId, user.id);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }

      const clientId = cleanString(req.body?.clientId, 64);
      const conversationId = req.body?.conversationId
        ? cleanString(req.body.conversationId, 64)
        : null;
      const title = cleanString(req.body?.title, 180);
      const description = cleanString(req.body?.description, 4000);
      const category = pickEnum(
        req.body?.category,
        ['support', 'billing', 'account', 'sales'] as const,
        'support'
      );
      const priority = pickEnum(
        req.body?.priority,
        ['low', 'normal', 'high', 'urgent'] as const,
        'normal'
      );
      const dueDate = resolveTicketDueDate(req.body?.dueDate);

      const assigneeCheck = await resolveCompanyAssignee(
        companyId,
        req.body?.assignedUserId,
        user.id
      );
      if (!assigneeCheck.ok) {
        res.status(assigneeCheck.status).json({ error: assigneeCheck.error });
        return;
      }

      if (!isValidId(clientId)) {
        res.status(400).json({ error: 'Client invalide.' });
        return;
      }
      const client = await db.queryOne<{ id: string }>(
        'SELECT id FROM clients WHERE id = $1 AND company_id = $2',
        [clientId, companyId]
      );
      if (!client) {
        res.status(404).json({ error: 'Client introuvable dans cette entreprise.' });
        return;
      }

      if (conversationId) {
        if (!isValidId(conversationId)) {
          res.status(400).json({ error: 'Conversation liée invalide.' });
          return;
        }
        const conv = await db.queryOne<{ id: string }>(
          'SELECT id FROM conversations WHERE id = $1 AND company_id = $2',
          [conversationId, companyId]
        );
        if (!conv) {
          res.status(404).json({ error: 'Conversation liée introuvable.' });
          return;
        }
      }

      if (title.length < 3) {
        res
          .status(400)
          .json({ error: 'Le titre du ticket doit contenir au moins 3 caractères.' });
        return;
      }

      const ticketId = generateId('tkt');
      const now = nowIso();

      await db.withTransaction(async (tx) => {
        const reference = await nextTicketReference(companyId, 'RD', tx);

        await tx.execute(
          `INSERT INTO tickets (id, company_id, reference, client_id, conversation_id, assigned_user_id, title, description, category, priority, status, resolution_note, due_date, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'new', '', $11, $12, $13)`,
          [
            ticketId,
            companyId,
            reference,
            clientId,
            conversationId,
            assigneeCheck.userId,
            title,
            description,
            category,
            priority,
            dueDate,
            now,
            now,
          ]
        );

        await logActivity(
          companyId,
          user.fullName,
          'ticket_created',
          `Ticket ${reference} créé : ${title}`,
          tx
        );
      });

      const ticket = await db.queryOne(
        `SELECT t.*, cl.full_name AS client_name, cl.organization AS client_org, cl.email AS client_email
         FROM tickets t
         JOIN clients cl ON cl.id = t.client_id
         WHERE t.id = $1`,
        [ticketId]
      );

      res.status(201).json({ ticket });
    })
  );

  app.patch(
    '/api/companies/:companyId/tickets/:ticketId',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId, ticketId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      if (!isValidId(ticketId)) {
        res.status(400).json({ error: 'Identifiant ticket invalide.' });
        return;
      }

      const existing = await db.queryOne<Record<string, string>>(
        'SELECT * FROM tickets WHERE id = $1 AND company_id = $2',
        [ticketId, companyId]
      );
      if (!existing) {
        res.status(404).json({ error: 'Ticket introuvable.' });
        return;
      }

      const assigneeCheck = await resolveCompanyAssignee(
        companyId,
        req.body?.assignedUserId,
        existing.assigned_user_id || null
      );
      if (!assigneeCheck.ok) {
        res.status(assigneeCheck.status).json({ error: assigneeCheck.error });
        return;
      }

      const title = cleanString(req.body?.title, 180) || existing.title;
      const description =
        req.body?.description !== undefined
          ? cleanString(req.body.description, 4000)
          : existing.description;
      const category = pickEnum(
        req.body?.category,
        ['support', 'billing', 'account', 'sales'] as const,
        existing.category as 'support' | 'billing' | 'account' | 'sales'
      );
      const priority = pickEnum(
        req.body?.priority,
        ['low', 'normal', 'high', 'urgent'] as const,
        existing.priority as 'low' | 'normal' | 'high' | 'urgent'
      );
      const status = pickEnum(
        req.body?.status,
        ['new', 'in_progress', 'waiting_client', 'resolved', 'closed'] as const,
        existing.status as 'new' | 'in_progress' | 'waiting_client' | 'resolved' | 'closed'
      );
      const resolutionNote =
        req.body?.resolutionNote !== undefined
          ? cleanString(req.body.resolutionNote, 2000)
          : existing.resolution_note;
      const dueDate =
        req.body?.dueDate !== undefined
          ? req.body.dueDate === null
            ? null
            : cleanString(req.body.dueDate, 20) || null
          : existing.due_date;

      await db.execute(
        `UPDATE tickets
         SET title = $1, description = $2, category = $3, priority = $4, status = $5, resolution_note = $6, due_date = $7, assigned_user_id = $8, updated_at = $9
         WHERE id = $10 AND company_id = $11`,
        [
          title,
          description,
          category,
          priority,
          status,
          resolutionNote,
          dueDate,
          assigneeCheck.userId,
          nowIso(),
          ticketId,
          companyId,
        ]
      );

      if (status !== existing.status && (status === 'resolved' || status === 'closed')) {
        await logActivity(
          companyId,
          req.authUser!.fullName,
          'ticket_resolved',
          `Ticket ${existing.reference} marqué ${status === 'resolved' ? 'résolu' : 'fermé'}`
        );
      }

      const ticket = await db.queryOne(
        `SELECT t.*, cl.full_name AS client_name, cl.organization AS client_org, cl.email AS client_email
         FROM tickets t
         JOIN clients cl ON cl.id = t.client_id
         WHERE t.id = $1`,
        [ticketId]
      );

      res.json({ ticket });
    })
  );

  app.delete(
    '/api/companies/:companyId/tickets/:ticketId',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId, ticketId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id, ['owner', 'admin']);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      if (!isValidId(ticketId)) {
        res.status(400).json({ error: 'Identifiant ticket invalide.' });
        return;
      }
      const result = await db.execute(
        'DELETE FROM tickets WHERE id = $1 AND company_id = $2',
        [ticketId, companyId]
      );
      if (result.rowCount === 0) {
        res.status(404).json({ error: 'Ticket introuvable.' });
        return;
      }
      res.json({ ok: true });
    })
  );

  // --- SasPay Billing, Hosted Checkout Sessions, Subscriptions & Public Webhook ---
  app.get(
    '/api/companies/:companyId/payments/saspay/status',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id, ['owner', 'admin']);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }

      const transactions = await db.query(
        `SELECT tx.id, tx.reference, tx.provider_tx_id, tx.checkout_session_id, tx.saspay_tx_id,
                tx.checkout_url, tx.tx_type, tx.client_id, tx.conversation_id,
                tx.plan_id, tx.description, tx.amount, tx.currency, tx.country, tx.payment_method,
                tx.operator_label, tx.ussd_code, tx.customer_phone, tx.customer_email,
                tx.status, tx.mode, tx.failure_reason, tx.paid_at,
                tx.subscription_start_at, tx.subscription_end_at,
                tx.created_at, tx.updated_at,
                cl.full_name AS client_name
         FROM saspay_transactions tx
         LEFT JOIN clients cl ON cl.id = tx.client_id
         WHERE tx.company_id = $1
         ORDER BY tx.created_at DESC
         LIMIT 30`,
        [companyId]
      );

      const subscriptions = await db.query(
        `SELECT id, plan_id, status, saspay_session_id, saspay_tx_id, reference,
                amount, currency, paid_at, starts_at, ends_at, created_at
         FROM subscriptions
         WHERE company_id = $1
         ORDER BY ends_at DESC
         LIMIT 20`,
        [companyId]
      );

      res.json({
        config: getSasPayConfigStatus(),
        plans: SASPAY_PLANS,
        operators: MOBILE_MONEY_OPERATORS,
        transactions,
        subscriptions,
        webhookPath: '/webhooks/saspay',
      });
    })
  );

  app.get(
    '/api/companies/:companyId/subscriptions',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id, ['owner', 'admin']);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }

      const company = await db.queryOne(
        'SELECT id, plan, plan_status, next_billing_at FROM companies WHERE id = $1',
        [companyId]
      );
      if (!company) {
        res.status(404).json({ error: 'Entreprise introuvable.' });
        return;
      }

      const history = await db.query(
        `SELECT id, plan_id, status, saspay_session_id, saspay_tx_id, reference,
                amount, currency, paid_at, starts_at, ends_at, created_at
         FROM subscriptions
         WHERE company_id = $1
         ORDER BY ends_at DESC
         LIMIT 30`,
        [companyId]
      );

      res.json({ company, subscriptions: history });
    })
  );

  app.post(
    '/api/companies/:companyId/payments/saspay/checkout',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response, next: NextFunction) => {
      const { companyId } = req.params;
      const access = await requireCompanyAccess(companyId, req.authUser!.id, ['owner', 'admin']);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }
      next();
    }),
    checkoutLimiter,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId } = req.params;
      const user = req.authUser!;

      const company = await db.queryOne<{ id: string; name: string; currency: string }>(
        'SELECT id, name, currency FROM companies WHERE id = $1',
        [companyId]
      );
      if (!company) {
        res.status(404).json({ error: 'Entreprise introuvable.' });
        return;
      }

      const txType = pickEnum(
        req.body?.txType,
        ['subscription', 'client_payment'] as const,
        'subscription'
      );
      const paymentMethod = pickEnum(
        req.body?.paymentMethod,
        ['mtn_momo', 'orange_money', 'wave', 'card'] as const,
        'card'
      );
      const currency = pickEnum(
        req.body?.currency,
        ['XOF', 'XAF', 'EUR'] as const,
        company.currency === 'EUR' || company.currency === 'XAF' ? company.currency : 'XOF'
      );
      const rawCountry = cleanString(req.body?.country, 2).toUpperCase();
      const country = /^[A-Z]{2}$/.test(rawCountry) ? rawCountry : 'TG';
      const customerPhone = cleanString(req.body?.customerPhone, 30);
      const customerEmail = cleanString(req.body?.customerEmail, 180) || user.email;

      if (!isValidEmail(customerEmail)) {
        res.status(400).json({ error: 'Adresse email de facturation invalide.' });
        return;
      }

      let planId: 'pro' | 'enterprise' = 'pro';
      if (txType === 'subscription') {
        if (req.body?.planId !== 'pro' && req.body?.planId !== 'enterprise') {
          res.status(400).json({
            error: "Offre d'abonnement invalide. Choisissez 'pro' ou 'enterprise'.",
          });
          return;
        }
        planId = req.body.planId;
      }
      let clientId: string | null = null;
      let conversationId: string | null = null;

      if (txType === 'client_payment') {
        const rawClientId = req.body?.clientId;
        if (rawClientId !== undefined && rawClientId !== null && rawClientId !== '') {
          if (typeof rawClientId !== 'string' || !isValidId(rawClientId)) {
            res.status(400).json({ error: 'Identifiant client invalide.' });
            return;
          }
          const cl = await db.queryOne<{ id: string }>(
            'SELECT id FROM clients WHERE id = $1 AND company_id = $2',
            [rawClientId, companyId]
          );
          if (!cl) {
            res.status(404).json({ error: 'Client introuvable pour cette entreprise.' });
            return;
          }
          clientId = cl.id;
        }

        const rawConversationId = req.body?.conversationId;
        if (
          rawConversationId !== undefined &&
          rawConversationId !== null &&
          rawConversationId !== ''
        ) {
          if (typeof rawConversationId !== 'string' || !isValidId(rawConversationId)) {
            res.status(400).json({ error: 'Identifiant de conversation invalide.' });
            return;
          }
          const cv = await db.queryOne<{ id: string; client_id: string }>(
            'SELECT id, client_id FROM conversations WHERE id = $1 AND company_id = $2',
            [rawConversationId, companyId]
          );
          if (!cv) {
            res.status(404).json({ error: 'Conversation introuvable pour cette entreprise.' });
            return;
          }
          if (clientId && cv.client_id !== clientId) {
            res.status(400).json({
              error: 'La conversation sélectionnée ne correspond pas au client indiqué.',
            });
            return;
          }
          conversationId = cv.id;
        }
      }

      let appBaseUrl = '';
      if (isProductionEnv()) {
        const validated = validateProductionAppUrl();
        if (!validated.ok) {
          res.status(503).json({
            code: 'APP_URL_REQUIRED',
            error: validated.error,
          });
          return;
        }
        appBaseUrl = validated.appUrl;
      } else {
        appBaseUrl = (
          process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL'
            ? process.env.APP_URL
            : `${req.protocol}://${req.get('host') || `localhost:${PORT}`}`
        ).replace(/\/+$/, '');
      }

      const returnUrl = `${appBaseUrl}/saspay/return?company_id=${encodeURIComponent(companyId)}`;

      try {
        const result = await initiateReplyDeskSasPayCheckout({
          companyId,
          companyName: company.name,
          userId: user.id,
          userFullName: user.fullName,
          userEmail: user.email,
          txType,
          planId: txType === 'subscription' ? planId : '',
          currency,
          country,
          paymentMethod,
          customerPhone,
          customerEmail,
          description: cleanString(req.body?.description, 160),
          customAmount: Number(req.body?.amount),
          clientId,
          conversationId,
          returnUrl,
        });

        res.status(201).json({
          transaction: result.transaction,
          sessionId: result.sessionId,
          checkoutUrl: result.checkoutUrl,
          mode: result.mode,
          deduplicated: result.deduplicated,
        });
      } catch (err) {
        const typed = err as Error & { statusCode?: number; code?: string };
        const statusCode = typed.statusCode || 502;
        res.status(statusCode).json({
          code: typed.code,
          error:
            statusCode < 500
              ? typed.message
              : 'Échec de la création de la session de paiement SasPay.',
        });
      }
    })
  );

  app.get(
    '/api/companies/:companyId/payments/saspay/sessions/:sessionId/status',
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res: Response) => {
      const { companyId, sessionId } = req.params;
      const user = req.authUser!;
      const access = await requireCompanyAccess(companyId, user.id, ['owner', 'admin']);
      if (!access.ok) {
        res.status(access.status).json({ error: access.error });
        return;
      }

      const cleanSessionId = cleanString(sessionId, 128);
      if (!cleanSessionId || !/^[a-zA-Z0-9_-]+$/.test(cleanSessionId)) {
        res.status(400).json({ error: 'Identifiant de session SasPay invalide.' });
        return;
      }

      try {
        const verification = await verifySasPayCheckoutSessionStatus({
          companyId,
          sessionId: cleanSessionId,
        });

        const updatedCompany = await db.queryOne(
          `SELECT c.id, c.owner_id, c.name, c.slug, c.sector, c.currency, c.support_email,
                  c.support_phone, c.ticket_prefix, c.plan, c.plan_status, c.next_billing_at,
                  c.created_at, cm.role
           FROM companies c
           JOIN company_members cm ON cm.company_id = c.id
           WHERE c.id = $1 AND cm.user_id = $2`,
          [companyId, user.id]
        );

        res.json({
          ...verification,
          company: updatedCompany,
        });
      } catch (err) {
        const typed = err as Error & { statusCode?: number; code?: string };
        const statusCode =
          typeof typed.statusCode === 'number' && typed.statusCode >= 400 && typed.statusCode < 600
            ? typed.statusCode
            : 502;
        res.status(statusCode).json({
          error:
            statusCode < 500 && !typed.code
              ? typed.message
              : 'Impossible de vérifier le statut de la session SasPay.',
        });
      }
    })
  );

  app.post(
    '/api/companies/:companyId/payments/saspay/sandbox-complete',
    requireAuth,
    (req: AuthedRequest, res: Response) => {
      if (isProductionEnv()) {
        res.status(403).json({
          code: 'SANDBOX_DISABLED_IN_PRODUCTION',
          error: 'Endpoint sandbox désactivé en production.',
        });
        return;
      }

      const status = getSasPayConfigStatus();
      if (status.secretKeyConfigured) {
        res.status(400).json({
          error:
            'Utilisez le checkout hébergé SasPay Sandbox et le webhook /webhooks/saspay lorsque SASPAY_SECRET_KEY est configuré.',
        });
        return;
      }
      res.status(503).json({
        code: 'SASPAY_NOT_CONFIGURED',
        error:
          'SASPAY_SECRET_KEY non configuré. Les simulations artificielles de paiement sont désactivées.',
      });
    }
  );

  const handleSasPayWebhook = asyncHandler(async (req: RawBodyRequest, res: Response) => {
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

  // Primary public SasPay webhook endpoint
  app.post('/webhooks/saspay', handleSasPayWebhook);
  // Backwards-compatible alias
  app.post('/api/payments/saspay/webhook', handleSasPayWebhook);

  if (options.injectTestErrorRoute) {
    app.get('/api/_test/unhandled-error', () => {
      throw new Error('SECRET_DB_INTERNAL_DETAIL_DO_NOT_LEAK');
    });
  }

  // Reject unmatched API / webhook paths cleanly with JSON 404 before SPA fallback
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ code: 'NOT_FOUND', error: 'Route API introuvable.' });
  });
  app.use('/webhooks', (_req: Request, res: Response) => {
    res.status(404).json({ code: 'NOT_FOUND', error: 'Endpoint webhook introuvable.' });
  });

  // Centralized secure error handler (handles invalid JSON & unexpected exceptions without leaking stack/details)
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;

    const typedErr = err as Error & { status?: number; statusCode?: number; type?: string; code?: string };

    if (
      err instanceof SyntaxError &&
      (typedErr.status === 400 || typedErr.type === 'entity.parse.failed')
    ) {
      res.status(400).json({
        code: 'INVALID_JSON',
        error: 'Corps de requête JSON invalide.',
      });
      return;
    }

    if (isPgUniqueViolation(err)) {
      res.status(409).json({
        code: 'CONFLICT',
        error: 'Conflit de données : cet enregistrement existe déjà.',
      });
      return;
    }

    const explicitStatus = typedErr.statusCode ?? typedErr.status;
    if (typeof explicitStatus === 'number' && explicitStatus >= 400 && explicitStatus < 500) {
      res.status(explicitStatus).json({
        code: typedErr.code || 'BAD_REQUEST',
        error: typedErr.message || 'Requête invalide.',
      });
      return;
    }

    // Sanitized server log without request body, headers, tokens, or full stack exposure to client
    console.error(
      `[REPLYDESK_ERROR] ${req.method} ${req.path} -> ${typedErr?.name || 'Error'}: ${typedErr?.message || 'Unexpected error'}`
    );

    res.status(500).json({
      code: 'INTERNAL_ERROR',
      error: 'Une erreur interne est survenue. Veuillez réessayer ultérieurement.',
    });
  });

  return app;
}

async function startServer() {
  const startupAppUrl = evaluateStartupAppUrl();
  if (startupAppUrl.status === 'fatal_invalid') {
    console.error(`[REPLYDESK_STARTUP_ERROR] ${startupAppUrl.error}`);
    process.exit(1);
  }
  if (startupAppUrl.status === 'warn_missing') {
    console.warn(`[REPLYDESK_STARTUP_WARNING] ${startupAppUrl.error}`);
  }

  const app = createReplyDeskApp();
  const server = http.createServer(app);

  if (isProductionEnv()) {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build not found. Run npm run build.');
      }
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const isHmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server },
        hmr: isHmrDisabled ? false : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`LEGIW server listening on http://0.0.0.0:${PORT}`);
    if (process.env.LEGIW_AUTO_SEED_DEMO === 'true' && !isProductionEnv() && isPostgresConfigured()) {
      seedTwoDemoWorkspaces().catch((err) => {
        console.warn('[REPLYDESK_DEMO_SEED_INFO]', err instanceof Error ? err.message : err);
      });
    }
  });

  const shutdown = async () => {
    server.close(async () => {
      await closePool().catch(() => {});
      process.exit(0);
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (process.env.REPLYDESK_DISABLE_AUTOSTART !== '1') {
  startServer();
}
