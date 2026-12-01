import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

process.env.REPLYDESK_DISABLE_AUTOSTART = '1';
process.env.SASPAY_ENVIRONMENT = 'sandbox';
process.env.SASPAY_API_BASE_URL = 'https://sandbox-api.saspay.me/api/v1';
process.env.SASPAY_SECRET_KEY = '';
process.env.SASPAY_WEBHOOK_SECRET = 'whsec_test_security_suite';

const {
  checkPostgresConnection,
  closePool,
  db,
  isPostgresConfigured,
} = await import('../server/db.ts');
const { runPostgresMigrations } = await import('../server/migrate.ts');
const { evaluateStartupAppUrl, resetRateLimiters, validateProductionAppUrl } = await import(
  '../server/security.ts'
);
const { createReplyDeskApp, resolveTicketDueDate } = await import('../server.ts');

async function jsonRequest(
  baseUrl: string,
  method: string,
  route: string,
  options: {
    token?: string;
    cookie?: string;
    origin?: string;
    omitRequestedWith?: boolean;
    body?: unknown;
    rawBody?: string;
  } = {}
): Promise<{ status: number; headers: Headers; json: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (!options.omitRequestedWith) {
    headers['X-Requested-With'] = 'XMLHttpRequest';
  }
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  if (options.cookie) {
    headers.Cookie = options.cookie;
  }
  if (options.origin) {
    headers.Origin = options.origin;
  }
  let payload: string | undefined;
  if (options.rawBody !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = options.rawBody;
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(options.body);
  }

  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: payload,
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = { _raw: text };
  }
  return { status: res.status, headers: res.headers, json };
}

describe('REPLYDESK - Sécurité Backend & API (PostgreSQL)', () => {
  let server: http.Server;
  let baseUrl = '';
  let pgAvailable = false;

  const createdUserIds: string[] = [];
  const runSuffix = crypto.randomBytes(4).toString('hex');

  let ownerToken = '';
  let ownerId = '';
  let companyAId = '';

  let adminToken = '';
  let adminMemberId = '';

  let agentToken = '';
  let agentId = '';
  let agentMemberId = '';

  let outsiderToken = '';
  let outsiderId = '';

  let clientAId = '';

  before(async () => {
    const app = createReplyDeskApp({
      injectTestErrorRoute: true,
      rateLimits: {
        loginIpMax: 30,
        loginAccountMax: 5,
        registerMax: 10,
        checkoutMax: 3,
        demoMax: 10,
      },
    });
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;

    if (isPostgresConfigured()) {
      const check = await checkPostgresConnection();
      pgAvailable = check.ok;
    }
    if (!pgAvailable) {
      return;
    }

    await runPostgresMigrations();

    // 1. Register Owner + Company A
    const ownerRes = await jsonRequest(baseUrl, 'POST', '/api/auth/register', {
      body: {
        email: `owner.${runSuffix}@replydesk.test`,
        password: 'StrongPassword1!',
        fullName: 'Owner Sec',
        companyName: 'Alpha Support SA',
      },
    });
    assert.equal(ownerRes.status, 201);
    ownerToken = String(ownerRes.json.token);
    ownerId = String((ownerRes.json.user as { id: string }).id);
    createdUserIds.push(ownerId);
    companyAId = String((ownerRes.json.companies as Array<{ id: string }>)[0].id);

    // 2. Register Admin user, then attach to Company A as admin via Owner
    const adminReg = await jsonRequest(baseUrl, 'POST', '/api/auth/register', {
      body: {
        email: `admin.${runSuffix}@replydesk.test`,
        password: 'StrongPassword2!',
        fullName: 'Admin Sec',
      },
    });
    assert.equal(adminReg.status, 201);
    adminToken = String(adminReg.json.token);
    createdUserIds.push(String((adminReg.json.user as { id: string }).id));

    const attachAdmin = await jsonRequest(baseUrl, 'POST', `/api/companies/${companyAId}/members`, {
      token: ownerToken,
      body: { fullName: 'Admin Sec', email: `admin.${runSuffix}@replydesk.test`, role: 'admin' },
    });
    assert.equal(attachAdmin.status, 201);
    adminMemberId = String(attachAdmin.json.id);

    // 3. Register Agent user, then attach to Company A as agent via Admin
    const agentReg = await jsonRequest(baseUrl, 'POST', '/api/auth/register', {
      body: {
        email: `agent.${runSuffix}@replydesk.test`,
        password: 'StrongPassword3!',
        fullName: 'Agent Sec',
      },
    });
    assert.equal(agentReg.status, 201);
    agentToken = String(agentReg.json.token);
    agentId = String((agentReg.json.user as { id: string }).id);
    createdUserIds.push(agentId);

    const attachAgent = await jsonRequest(baseUrl, 'POST', `/api/companies/${companyAId}/members`, {
      token: adminToken,
      body: { fullName: 'Agent Sec', email: `agent.${runSuffix}@replydesk.test`, role: 'agent' },
    });
    assert.equal(attachAgent.status, 201);
    agentMemberId = String(attachAgent.json.id);

    // 4. Register Outsider + Company B
    const outsiderReg = await jsonRequest(baseUrl, 'POST', '/api/auth/register', {
      body: {
        email: `outsider.${runSuffix}@replydesk.test`,
        password: 'StrongPassword4!',
        fullName: 'Outsider B',
        companyName: 'Beta Corp',
      },
    });
    assert.equal(outsiderReg.status, 201);
    outsiderToken = String(outsiderReg.json.token);
    outsiderId = String((outsiderReg.json.user as { id: string }).id);
    createdUserIds.push(outsiderId);

    // Create a client in Company A
    const cliRes = await jsonRequest(baseUrl, 'POST', `/api/companies/${companyAId}/clients`, {
      token: ownerToken,
      body: { fullName: 'Client Alpha', email: 'client@alpha.test', status: 'active' },
    });
    assert.equal(cliRes.status, 201);
    clientAId = String((cliRes.json.client as { id: string }).id);

    await resetRateLimiters();
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (pgAvailable && createdUserIds.length > 0) {
      for (const uid of createdUserIds) {
        await db.execute('DELETE FROM users WHERE id = $1', [uid]).catch(() => {});
      }
    }
    await closePool();
  });

  it('1 & 2. Applique le RBAC (owner, admin, agent), isolation multi-entreprises et CRUD clients [PostgreSQL]', async (t) => {
    if (!pgAvailable) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }

    const agentPatchCompany = await jsonRequest(baseUrl, 'PATCH', `/api/companies/${companyAId}`, {
      token: agentToken,
      body: { name: 'Hacked Name' },
    });
    assert.equal(agentPatchCompany.status, 403);

    const agentAddMember = await jsonRequest(
      baseUrl,
      'POST',
      `/api/companies/${companyAId}/members`,
      {
        token: agentToken,
        body: { fullName: 'Rogue', email: 'rogue@test.com', role: 'agent' },
      }
    );
    assert.equal(agentAddMember.status, 403);

    const agentGetMembers = await jsonRequest(
      baseUrl,
      'GET',
      `/api/companies/${companyAId}/members`,
      { token: agentToken }
    );
    assert.equal(agentGetMembers.status, 200);
    assert.deepEqual(agentGetMembers.json.invites, []);

    assert.equal(
      (
        await jsonRequest(
          baseUrl,
          'GET',
          `/api/companies/${companyAId}/payments/saspay/status`,
          { token: agentToken }
        )
      ).status,
      403
    );
    assert.equal(
      (
        await jsonRequest(baseUrl, 'GET', `/api/companies/${companyAId}/subscriptions`, {
          token: agentToken,
        })
      ).status,
      403
    );
    assert.equal(
      (
        await jsonRequest(
          baseUrl,
          'POST',
          `/api/companies/${companyAId}/payments/saspay/checkout`,
          {
            token: agentToken,
            body: {
              txType: 'subscription',
              planId: 'pro',
              currency: 'XOF',
              paymentMethod: 'card',
              customerEmail: `agent.${runSuffix}@replydesk.test`,
            },
          }
        )
      ).status,
      403
    );

    const adminInviteAdmin = await jsonRequest(
      baseUrl,
      'POST',
      `/api/companies/${companyAId}/members`,
      {
        token: adminToken,
        body: { fullName: 'SubAdmin', email: 'subadmin@replydesk.test', role: 'admin' },
      }
    );
    assert.equal(adminInviteAdmin.status, 403);

    const adminPromote = await jsonRequest(
      baseUrl,
      'PATCH',
      `/api/companies/${companyAId}/members/${agentMemberId}`,
      { token: adminToken, body: { role: 'admin' } }
    );
    assert.equal(adminPromote.status, 403);

    const adminPatchCompany = await jsonRequest(baseUrl, 'PATCH', `/api/companies/${companyAId}`, {
      token: adminToken,
      body: { sector: 'Télécoms & Support' },
    });
    assert.equal(adminPatchCompany.status, 200);

    const adminBillingStatus = await jsonRequest(
      baseUrl,
      'GET',
      `/api/companies/${companyAId}/payments/saspay/status`,
      { token: adminToken }
    );
    assert.equal(adminBillingStatus.status, 200);

    const ownerPromote = await jsonRequest(
      baseUrl,
      'PATCH',
      `/api/companies/${companyAId}/members/${agentMemberId}`,
      { token: ownerToken, body: { role: 'admin' } }
    );
    assert.equal(ownerPromote.status, 200);
    assert.equal((ownerPromote.json.member as { role: string }).role, 'admin');

    const ownerDemote = await jsonRequest(
      baseUrl,
      'PATCH',
      `/api/companies/${companyAId}/members/${agentMemberId}`,
      { token: ownerToken, body: { role: 'agent' } }
    );
    assert.equal(ownerDemote.status, 200);

    assert.equal(
      (
        await jsonRequest(baseUrl, 'GET', `/api/companies/${companyAId}/clients`, {
          token: outsiderToken,
        })
      ).status,
      403
    );

    // CRUD client complet sur Company A
    const createdCli = await jsonRequest(baseUrl, 'POST', `/api/companies/${companyAId}/clients`, {
      token: agentToken,
      body: { fullName: 'Client Temp PG', email: 'temp.pg@alpha.test', status: 'active' },
    });
    assert.equal(createdCli.status, 201);
    const tempCliId = String((createdCli.json.client as { id: string }).id);

    const patchedCli = await jsonRequest(
      baseUrl,
      'PATCH',
      `/api/companies/${companyAId}/clients/${tempCliId}`,
      { token: agentToken, body: { status: 'vip' } }
    );
    assert.equal(patchedCli.status, 200);
    assert.equal((patchedCli.json.client as { status: string }).status, 'vip');

    const deletedCliByAgent = await jsonRequest(
      baseUrl,
      'DELETE',
      `/api/companies/${companyAId}/clients/${tempCliId}`,
      { token: agentToken }
    );
    assert.equal(deletedCliByAgent.status, 403);

    const deletedCliByAdmin = await jsonRequest(
      baseUrl,
      'DELETE',
      `/api/companies/${companyAId}/clients/${tempCliId}`,
      { token: adminToken }
    );
    assert.equal(deletedCliByAdmin.status, 200);

    const adminRemoveSelf = await jsonRequest(
      baseUrl,
      'DELETE',
      `/api/companies/${companyAId}/members/${adminMemberId}`,
      { token: adminToken }
    );
    assert.equal(adminRemoveSelf.status, 403);
  });

  it('3a. Désactive POST /api/auth/demo en production et rejette les mutations cookie sans CSRF (sans DB)', async () => {
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const demoRes = await jsonRequest(baseUrl, 'POST', '/api/auth/demo');
      assert.equal(demoRes.status, 403);
      assert.equal(demoRes.json.code, 'DEMO_DISABLED_IN_PRODUCTION');
    } finally {
      process.env.NODE_ENV = prevEnv;
      await resetRateLimiters();
    }

    // CSRF verification sur cookie de session avant toute requête DB
    const csrfBlocked = await jsonRequest(baseUrl, 'POST', '/api/companies', {
      cookie: 'replydesk_session=some_cookie_value',
      omitRequestedWith: true,
      origin: 'https://evil.example.com',
      body: { name: 'Evil Co' },
    });
    assert.equal(csrfBlocked.status, 403);
  });

  it('3b. Désactive seed, sandbox-complete et populateSample en production [PostgreSQL]', async (t) => {
    if (!pgAvailable) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }

    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const seedRes = await jsonRequest(baseUrl, 'POST', `/api/companies/${companyAId}/seed`, {
        token: ownerToken,
      });
      assert.equal(seedRes.status, 403);
      assert.equal(seedRes.json.code, 'SEED_DISABLED_IN_PRODUCTION');

      const sandboxCompleteRes = await jsonRequest(
        baseUrl,
        'POST',
        `/api/companies/${companyAId}/payments/saspay/sandbox-complete`,
        { token: ownerToken }
      );
      assert.equal(sandboxCompleteRes.status, 403);
      assert.equal(sandboxCompleteRes.json.code, 'SANDBOX_DISABLED_IN_PRODUCTION');

      const newCompRes = await jsonRequest(baseUrl, 'POST', '/api/companies', {
        token: ownerToken,
        body: { name: 'Prod Clean Co', populateSample: true },
      });
      assert.equal(newCompRes.status, 201);
      const newCompId = String((newCompRes.json.company as { id: string }).id);
      const row = await db.queryOne<{ c: number }>(
        'SELECT COUNT(*)::int AS c FROM clients WHERE company_id = $1',
        [newCompId]
      );
      assert.equal(row?.c, 0);
    } finally {
      process.env.NODE_ENV = prevEnv;
      await resetRateLimiters();
    }
  });

  it('4. Vérifie les conversations, messages, tickets et appartenance des assignés [PostgreSQL]', async (t) => {
    if (!pgAvailable) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }

    const badConvCreate = await jsonRequest(
      baseUrl,
      'POST',
      `/api/companies/${companyAId}/conversations`,
      {
        token: ownerToken,
        body: {
          clientId: clientAId,
          subject: 'Demande assignation externe',
          assignedUserId: outsiderId,
        },
      }
    );
    assert.equal(badConvCreate.status, 400);

    const goodConv = await jsonRequest(
      baseUrl,
      'POST',
      `/api/companies/${companyAId}/conversations`,
      {
        token: ownerToken,
        body: {
          clientId: clientAId,
          subject: 'Conversation valide',
          assignedUserId: agentId,
          initialMessage: 'Bonjour, message initial PostgreSQL.',
        },
      }
    );
    assert.equal(goodConv.status, 201);
    const convId = String((goodConv.json.conversation as { id: string }).id);

    const msgRes = await jsonRequest(
      baseUrl,
      'POST',
      `/api/companies/${companyAId}/conversations/${convId}/messages`,
      {
        token: agentToken,
        body: { body: 'Réponse agent enregistrée en base PostgreSQL.', mode: 'reply' },
      }
    );
    assert.equal(msgRes.status, 201);

    const badConvPatch = await jsonRequest(
      baseUrl,
      'PATCH',
      `/api/companies/${companyAId}/conversations/${convId}`,
      {
        token: ownerToken,
        body: { assignedUserId: outsiderId },
      }
    );
    assert.equal(badConvPatch.status, 400);

    const badTicketCreate = await jsonRequest(
      baseUrl,
      'POST',
      `/api/companies/${companyAId}/tickets`,
      {
        token: ownerToken,
        body: {
          clientId: clientAId,
          title: 'Ticket assignation invalide',
          assignedUserId: outsiderId,
        },
      }
    );
    assert.equal(badTicketCreate.status, 400);

    const goodTicket = await jsonRequest(baseUrl, 'POST', `/api/companies/${companyAId}/tickets`, {
      token: ownerToken,
      body: {
        clientId: clientAId,
        conversationId: convId,
        title: 'Ticket interne valide',
        assignedUserId: ownerId,
      },
    });
    assert.equal(goodTicket.status, 201);
    const ticketId = String((goodTicket.json.ticket as { id: string }).id);

    const badTicketPatch = await jsonRequest(
      baseUrl,
      'PATCH',
      `/api/companies/${companyAId}/tickets/${ticketId}`,
      {
        token: ownerToken,
        body: { assignedUserId: outsiderId },
      }
    );
    assert.equal(badTicketPatch.status, 400);

    const assignAgentPatch = await jsonRequest(
      baseUrl,
      'PATCH',
      `/api/companies/${companyAId}/tickets/${ticketId}`,
      {
        token: ownerToken,
        body: { assignedUserId: agentId },
      }
    );
    assert.equal(assignAgentPatch.status, 200);
    assert.equal(
      (assignAgentPatch.json.ticket as { assigned_user_id: string }).assigned_user_id,
      agentId
    );

    const unassignPatch = await jsonRequest(
      baseUrl,
      'PATCH',
      `/api/companies/${companyAId}/tickets/${ticketId}`,
      {
        token: ownerToken,
        body: { assignedUserId: null },
      }
    );
    assert.equal(unassignPatch.status, 200);
    assert.equal(
      (unassignPatch.json.ticket as { assigned_user_id: string | null }).assigned_user_id,
      null
    );
  });

  it('4b. Préserve explicitement dueDate: null sur création de ticket et conserve +48h seulement si undefined', () => {
    const fixedDefault = '2026-11-27';
    assert.equal(resolveTicketDueDate(null, fixedDefault), null);
    assert.equal(resolveTicketDueDate(undefined, fixedDefault), fixedDefault);
    assert.equal(resolveTicketDueDate('2026-12-15', fixedDefault), '2026-12-15');
    assert.equal(resolveTicketDueDate('', fixedDefault), null);
  });

  it('5a. Rate limiter sur inscription bloque les requêtes répétées (429)', async (t) => {
    if (!pgAvailable && isPostgresConfigured()) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }
    await resetRateLimiters();
    for (let i = 0; i < 10; i++) {
      const r = await jsonRequest(baseUrl, 'POST', '/api/auth/register', {
        body: { email: 'invalid-email', password: 'short', fullName: 'A' },
      });
      assert.equal(r.status, 400);
    }
    const registerBlocked = await jsonRequest(baseUrl, 'POST', '/api/auth/register', {
      body: { email: 'invalid-email', password: 'short', fullName: 'A' },
    });
    assert.equal(registerBlocked.status, 429);
    assert.equal(registerBlocked.json.code, 'RATE_LIMITED');
    assert.ok(registerBlocked.headers.get('retry-after'));
    await resetRateLimiters();
  });

  it('5b. Protège login, sessions et checkout contre les tentatives répétées (429) et partage rate_limits multi-instances [PostgreSQL]', async (t) => {
    if (!pgAvailable) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }

    await resetRateLimiters();

    for (let i = 0; i < 5; i++) {
      const r = await jsonRequest(baseUrl, 'POST', '/api/auth/login', {
        body: { email: `owner.${runSuffix}@replydesk.test`, password: 'WrongPassword!' },
      });
      assert.equal(r.status, 401);
    }
    const loginBlocked = await jsonRequest(baseUrl, 'POST', '/api/auth/login', {
      body: { email: `owner.${runSuffix}@replydesk.test`, password: 'WrongPassword!' },
    });
    assert.equal(loginBlocked.status, 429);
    assert.equal(loginBlocked.json.code, 'RATE_LIMITED');
    assert.ok(loginBlocked.headers.get('retry-after'));

    for (let i = 0; i < 3; i++) {
      const r = await jsonRequest(
        baseUrl,
        'POST',
        `/api/companies/${companyAId}/payments/saspay/checkout`,
        {
          token: ownerToken,
          body: {
            txType: 'subscription',
            planId: 'pro',
            currency: 'XOF',
            paymentMethod: 'card',
            customerEmail: `owner.${runSuffix}@replydesk.test`,
          },
        }
      );
      assert.equal(r.status, 503);
    }
    const checkoutBlocked = await jsonRequest(
      baseUrl,
      'POST',
      `/api/companies/${companyAId}/payments/saspay/checkout`,
      {
        token: ownerToken,
        body: {
          txType: 'subscription',
          planId: 'pro',
          currency: 'XOF',
          paymentMethod: 'card',
          customerEmail: `owner.${runSuffix}@replydesk.test`,
        },
      }
    );
    assert.equal(checkoutBlocked.status, 429);
    assert.equal(checkoutBlocked.json.code, 'RATE_LIMITED');

    // Vérifie le partage du rate limiter sur deux instances Cloud Run distinctes via PG rate_limits
    await resetRateLimiters();
    const secondApp = createReplyDeskApp({
      rateLimits: { loginIpMax: 30, loginAccountMax: 2, registerMax: 10, checkoutMax: 3, demoMax: 10 },
    });
    const secondServer = await new Promise<http.Server>((resolve) => {
      const s = secondApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const secondAddr = secondServer.address() as { port: number };
      const secondUrl = `http://127.0.0.1:${secondAddr.port}`;
      const targetEmail = `shared.rl.${runSuffix}@replydesk.test`;
      await jsonRequest(baseUrl, 'POST', '/api/auth/login', {
        body: { email: targetEmail, password: 'WrongPassword!' },
      });
      await jsonRequest(secondUrl, 'POST', '/api/auth/login', {
        body: { email: targetEmail, password: 'WrongPassword!' },
      });
      const thirdOnSecond = await jsonRequest(secondUrl, 'POST', '/api/auth/login', {
        body: { email: targetEmail, password: 'WrongPassword!' },
      });
      assert.equal(thirdOnSecond.status, 429);
    } finally {
      await new Promise<void>((resolve) => secondServer.close(() => resolve()));
      await resetRateLimiters();
    }
  });

  it('6. Gère le cycle de vie complet des invitations en attente [PostgreSQL]', async (t) => {
    if (!pgAvailable) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }

    const invitedEmail = `invitee.${runSuffix}@replydesk.test`;

    const inv1 = await jsonRequest(baseUrl, 'POST', `/api/companies/${companyAId}/members`, {
      token: ownerToken,
      body: { fullName: 'Nouveau Collègue', email: invitedEmail, role: 'agent' },
    });
    assert.equal(inv1.status, 201);
    assert.equal(inv1.json.type, 'invite');
    const inviteId = String((inv1.json.invite as { id: string }).id);

    const invDup = await jsonRequest(baseUrl, 'POST', `/api/companies/${companyAId}/members`, {
      token: ownerToken,
      body: { fullName: 'Nouveau Collègue', email: invitedEmail.toUpperCase(), role: 'agent' },
    });
    assert.equal(invDup.status, 409);

    const revokeRes = await jsonRequest(
      baseUrl,
      'DELETE',
      `/api/companies/${companyAId}/invites/${inviteId}`,
      { token: ownerToken }
    );
    assert.equal(revokeRes.status, 200);

    const inv2 = await jsonRequest(baseUrl, 'POST', `/api/companies/${companyAId}/members`, {
      token: ownerToken,
      body: { fullName: 'Nouveau Collègue', email: invitedEmail, role: 'admin' },
    });
    assert.equal(inv2.status, 201);

    const regInvited = await jsonRequest(baseUrl, 'POST', '/api/auth/register', {
      body: {
        email: invitedEmail,
        password: 'StrongPassword5!',
        fullName: 'Nouveau Collègue',
      },
    });
    assert.equal(regInvited.status, 201);
    createdUserIds.push(String((regInvited.json.user as { id: string }).id));
    const joinedCompanies = regInvited.json.companies as Array<{ id: string; role: string }>;
    const joinedA = joinedCompanies.find((c) => c.id === companyAId);
    assert.ok(joinedA);
    assert.equal(joinedA.role, 'admin');

    const membersAfter = await jsonRequest(
      baseUrl,
      'GET',
      `/api/companies/${companyAId}/members`,
      { token: ownerToken }
    );
    const remainingPending = (membersAfter.json.invites as Array<{ email: string }>).filter(
      (i) => i.email === invitedEmail
    );
    assert.equal(remainingPending.length, 0);

    // Vérifie GET /api/invitations, decline, accept et expiration (410)
    const selfServiceEmail = `self.${runSuffix}@replydesk.test`;
    const selfReg = await jsonRequest(baseUrl, 'POST', '/api/auth/register', {
      body: { email: selfServiceEmail, password: 'StrongPassword6!', fullName: 'Self Invitee' },
    });
    assert.equal(selfReg.status, 201);
    const selfToken = String(selfReg.json.token);
    const selfUserId = String((selfReg.json.user as { id: string }).id);
    createdUserIds.push(selfUserId);

    const declinedInviteId = `inv_dec_${runSuffix}`;
    const expiredInviteId = `inv_exp_${runSuffix}`;
    const validInviteId = `inv_acc_${runSuffix}`;
    const futureIso = new Date(Date.now() + 86_400_000).toISOString();
    const pastIso = new Date(Date.now() - 86_400_000).toISOString();
    const nowIsoStr = new Date().toISOString();

    await db.execute(
      `INSERT INTO company_invites (id, company_id, full_name, email, role, status, invited_by_user_id, expires_at, created_at)
       VALUES ($1, $2, 'Self Invitee', $3, 'agent', 'pending', $4, $5, $6)`,
      [declinedInviteId, companyAId, selfServiceEmail, ownerId, futureIso, nowIsoStr]
    );
    const declineRes = await jsonRequest(baseUrl, 'POST', `/api/invitations/${declinedInviteId}/decline`, {
      token: selfToken,
    });
    assert.equal(declineRes.status, 200);

    await db.execute(
      `INSERT INTO company_invites (id, company_id, full_name, email, role, status, invited_by_user_id, expires_at, created_at)
       VALUES ($1, $2, 'Self Invitee', $3, 'agent', 'pending', $4, $5, $6)`,
      [expiredInviteId, companyAId, selfServiceEmail, ownerId, pastIso, nowIsoStr]
    );
    const expRes = await jsonRequest(baseUrl, 'POST', `/api/invitations/${expiredInviteId}/accept`, {
      token: selfToken,
    });
    assert.equal(expRes.status, 410);

    await db.execute(
      `INSERT INTO company_invites (id, company_id, full_name, email, role, status, invited_by_user_id, expires_at, created_at)
       VALUES ($1, $2, 'Self Invitee', $3, 'agent', 'pending', $4, $5, $6)`,
      [validInviteId, companyAId, selfServiceEmail, ownerId, futureIso, nowIsoStr]
    );
    const listSelf = await jsonRequest(baseUrl, 'GET', '/api/invitations', { token: selfToken });
    assert.equal(listSelf.status, 200);
    assert.ok((listSelf.json.invitations as Array<{ id: string }>).some((i) => i.id === validInviteId));

    const acceptRes = await jsonRequest(baseUrl, 'POST', `/api/invitations/${validInviteId}/accept`, {
      token: selfToken,
    });
    assert.equal(acceptRes.status, 200);
  });

  it('6b. Concurrence inscriptions (409), références séquentielles tickets, dashboard & sessions CSRF [PostgreSQL]', async (t) => {
    if (!pgAvailable) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }

    await resetRateLimiters();
    const raceEmail = `race.${runSuffix}@replydesk.test`;
    const [r1, r2] = await Promise.all([
      jsonRequest(baseUrl, 'POST', '/api/auth/register', {
        body: { email: raceEmail, password: 'StrongPassword7!', fullName: 'Race One' },
      }),
      jsonRequest(baseUrl, 'POST', '/api/auth/register', {
        body: { email: raceEmail.toUpperCase(), password: 'StrongPassword7!', fullName: 'Race Two' },
      }),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);
    const winner = r1.status === 201 ? r1 : r2;
    createdUserIds.push(String((winner.json.user as { id: string }).id));

    // Références séquentielles atomiques sous créations simultanées de tickets
    const [t1, t2, t3] = await Promise.all([
      jsonRequest(baseUrl, 'POST', `/api/companies/${companyAId}/tickets`, {
        token: ownerToken,
        body: { clientId: clientAId, title: 'Ticket Concurrent 1', dueDate: null },
      }),
      jsonRequest(baseUrl, 'POST', `/api/companies/${companyAId}/tickets`, {
        token: ownerToken,
        body: { clientId: clientAId, title: 'Ticket Concurrent 2' },
      }),
      jsonRequest(baseUrl, 'POST', `/api/companies/${companyAId}/tickets`, {
        token: ownerToken,
        body: { clientId: clientAId, title: 'Ticket Concurrent 3' },
      }),
    ]);
    assert.equal(t1.status, 201);
    assert.equal(t2.status, 201);
    assert.equal(t3.status, 201);
    const refs = [
      (t1.json.ticket as { reference: string }).reference,
      (t2.json.ticket as { reference: string }).reference,
      (t3.json.ticket as { reference: string }).reference,
    ];
    assert.equal(new Set(refs).size, 3);
    assert.equal((t1.json.ticket as { due_date: string | null }).due_date, null);
    assert.ok((t2.json.ticket as { due_date: string | null }).due_date);

    // Dashboard & masquage financier agent (avec vraie transaction succeeded)
    const txSeedNow = new Date().toISOString();
    await db.execute(
      `INSERT INTO saspay_transactions (
         id, company_id, user_id, reference, provider_tx_id, checkout_session_id,
         saspay_tx_id, checkout_url, tx_type, plan_id, description, amount, currency,
         country, payment_method, operator_label, ussd_code, customer_phone, customer_email,
         status, mode, failure_reason, paid_at, raw_payload, created_at, updated_at
       ) VALUES (
         $1, $2, $3, $4, $5, $5, $6, 'https://sandbox-api.saspay.me/checkout/sec',
         'subscription', 'pro', 'Sec Test', 15000, 'XOF', 'TG', 'card', 'Carte', '3DS',
         '', 'owner@replydesk.test', 'succeeded', 'sandbox', '', $7, '{}', $7, $7
       )`,
      [
        `tx_sec_${runSuffix}`,
        companyAId,
        ownerId,
        `SP-SEC-${runSuffix}`,
        `sess_sec_${runSuffix}`,
        `sp_tx_sec_${runSuffix}`,
        txSeedNow,
      ]
    );

    const ownerDash = await jsonRequest(baseUrl, 'GET', `/api/companies/${companyAId}/dashboard`, {
      token: ownerToken,
    });
    assert.equal(ownerDash.status, 200);
    assert.ok((ownerDash.json.metrics as { activeTickets: number }).activeTickets >= 3);
    assert.ok((ownerDash.json.metrics as { mobileMoneyTotal: number }).mobileMoneyTotal >= 15000);

    const agentDash = await jsonRequest(baseUrl, 'GET', `/api/companies/${companyAId}/dashboard`, {
      token: agentToken,
    });
    assert.equal(agentDash.status, 200);
    assert.equal((agentDash.json.metrics as { mobileMoneyTotal: number }).mobileMoneyTotal, 0);

    // Session cookie + CSRF + /auth/me + logout
    const loginRes = await jsonRequest(baseUrl, 'POST', '/api/auth/login', {
      body: { email: raceEmail, password: 'StrongPassword7!' },
    });
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get('set-cookie') || '';
    const cookiePair = setCookie.split(';')[0];
    assert.ok(cookiePair.startsWith('replydesk_session='));

    const csrfFail = await jsonRequest(baseUrl, 'PATCH', '/api/auth/me', {
      cookie: cookiePair,
      omitRequestedWith: true,
      origin: 'https://attacker.example.com',
      body: { fullName: 'Hacked' },
    });
    assert.equal(csrfFail.status, 403);

    const hostHeader = new URL(baseUrl).host;
    const csrfOriginOk = await jsonRequest(baseUrl, 'PATCH', '/api/auth/me', {
      cookie: cookiePair,
      omitRequestedWith: true,
      origin: `http://${hostHeader}`,
      body: { fullName: 'Updated Race Name' },
    });
    assert.equal(csrfOriginOk.status, 200);

    const logoutRes = await jsonRequest(baseUrl, 'POST', '/api/auth/logout', {
      cookie: cookiePair,
    });
    assert.equal(logoutRes.status, 200);

    const afterLogout = await jsonRequest(baseUrl, 'GET', '/api/auth/me', {
      cookie: cookiePair,
    });
    assert.equal(afterLogout.status, 401);
  });

  it("7. Intercepte les erreurs JSON et exceptions serveur sans fuite d'informations", async () => {
    const badJson = await jsonRequest(baseUrl, 'POST', '/api/auth/login', {
      rawBody: '{"email": "broken',
    });
    assert.equal(badJson.status, 400);
    assert.equal(badJson.json.code, 'INVALID_JSON');

    const unhandled = await jsonRequest(baseUrl, 'GET', '/api/_test/unhandled-error');
    assert.equal(unhandled.status, 500);
    assert.equal(unhandled.json.code, 'INTERNAL_ERROR');
    assert.equal(JSON.stringify(unhandled.json).includes('SECRET_DB_INTERNAL_DETAIL'), false);
    assert.equal(JSON.stringify(unhandled.json).includes('server.ts'), false);

    const notFound = await jsonRequest(baseUrl, 'GET', '/api/does-not-exist');
    assert.equal(notFound.status, 404);
    assert.equal(notFound.json.code, 'NOT_FOUND');
  });

  it('8a. Exige APP_URL en production pour paiements, tolère absence au premier boot Cloud Run et refuse URL invalide', () => {
    assert.equal(validateProductionAppUrl({ NODE_ENV: 'production' }).ok, false);
    assert.equal(
      validateProductionAppUrl({ NODE_ENV: 'production', APP_URL: 'MY_APP_URL' }).ok,
      false
    );
    assert.equal(
      validateProductionAppUrl({ NODE_ENV: 'production', APP_URL: 'http://replydesk.com' }).ok,
      false
    );
    assert.equal(
      validateProductionAppUrl({ NODE_ENV: 'production', APP_URL: 'https://localhost:3000' }).ok,
      false
    );
    assert.equal(
      validateProductionAppUrl({
        NODE_ENV: 'production',
        APP_URL: 'https://replydesk.example.com/',
      }).ok,
      true
    );

    // Boot Cloud Run : avertissement si absent au 1er déploiement, erreur fatale si URL explicitement non-HTTPS/locale
    assert.equal(evaluateStartupAppUrl({ NODE_ENV: 'production' }).status, 'warn_missing');
    assert.equal(
      evaluateStartupAppUrl({ NODE_ENV: 'production', APP_URL: 'MY_APP_URL' }).status,
      'warn_missing'
    );
    assert.equal(
      evaluateStartupAppUrl({ NODE_ENV: 'production', APP_URL: 'http://replydesk.com' }).status,
      'fatal_invalid'
    );
    assert.equal(
      evaluateStartupAppUrl({ NODE_ENV: 'production', APP_URL: 'https://127.0.0.1:8080' }).status,
      'fatal_invalid'
    );
    assert.equal(
      evaluateStartupAppUrl({
        NODE_ENV: 'production',
        APP_URL: 'https://replydesk-xyz.run.app',
      }).status,
      'ok'
    );
  });

  it('8b. Refuse le checkout en production sans APP_URL et rejette clientId/conversationId invalides ou étrangers [PostgreSQL]', async (t) => {
    if (!pgAvailable) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }

    const prevEnv = process.env.NODE_ENV;
    const prevAppUrl = process.env.APP_URL;
    process.env.NODE_ENV = 'production';
    delete process.env.APP_URL;
    try {
      const res = await jsonRequest(
        baseUrl,
        'POST',
        `/api/companies/${companyAId}/payments/saspay/checkout`,
        {
          token: ownerToken,
          body: {
            txType: 'subscription',
            planId: 'pro',
            currency: 'XOF',
            paymentMethod: 'card',
            customerEmail: `owner.${runSuffix}@replydesk.test`,
          },
        }
      );
      assert.equal(res.status, 503);
      assert.equal(res.json.code, 'APP_URL_REQUIRED');

      // Vérifie le rejet explicite (jamais null silencieux) pour client_payment avec clientId/conversationId invalides
      await resetRateLimiters();
      const badClientId = await jsonRequest(
        baseUrl,
        'POST',
        `/api/companies/${companyAId}/payments/saspay/checkout`,
        {
          token: ownerToken,
          body: {
            txType: 'client_payment',
            amount: 5000,
            currency: 'XOF',
            paymentMethod: 'wave',
            clientId: 'bad id!',
            customerEmail: `owner.${runSuffix}@replydesk.test`,
          },
        }
      );
      assert.equal(badClientId.status, 400);

      const missingClientId = await jsonRequest(
        baseUrl,
        'POST',
        `/api/companies/${companyAId}/payments/saspay/checkout`,
        {
          token: ownerToken,
          body: {
            txType: 'client_payment',
            amount: 5000,
            currency: 'XOF',
            paymentMethod: 'wave',
            clientId: 'cli_nonexistent_999',
            customerEmail: `owner.${runSuffix}@replydesk.test`,
          },
        }
      );
      assert.equal(missingClientId.status, 404);

      const missingConvId = await jsonRequest(
        baseUrl,
        'POST',
        `/api/companies/${companyAId}/payments/saspay/checkout`,
        {
          token: ownerToken,
          body: {
            txType: 'client_payment',
            amount: 5000,
            currency: 'XOF',
            paymentMethod: 'wave',
            clientId: clientAId,
            conversationId: 'conv_nonexistent_999',
            customerEmail: `owner.${runSuffix}@replydesk.test`,
          },
        }
      );
      assert.equal(missingConvId.status, 404);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevAppUrl !== undefined) {
        process.env.APP_URL = prevAppUrl;
      } else {
        delete process.env.APP_URL;
      }
      await resetRateLimiters();
    }
  });

  it('9. Vérifie la cohérence des variables SASPAY, Cloud SQL, Cloud Run, Dockerfile, lockfile et seed.ts', () => {
    const envExample = fs.readFileSync(path.resolve('.env.example'), 'utf8');
    const dockerfile = fs.readFileSync(path.resolve('Dockerfile'), 'utf8');
    const cloudbuild = fs.readFileSync(path.resolve('cloudbuild.yaml'), 'utf8');
    const pkg = fs.readFileSync(path.resolve('package.json'), 'utf8');
    const securityTs = fs.readFileSync(path.resolve('server/security.ts'), 'utf8');
    const seedTs = fs.readFileSync(path.resolve('server/seed.ts'), 'utf8');

    for (const varName of [
      'APP_URL',
      'SASPAY_ENVIRONMENT',
      'SASPAY_API_BASE_URL',
      'SASPAY_SECRET_KEY',
      'SASPAY_WEBHOOK_SECRET',
      'SQL_HOST',
      'SQL_DB_NAME',
      'SQL_USER',
      'SQL_PASSWORD',
      '_SECRET_SQL_USER',
      '_SECRET_SQL_PASSWORD',
      '_SECRET_SQL_ADMIN_USER',
      '_SECRET_SQL_ADMIN_PASSWORD',
      '_SECRET_SASPAY_SECRET_KEY',
      '_SECRET_SASPAY_WEBHOOK_SECRET',
    ]) {
      if (!varName.startsWith('_SECRET_')) {
        assert.ok(envExample.includes(varName), `${varName} manquant dans .env.example`);
      }
      assert.ok(cloudbuild.includes(varName), `${varName} manquant dans cloudbuild.yaml`);
    }

    assert.ok(cloudbuild.includes('europe-west2'));
    assert.ok(cloudbuild.includes('--add-cloudsql-instances'));
    assert.ok(cloudbuild.includes('--update-env-vars'));
    assert.ok(cloudbuild.includes('--set-secrets'));
    assert.ok(cloudbuild.includes('gcloud run services update'));
    assert.ok(cloudbuild.includes('status.url'));
    assert.ok(cloudbuild.includes('_SASPAY_ENVIRONMENT'));
    assert.match(cloudbuild, /_SASPAY_API_BASE_URL:\s*''/);
    assert.ok(cloudbuild.includes('https://api.saspay.me/api/v1'));
    assert.ok(cloudbuild.includes('ne peut pas pointer vers une URL sandbox'));
    assert.ok(cloudbuild.includes('server/migrate.ts'));
    assert.equal(cloudbuild.includes('--set-env-vars=NODE_ENV=production,SQL_HOST'), true); // migration job only
    assert.ok(securityTs.includes('LIMIT 200'));
    assert.ok(seedTs.includes('hashtextextended'));
    assert.equal(dockerfile.includes('firebase-applet-config.json'), false);
    assert.ok(dockerfile.includes('FROM node:22.23.5-slim'));
    assert.ok(dockerfile.includes('package-lock.json'));
    assert.ok(dockerfile.includes('COPY migrations ./migrations'));
    assert.ok(dockerfile.includes('SASPAY_ENVIRONMENT'));
    assert.equal(fs.existsSync(path.resolve('package-lock.json')), true);
    assert.ok(pkg.includes('"db:migrate": "node server/migrate.ts"'));
    assert.ok(pkg.includes('"db:migrate:sqlite": "node scripts/migrate-sqlite-to-postgres.ts"'));
    assert.equal(/PADDLE_/i.test(envExample + dockerfile + cloudbuild), false);
    assert.equal(/sk_live_|sk_test_|whsec_/i.test(envExample + dockerfile + cloudbuild), false);
  });

  it('10. Interdit aux agents de supprimer clients et tickets tout en autorisant propriétaire et admin [PostgreSQL]', async (t) => {
    if (!pgAvailable) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }

    const cliRes = await jsonRequest(baseUrl, 'POST', `/api/companies/${companyAId}/clients`, {
      token: agentToken,
      body: { fullName: 'Client Protégé RBAC', email: `rbac.cli.${runSuffix}@replydesk.test`, status: 'active' },
    });
    assert.equal(cliRes.status, 201);
    const protectedClientId = String((cliRes.json.client as { id: string }).id);

    const tkRes = await jsonRequest(baseUrl, 'POST', `/api/companies/${companyAId}/tickets`, {
      token: agentToken,
      body: {
        clientId: protectedClientId,
        title: 'Ticket Protégé RBAC',
        category: 'support',
        priority: 'normal',
      },
    });
    assert.equal(tkRes.status, 201);
    const protectedTicketId = String((tkRes.json.ticket as { id: string }).id);

    // Agent bloqué sur DELETE client et DELETE ticket (403)
    const agentDelTicket = await jsonRequest(
      baseUrl,
      'DELETE',
      `/api/companies/${companyAId}/tickets/${protectedTicketId}`,
      { token: agentToken }
    );
    assert.equal(agentDelTicket.status, 403);

    const agentDelClient = await jsonRequest(
      baseUrl,
      'DELETE',
      `/api/companies/${companyAId}/clients/${protectedClientId}`,
      { token: agentToken }
    );
    assert.equal(agentDelClient.status, 403);

    // Vérifie que client et ticket existent toujours
    const tkListAfterAgent = await jsonRequest(
      baseUrl,
      'GET',
      `/api/companies/${companyAId}/tickets`,
      { token: ownerToken }
    );
    assert.equal(
      (tkListAfterAgent.json.tickets as Array<{ id: string }>).some(
        (item) => item.id === protectedTicketId
      ),
      true
    );

    // Admin autorisé à supprimer le ticket (200)
    const adminDelTicket = await jsonRequest(
      baseUrl,
      'DELETE',
      `/api/companies/${companyAId}/tickets/${protectedTicketId}`,
      { token: adminToken }
    );
    assert.equal(adminDelTicket.status, 200);

    // Owner autorisé à supprimer le client (200)
    const ownerDelClient = await jsonRequest(
      baseUrl,
      'DELETE',
      `/api/companies/${companyAId}/clients/${protectedClientId}`,
      { token: ownerToken }
    );
    assert.equal(ownerDelClient.status, 200);
  });

  it('11. Harmonise les devises XOF, XAF et EUR à la création et mise à jour des entreprises [PostgreSQL]', async (t) => {
    if (!pgAvailable) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }

    for (const cur of ['XOF', 'XAF', 'EUR'] as const) {
      const created = await jsonRequest(baseUrl, 'POST', '/api/companies', {
        token: ownerToken,
        body: {
          name: `Devise ${cur} ${runSuffix}`,
          sector: 'Services',
          currency: cur,
          ticketPrefix: cur,
        },
      });
      assert.equal(created.status, 201);
      const company = created.json.company as { id: string; currency: string };
      assert.equal(company.currency, cur);

      const nextCur = cur === 'XOF' ? 'XAF' : cur === 'XAF' ? 'EUR' : 'XOF';
      const updated = await jsonRequest(baseUrl, 'PATCH', `/api/companies/${company.id}`, {
        token: ownerToken,
        body: { currency: nextCur },
      });
      assert.equal(updated.status, 200);
      assert.equal((updated.json.company as { currency: string }).currency, nextCur);
    }
  });

  it('12. Vérifie le blocage du seed automatique démo au démarrage et la présence des actifs PWA', () => {
    const serverTs = fs.readFileSync(path.resolve('server.ts'), 'utf8');
    const envExample = fs.readFileSync(path.resolve('.env.example'), 'utf8');
    const mainTsx = fs.readFileSync(path.resolve('src/main.tsx'), 'utf8');
    const indexHtml = fs.readFileSync(path.resolve('index.html'), 'utf8');

    assert.ok(serverTs.includes("process.env.LEGIW_AUTO_SEED_DEMO === 'true'"));
    assert.ok(envExample.includes('LEGIW_AUTO_SEED_DEMO=false'));
    assert.ok(mainTsx.includes('virtual:pwa-register'));
    assert.ok(mainTsx.includes('registerSW'));
    assert.ok(indexHtml.includes('/apple-touch-icon.png'));

    for (const pngFile of [
      'public/pwa-192x192.png',
      'public/pwa-512x512.png',
      'public/pwa-maskable-512x512.png',
      'public/apple-touch-icon.png',
    ]) {
      const fullPath = path.resolve(pngFile);
      assert.equal(fs.existsSync(fullPath), true, `${pngFile} manquant`);
      const buf = fs.readFileSync(fullPath);
      assert.equal(buf.subarray(0, 4).toString('hex'), '89504e47', `${pngFile} n'est pas un PNG valide`);
    }
  });
});
