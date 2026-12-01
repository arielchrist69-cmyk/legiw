import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.REPLYDESK_DISABLE_AUTOSTART = '1';
process.env.SASPAY_ENVIRONMENT = 'sandbox';
process.env.SASPAY_API_BASE_URL = 'https://sandbox-api.saspay.me/api/v1';

const {
  checkPostgresConnection,
  closePool,
  db,
  isPostgresConfigured,
} = await import('../server/db.ts');
const { runPostgresMigrations } = await import('../server/migrate.ts');
const { resetRateLimiters } = await import('../server/security.ts');
const { createReplyDeskApp } = await import('../server.ts');
const { seedTwoDemoWorkspaces, DEMO_ACCOUNTS } = await import('../server/demoAccounts.ts');

async function jsonRequest(
  baseUrl: string,
  method: string,
  route: string,
  options: {
    token?: string;
    body?: unknown;
  } = {}
): Promise<{ status: number; headers: Headers; json: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Requested-With': 'XMLHttpRequest',
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  let payload: string | undefined;
  if (options.body !== undefined) {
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

describe('REPLYDESK - Espaces Démo & Isolation Multi-Entreprises (Phase 6)', () => {
  let server: http.Server;
  let baseUrl = '';

  before(async () => {
    assert.equal(isPostgresConfigured(), true, 'PostgreSQL doit être configuré pour les tests démo');
    const pgCheck = await checkPostgresConnection();
    assert.equal(pgCheck.ok, true, 'PostgreSQL inaccessible pour les tests');

    await resetRateLimiters();
    await runPostgresMigrations();
    await seedTwoDemoWorkspaces();

    const app = await createReplyDeskApp({
      rateLimits: {
        loginIpMax: 500,
        loginAccountMax: 500,
        registerMax: 500,
        checkoutMax: 500,
        demoMax: 500,
      },
    });
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (address && typeof address === 'object') {
          baseUrl = `http://127.0.0.1:${address.port}`;
        }
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await closePool();
  });

  it('1. Expose les 4 comptes de démonstration publics sans fuite de mot de passe', async () => {
    const res = await jsonRequest(baseUrl, 'GET', '/api/auth/demo-accounts');
    assert.equal(res.status, 200);
    const data = res.json as { ok: boolean; accounts: Array<Record<string, unknown>> };
    assert.equal(data.ok, true);
    assert.equal(data.accounts.length, 4);

    const keys = data.accounts.map((a) => a.key);
    assert.ok(keys.includes('atelier_owner'));
    assert.ok(keys.includes('atelier_agent'));
    assert.ok(keys.includes('sahel_owner'));
    assert.ok(keys.includes('sahel_agent'));

    for (const acc of data.accounts) {
      assert.equal(acc.password, undefined);
      assert.equal(acc.passwordHash, undefined);
      assert.equal(typeof acc.email, 'string');
      assert.equal(typeof acc.companyName, 'string');
    }
  });

  it('2. Permet la connexion 1-clic pour Atelier Digital Express (Owner & Agent) et Sahel Logistics', async () => {
    // Connexion Atelier Owner
    const loginAtelierOwner = await jsonRequest(baseUrl, 'POST', '/api/auth/demo-login', {
      body: { key: 'atelier_owner' },
    });
    assert.equal(loginAtelierOwner.status, 200);
    const atelierOwnerData = loginAtelierOwner.json as {
      user: { email: string; fullName: string };
      companies: Array<{ id: string; name: string; currency: string }>;
      token: string;
    };
    assert.equal(atelierOwnerData.user.email, 'demo.admin@replydesk.app');
    assert.equal(atelierOwnerData.companies[0].id, 'cmp_demo_atelier');
    assert.equal(atelierOwnerData.companies[0].currency, 'XAF');
    assert.ok(atelierOwnerData.token.length > 20);

    // Connexion Sahel Agent
    const loginSahelAgent = await jsonRequest(baseUrl, 'POST', '/api/auth/demo-login', {
      body: { key: 'sahel_agent' },
    });
    assert.equal(loginSahelAgent.status, 200);
    const sahelAgentData = loginSahelAgent.json as {
      user: { email: string; fullName: string };
      companies: Array<{ id: string; name: string; currency: string }>;
      token: string;
    };
    assert.equal(sahelAgentData.user.email, 'demo.sahel.agent@replydesk.app');
    assert.equal(sahelAgentData.companies[0].id, 'cmp_demo_sahel');
    assert.equal(sahelAgentData.companies[0].currency, 'XOF');
    assert.ok(sahelAgentData.token.length > 20);
  });

  it('3. Garantit l’isolation multi-entreprises stricte : Atelier ne peut pas accéder aux données de Sahel', async () => {
    const loginAtelier = await jsonRequest(baseUrl, 'POST', '/api/auth/demo-login', {
      body: { key: 'atelier_owner' },
    });
    const atelierToken = (loginAtelier.json as { token: string }).token;

    // Tentative d'accès aux tickets de Sahel avec le token Atelier
    const ticketsSahel = await jsonRequest(
      baseUrl,
      'GET',
      '/api/companies/cmp_demo_sahel/tickets',
      { token: atelierToken }
    );
    assert.equal(ticketsSahel.status, 403, 'Atelier ne doit pas lire les tickets de Sahel');

    // Tentative d'accès aux clients de Sahel
    const clientsSahel = await jsonRequest(
      baseUrl,
      'GET',
      '/api/companies/cmp_demo_sahel/clients',
      { token: atelierToken }
    );
    assert.equal(clientsSahel.status, 403, 'Atelier ne doit pas lire les clients de Sahel');

    // Tentative d'accès aux conversations de Sahel
    const convsSahel = await jsonRequest(
      baseUrl,
      'GET',
      '/api/companies/cmp_demo_sahel/conversations',
      { token: atelierToken }
    );
    assert.equal(convsSahel.status, 403, 'Atelier ne doit pas lire les conversations de Sahel');

    // Tentative d'accès au dashboard de Sahel
    const dashSahel = await jsonRequest(
      baseUrl,
      'GET',
      '/api/companies/cmp_demo_sahel/dashboard',
      { token: atelierToken }
    );
    assert.equal(dashSahel.status, 403, 'Atelier ne doit pas lire le dashboard de Sahel');
  });

  it('4. Garantit l’isolation multi-entreprises inverse : Sahel ne peut pas accéder aux données d’Atelier', async () => {
    const loginSahel = await jsonRequest(baseUrl, 'POST', '/api/auth/demo-login', {
      body: { key: 'sahel_owner' },
    });
    const sahelToken = (loginSahel.json as { token: string }).token;

    // Tentative d'accès aux tickets d'Atelier avec le token Sahel
    const ticketsAtelier = await jsonRequest(
      baseUrl,
      'GET',
      '/api/companies/cmp_demo_atelier/tickets',
      { token: sahelToken }
    );
    assert.equal(ticketsAtelier.status, 403, 'Sahel ne doit pas lire les tickets d’Atelier');

    // Tentative d'accès aux clients d'Atelier
    const clientsAtelier = await jsonRequest(
      baseUrl,
      'GET',
      '/api/companies/cmp_demo_atelier/clients',
      { token: sahelToken }
    );
    assert.equal(clientsAtelier.status, 403, 'Sahel ne doit pas lire les clients d’Atelier');
  });

  it('5. Applique le RBAC au sein d’une même entreprise : Agent ne peut pas gérer les invitations ni abonnements', async () => {
    const loginAgent = await jsonRequest(baseUrl, 'POST', '/api/auth/demo-login', {
      body: { key: 'atelier_agent' },
    });
    const agentToken = (loginAgent.json as { token: string }).token;

    // L'agent tente d'inviter un membre via POST /api/companies/:companyId/members
    const inviteRes = await jsonRequest(
      baseUrl,
      'POST',
      '/api/companies/cmp_demo_atelier/members',
      {
        token: agentToken,
        body: { email: 'espion@replydesk.test', role: 'admin', fullName: 'Espion Test' },
      }
    );
    assert.equal(inviteRes.status, 403, 'Un agent ne doit pas pouvoir inviter de membres');

    // L'agent tente de souscrire un abonnement payant
    const subRes = await jsonRequest(
      baseUrl,
      'POST',
      '/api/companies/cmp_demo_atelier/payments/saspay/checkout',
      {
        token: agentToken,
        body: {
          txType: 'subscription',
          planId: 'enterprise',
          billingCycle: 'monthly',
        },
      }
    );
    assert.equal(subRes.status, 403, 'Un agent ne doit pas pouvoir commander un abonnement');

    // En revanche, l'agent PEUT consulter les tickets et conversations de son entreprise
    const ticketsRes = await jsonRequest(
      baseUrl,
      'GET',
      '/api/companies/cmp_demo_atelier/tickets',
      { token: agentToken }
    );
    assert.equal(ticketsRes.status, 200, 'Un agent doit pouvoir consulter les tickets de son entreprise');
    const tickets = (ticketsRes.json as { tickets: Array<{ reference: string }> }).tickets;
    assert.ok(tickets.length >= 4);
    assert.ok(tickets.every((t) => t.reference.includes('ADE-')));
  });

  it('6. Vérifie que les données de démonstration sont complètes et cohérentes (tickets, clients, conversations, SasPay)', async () => {
    const loginAtelier = await jsonRequest(baseUrl, 'POST', '/api/auth/demo-login', {
      body: { key: 'atelier_owner' },
    });
    const atelierToken = (loginAtelier.json as { token: string }).token;

    // Clients
    const clientsRes = await jsonRequest(
      baseUrl,
      'GET',
      '/api/companies/cmp_demo_atelier/clients',
      { token: atelierToken }
    );
    assert.equal(clientsRes.status, 200);
    const clients = (clientsRes.json as { clients: Array<{ name: string; email: string }> }).clients;
    assert.equal(clients.length, 4);

    // Conversations & Messages
    const convsRes = await jsonRequest(
      baseUrl,
      'GET',
      '/api/companies/cmp_demo_atelier/conversations',
      { token: atelierToken }
    );
    assert.equal(convsRes.status, 200);
    const convs = (convsRes.json as { conversations: Array<{ id: string; clientName: string }> }).conversations;
    assert.equal(convs.length, 3);

    // Tickets
    const ticketsRes = await jsonRequest(
      baseUrl,
      'GET',
      '/api/companies/cmp_demo_atelier/tickets',
      { token: atelierToken }
    );
    assert.equal(ticketsRes.status, 200);
    const tickets = (ticketsRes.json as { tickets: Array<{ reference: string; status: string; priority: string }> }).tickets;
    assert.equal(tickets.length, 4);
    assert.ok(tickets.some((t) => t.reference === '#ADE-1001'));
    assert.ok(tickets.some((t) => t.reference === '#ADE-1002'));
    assert.ok(tickets.some((t) => t.reference === '#ADE-1003'));
    assert.ok(tickets.some((t) => t.reference === '#ADE-1004'));

    // Dashboard
    const dashRes = await jsonRequest(
      baseUrl,
      'GET',
      '/api/companies/cmp_demo_atelier/dashboard',
      { token: atelierToken }
    );
    assert.equal(dashRes.status, 200);
    const dash = dashRes.json as {
      metrics: {
        clientsCount: number;
        totalConversations: number;
        activeTickets: number;
        resolvedTickets: number;
        urgentTickets: number;
        mobileMoneyTotal: number;
      };
      recentTickets: Array<unknown>;
      recentConversations: Array<unknown>;
    };
    assert.equal(dash.metrics.clientsCount, 4);
    assert.equal(dash.metrics.totalConversations, 3);
    assert.equal(dash.metrics.activeTickets + dash.metrics.resolvedTickets, 4);
    assert.ok(dash.metrics.mobileMoneyTotal > 0);
    assert.equal(dash.recentTickets.length, 4);
  });
});
