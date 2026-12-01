import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const { checkPostgresConnection, createPool, getPgPoolConfig, isPostgresConfigured } = await import(
  '../server/db.ts'
);
const { EXPECTED_TABLES, loadMigrationFiles, runPostgresMigrations } = await import(
  '../server/migrate.ts'
);
const {
  inspectSqliteDatabase,
  MIGRATION_TABLE_ORDER,
  migrateSqliteToPostgres,
} = await import('../scripts/migrate-sqlite-to-postgres.ts');

describe('REPLYDESK - Migration SQLite -> PostgreSQL & Cloud SQL', () => {
  it('1. Valide les fichiers SQL 001_initial_schema.sql et 002_production_hardening.sql', () => {
    const migrations = loadMigrationFiles();
    assert.ok(migrations.length >= 2);
    const initial = migrations[0];
    const hardening = migrations[1];
    assert.equal(initial.name, '001_initial_schema.sql');
    assert.equal(hardening.name, '002_production_hardening.sql');

    for (const table of EXPECTED_TABLES) {
      assert.match(
        initial.sql,
        new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`, 'i'),
        `Table ${table} manquante dans 001_initial_schema.sql`
      );
    }

    assert.match(initial.sql, /idx_saspay_session_unique/);
    assert.match(initial.sql, /idx_saspay_tx_id_unique/);
    assert.match(initial.sql, /idx_company_invites_pending_unique/);
    assert.match(initial.sql, /CHECK \(role IN \('owner', 'admin', 'agent'\)\)/);
    assert.match(initial.sql, /is_demo BOOLEAN NOT NULL DEFAULT FALSE/);

    // Hardening v002 checks
    assert.match(hardening.sql, /ADD COLUMN IF NOT EXISTS ticket_seq INTEGER NOT NULL DEFAULT 0/i);
    assert.match(hardening.sql, /-DUP-' \|\| rt\.rn \|\| '-' \|\| SUBSTRING\(MD5\(t\.id\) FROM 1 FOR 6\)/);
    assert.match(hardening.sql, /idx_tickets_company_reference_unique/);
    assert.match(hardening.sql, /RAISE EXCEPTION 'Migration 002 bloquée/);
    assert.equal(/DELETE\s+FROM\s+users/i.test(hardening.sql), false);
    assert.match(hardening.sql, /idx_users_email_lower_unique/);
    assert.match(hardening.sql, /idx_companies_slug_unique/);
    assert.match(hardening.sql, /CREATE TABLE IF NOT EXISTS rate_limits/i);
    assert.match(hardening.sql, /idx_conversations_client/);
    assert.match(hardening.sql, /idx_tickets_client/);
    assert.match(hardening.sql, /idx_saspay_checkout_session/);
    assert.match(hardening.sql, /ON DELETE SET NULL/);
  });

  it('2. Construit le pool PostgreSQL via Object Method (Unix socket Cloud SQL et TCP) sans simuler de connexion', async () => {
    const unixConfig = getPgPoolConfig({
      env: {
        SQL_HOST: '/cloudsql/example-proj:europe-west2:replydesk-pg',
        SQL_DB_NAME: 'replydesk_example',
        SQL_USER: 'replydesk_app_example',
        SQL_PASSWORD: 'dummy_password_example',
        SQL_SSL: 'require',
      },
    });
    assert.equal(unixConfig.host, '/cloudsql/example-proj:europe-west2:replydesk-pg');
    assert.equal(unixConfig.port, undefined);
    assert.equal(unixConfig.database, 'replydesk_example');
    assert.equal(unixConfig.user, 'replydesk_app_example');
    // Unix socket Cloud SQL doit toujours désactiver TLS applicatif même si SQL_SSL=require
    assert.equal(unixConfig.ssl, false);

    const tcpConfig = getPgPoolConfig({
      useAdminCredentials: true,
      env: {
        SQL_HOST: '127.0.0.1',
        SQL_PORT: '5432',
        SQL_DB_NAME: 'replydesk_example',
        SQL_USER: 'replydesk_app_example',
        SQL_ADMIN_USER: 'replydesk_admin_example',
        SQL_ADMIN_PASSWORD: 'dummy_admin_password',
        SQL_SSL: 'require',
      },
    });
    assert.equal(tcpConfig.host, '127.0.0.1');
    assert.equal(tcpConfig.port, 5432);
    assert.equal(tcpConfig.user, 'replydesk_admin_example');
    assert.deepEqual(tcpConfig.ssl, { rejectUnauthorized: true });

    assert.throws(() => getPgPoolConfig({ env: {} }), /SQL_HOST est requis/);
    assert.equal(isPostgresConfigured({}), false);

    // Vérifie la prise en charge Neon DATABASE_URL (poolé) et DATABASE_URL_UNPOOLED (direct pour migrations)
    const neonPooled = getPgPoolConfig({
      env: {
        DATABASE_URL: 'postgresql://neondb_owner:pass@ep-cool-pooler.eu-west-2.aws.neon.tech/neondb?sslmode=require',
        DATABASE_URL_UNPOOLED: 'postgresql://neondb_owner:pass@ep-cool.eu-west-2.aws.neon.tech/neondb?sslmode=require',
      },
    });
    assert.equal(
      neonPooled.connectionString,
      'postgresql://neondb_owner:pass@ep-cool-pooler.eu-west-2.aws.neon.tech/neondb?sslmode=require'
    );
    assert.deepEqual(neonPooled.ssl, { rejectUnauthorized: true });

    const neonDirectAdmin = getPgPoolConfig({
      useAdminCredentials: true,
      env: {
        DATABASE_URL: 'postgresql://neondb_owner:pass@ep-cool-pooler.eu-west-2.aws.neon.tech/neondb?sslmode=require',
        DATABASE_URL_UNPOOLED: 'postgresql://neondb_owner:pass@ep-cool.eu-west-2.aws.neon.tech/neondb?sslmode=require',
      },
    });
    assert.equal(
      neonDirectAdmin.connectionString,
      'postgresql://neondb_owner:pass@ep-cool.eu-west-2.aws.neon.tech/neondb?sslmode=require'
    );
    assert.equal(isPostgresConfigured({ DATABASE_URL: 'postgresql://user:pass@host/db' }), true);

    const neonDisabledSsl = getPgPoolConfig({
      env: {
        DATABASE_URL: 'postgresql://user:pass@postgres-internal:5432/replydesk?sslmode=disable',
      },
    });
    assert.equal(neonDisabledSsl.ssl, false);

    const unconfiguredCheck = await checkPostgresConnection({});
    assert.equal(unconfiguredCheck.ok, false);

    // Vérifie qu'une tentative sur un port fermé échoue réellement (aucune simulation)
    const closedPortCheck = await checkPostgresConnection({
      SQL_HOST: '127.0.0.1',
      SQL_PORT: '59999',
      SQL_DB_NAME: 'replydesk_example',
      SQL_USER: 'replydesk_app_example',
      SQL_PASSWORD: 'dummy',
    });
    assert.equal(closedPortCheck.ok, false);
  });

  it('3. Inspecte SQLite en mode WAL en lecture seule sans jamais modifier ni supprimer les fichiers source', () => {
    const dbFile = path.resolve('data/replydesk.db');
    if (fs.existsSync(dbFile)) {
      const beforeBytes = fs.readFileSync(dbFile);
      const beforeHash = crypto.createHash('sha256').update(beforeBytes).digest('hex');

      const inspection = inspectSqliteDatabase(dbFile);
      assert.equal(inspection.sqlitePath, dbFile);
      assert.equal(Object.keys(inspection.tableCounts).length, MIGRATION_TABLE_ORDER.length);

      const afterBytes = fs.readFileSync(dbFile);
      const afterHash = crypto.createHash('sha256').update(afterBytes).digest('hex');
      assert.equal(afterHash, beforeHash);
    }

    // Vérifie également la lecture sûre d'une base SQLite en mode WAL non checkpointée
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'replydesk-wal-ro-'));
    const walDbPath = path.join(tmpDir, 'wal_source.db');
    const sqlite = new DatabaseSync(walDbPath);
    try {
      sqlite.exec('PRAGMA journal_mode = WAL;');
      sqlite.exec(`
        CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, full_name TEXT NOT NULL, role_title TEXT NOT NULL, password_hash TEXT NOT NULL, is_demo INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE companies (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, name TEXT NOT NULL, slug TEXT NOT NULL, sector TEXT NOT NULL, currency TEXT NOT NULL, support_email TEXT NOT NULL, support_phone TEXT NOT NULL, ticket_prefix TEXT NOT NULL, plan TEXT NOT NULL, plan_status TEXT NOT NULL, next_billing_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE company_members (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, member_name TEXT NOT NULL, member_email TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE company_invites (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, full_name TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL, invited_by_user_id TEXT, accepted_at TEXT, expires_at TEXT, created_at TEXT NOT NULL);
        CREATE TABLE clients (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, full_name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT NOT NULL, organization TEXT NOT NULL, preferred_channel TEXT NOT NULL, status TEXT NOT NULL, notes TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE conversations (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, client_id TEXT NOT NULL, assigned_user_id TEXT, channel TEXT NOT NULL, subject TEXT NOT NULL, status TEXT NOT NULL, priority TEXT NOT NULL, unread_count INTEGER NOT NULL, last_message_preview TEXT NOT NULL, last_message_at TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE messages (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, conversation_id TEXT NOT NULL, sender_type TEXT NOT NULL, sender_name TEXT NOT NULL, sender_user_id TEXT, message_type TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE tickets (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, reference TEXT NOT NULL, client_id TEXT NOT NULL, conversation_id TEXT, assigned_user_id TEXT, title TEXT NOT NULL, description TEXT NOT NULL, category TEXT NOT NULL, priority TEXT NOT NULL, status TEXT NOT NULL, resolution_note TEXT NOT NULL, due_date TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE saspay_transactions (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, user_id TEXT, reference TEXT NOT NULL UNIQUE, provider_tx_id TEXT NOT NULL, checkout_session_id TEXT NOT NULL, saspay_tx_id TEXT NOT NULL, checkout_url TEXT NOT NULL, tx_type TEXT NOT NULL, client_id TEXT, conversation_id TEXT, plan_id TEXT NOT NULL, description TEXT NOT NULL, amount INTEGER NOT NULL, currency TEXT NOT NULL, country TEXT NOT NULL, payment_method TEXT NOT NULL, operator_label TEXT NOT NULL, ussd_code TEXT NOT NULL, customer_phone TEXT NOT NULL, customer_email TEXT NOT NULL, status TEXT NOT NULL, mode TEXT NOT NULL, failure_reason TEXT NOT NULL, paid_at TEXT, subscription_start_at TEXT, subscription_end_at TEXT, last_status_check_at TEXT, raw_payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE subscriptions (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, user_id TEXT, plan_id TEXT NOT NULL, status TEXT NOT NULL, saspay_session_id TEXT NOT NULL, saspay_tx_id TEXT NOT NULL UNIQUE, reference TEXT NOT NULL, amount INTEGER NOT NULL, currency TEXT NOT NULL, paid_at TEXT NOT NULL, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE canned_responses (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, title TEXT NOT NULL, shortcut TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE activity_logs (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, actor_name TEXT NOT NULL, action_type TEXT NOT NULL, summary TEXT NOT NULL, created_at TEXT NOT NULL);
      `);
      const now = '2026-11-25T10:00:00.000Z';
      sqlite
        .prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run('usr_wal', 'wal@example.com', 'WAL User', 'Owner', 'salt:hash', 0, now, now);

      const dbBefore = crypto.createHash('sha256').update(fs.readFileSync(walDbPath)).digest('hex');
      const walExists = fs.existsSync(`${walDbPath}-wal`);
      const walBefore = walExists
        ? crypto.createHash('sha256').update(fs.readFileSync(`${walDbPath}-wal`)).digest('hex')
        : null;

      const walInspection = inspectSqliteDatabase(walDbPath);
      assert.equal(walInspection.tableCounts.users, 1);

      const dbAfter = crypto.createHash('sha256').update(fs.readFileSync(walDbPath)).digest('hex');
      assert.equal(dbAfter, dbBefore);
      if (walBefore !== null) {
        const walAfter = crypto
          .createHash('sha256')
          .update(fs.readFileSync(`${walDbPath}-wal`))
          .digest('hex');
        assert.equal(walAfter, walBefore);
      }
    } finally {
      sqlite.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('4. Prépare la migration complète (13 tables, totaux financiers, NULL due_date) et force verified=false si un orphelin existe', async () => {
    const tmpSqlite = path.join(
      os.tmpdir(),
      `replydesk_mig_fixture_${process.pid}_${Date.now()}.db`
    );
    const orphanSqlite = path.join(
      os.tmpdir(),
      `replydesk_mig_orphan_${process.pid}_${Date.now()}.db`
    );

    function createSchema(sqlite: DatabaseSync) {
      sqlite.exec(`
        CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, full_name TEXT NOT NULL, role_title TEXT NOT NULL, password_hash TEXT NOT NULL, is_demo INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE companies (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, name TEXT NOT NULL, slug TEXT NOT NULL, sector TEXT NOT NULL, currency TEXT NOT NULL, support_email TEXT NOT NULL, support_phone TEXT NOT NULL, ticket_prefix TEXT NOT NULL, plan TEXT NOT NULL, plan_status TEXT NOT NULL, next_billing_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE company_members (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, member_name TEXT NOT NULL, member_email TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE company_invites (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, full_name TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL, invited_by_user_id TEXT, accepted_at TEXT, expires_at TEXT, created_at TEXT NOT NULL);
        CREATE TABLE clients (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, full_name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT NOT NULL, organization TEXT NOT NULL, preferred_channel TEXT NOT NULL, status TEXT NOT NULL, notes TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE conversations (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, client_id TEXT NOT NULL, assigned_user_id TEXT, channel TEXT NOT NULL, subject TEXT NOT NULL, status TEXT NOT NULL, priority TEXT NOT NULL, unread_count INTEGER NOT NULL, last_message_preview TEXT NOT NULL, last_message_at TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE messages (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, conversation_id TEXT NOT NULL, sender_type TEXT NOT NULL, sender_name TEXT NOT NULL, sender_user_id TEXT, message_type TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE tickets (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, reference TEXT NOT NULL, client_id TEXT NOT NULL, conversation_id TEXT, assigned_user_id TEXT, title TEXT NOT NULL, description TEXT NOT NULL, category TEXT NOT NULL, priority TEXT NOT NULL, status TEXT NOT NULL, resolution_note TEXT NOT NULL, due_date TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE saspay_transactions (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, user_id TEXT, reference TEXT NOT NULL UNIQUE, provider_tx_id TEXT NOT NULL, checkout_session_id TEXT NOT NULL, saspay_tx_id TEXT NOT NULL, checkout_url TEXT NOT NULL, tx_type TEXT NOT NULL, client_id TEXT, conversation_id TEXT, plan_id TEXT NOT NULL, description TEXT NOT NULL, amount INTEGER NOT NULL, currency TEXT NOT NULL, country TEXT NOT NULL, payment_method TEXT NOT NULL, operator_label TEXT NOT NULL, ussd_code TEXT NOT NULL, customer_phone TEXT NOT NULL, customer_email TEXT NOT NULL, status TEXT NOT NULL, mode TEXT NOT NULL, failure_reason TEXT NOT NULL, paid_at TEXT, subscription_start_at TEXT, subscription_end_at TEXT, last_status_check_at TEXT, raw_payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE subscriptions (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, user_id TEXT, plan_id TEXT NOT NULL, status TEXT NOT NULL, saspay_session_id TEXT NOT NULL, saspay_tx_id TEXT NOT NULL UNIQUE, reference TEXT NOT NULL, amount INTEGER NOT NULL, currency TEXT NOT NULL, paid_at TEXT NOT NULL, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE canned_responses (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, title TEXT NOT NULL, shortcut TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE activity_logs (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, actor_name TEXT NOT NULL, action_type TEXT NOT NULL, summary TEXT NOT NULL, created_at TEXT NOT NULL);
      `);
    }

    const now = '2026-11-25T10:00:00.000Z';
    const sqlite = new DatabaseSync(tmpSqlite);
    try {
      createSchema(sqlite);
      sqlite
        .prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run('usr_1', 'Owner@Example.com', 'Owner One', 'CEO', 'salt:hash', 0, now, now);
      sqlite
        .prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)')
        .run('sess_1', 'usr_1', 'tok_hash_1', '2026-12-02T10:00:00.000Z', now);
      sqlite
        .prepare('INSERT INTO companies VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('cmp_1', 'usr_1', 'Acme', 'acme-1', 'SaaS', 'XAF', 'support@acme.cm', '', 'RD', 'pro', 'active', '2026-12-25T10:00:00.000Z', now, now);
      sqlite
        .prepare('INSERT INTO company_members VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run('mem_1', 'cmp_1', 'usr_1', 'owner', 'Owner One', 'owner@example.com', now);
      sqlite
        .prepare('INSERT INTO company_invites VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('inv_1', 'cmp_1', 'Agent Invite', 'Agent@Example.com', 'agent', 'pending', 'usr_1', null, '2026-12-02T10:00:00.000Z', now);
      sqlite
        .prepare('INSERT INTO clients VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('cli_1', 'cmp_1', 'Client Un', 'cli@example.com', '', 'Org', 'whatsapp', 'active', '', now, now);
      sqlite
        .prepare('INSERT INTO conversations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('conv_1', 'cmp_1', 'cli_1', 'usr_1', 'whatsapp', 'Aide', 'open', 'normal', 1, 'Salut', now, now);
      sqlite
        .prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('msg_1', 'cmp_1', 'conv_1', 'client', 'Client Un', null, 'reply', 'Salut', now);
      sqlite
        .prepare('INSERT INTO tickets VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('tkt_1', 'cmp_1', '#RD-1005', 'cli_1', 'conv_1', 'usr_1', 'Ticket 1', 'Desc', 'support', 'normal', 'new', '', null, now, now);
      sqlite
        .prepare('INSERT INTO saspay_transactions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('tx_1', 'cmp_1', 'usr_deleted', 'SP-1', 'sp_1', 'cs_1', 'tx_sp_1', 'https://saspay.me/c/1', 'subscription', null, null, 'pro', 'Pro', 15000, 'XOF', 'TG', 'card', 'Card', '3DS', '', 'owner@example.com', 'succeeded', 'sandbox', '', now, now, '2026-12-25T10:00:00.000Z', null, '{}', now, now);
      sqlite
        .prepare('INSERT INTO subscriptions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('sub_1', 'cmp_1', 'usr_1', 'pro', 'active', 'cs_1', 'tx_sp_1', 'SP-1', 15000, 'XOF', now, now, '2026-12-25T10:00:00.000Z', now, now);
      sqlite
        .prepare('INSERT INTO canned_responses VALUES (?, ?, ?, ?, ?, ?)')
        .run('tpl_1', 'cmp_1', 'Bonjour', '/bonjour', 'Bonjour !', now);
      sqlite
        .prepare('INSERT INTO activity_logs VALUES (?, ?, ?, ?, ?, ?)')
        .run('act_1', 'cmp_1', 'Owner One', 'company_created', 'Créée', now);
    } finally {
      sqlite.close();
    }

    const orphanDb = new DatabaseSync(orphanSqlite);
    try {
      createSchema(orphanDb);
      orphanDb
        .prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run('usr_ok', 'clean@example.com', 'Owner', 'CEO', 'salt:hash', 0, now, now);
      // Entreprise, client, conversation, ticket et session orphelins -> verified doit être FALSE
      orphanDb
        .prepare('INSERT INTO companies VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('cmp_orphan', 'usr_missing', 'Orphan Co', 'orphan-co', 'SaaS', 'XOF', '', '', 'OR', 'starter', 'active', null, now, now);
      orphanDb
        .prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)')
        .run('sess_orphan', 'usr_missing', 'tok_orphan', '2026-12-02T10:00:00.000Z', now);
      orphanDb
        .prepare('INSERT INTO clients VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('cli_orphan', 'cmp_orphan', 'Client Orphan', 'cli.orphan@example.com', '', '', 'web', 'active', '', now, now);
      orphanDb
        .prepare('INSERT INTO conversations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('conv_orphan', 'cmp_orphan', 'cli_orphan', null, 'web', 'Orphan Conv', 'open', 'normal', 0, 'Hi', now, now);
      orphanDb
        .prepare('INSERT INTO tickets VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run('tkt_orphan', 'cmp_orphan', '#OR-1001', 'cli_orphan', 'conv_orphan', null, 'Orphan Ticket', 'Desc', 'support', 'normal', 'new', '', null, now, now);
    } finally {
      orphanDb.close();
    }

    try {
      const inspection = inspectSqliteDatabase(tmpSqlite);
      assert.equal(inspection.totalRows, 13);
      assert.equal(inspection.skippedOrphanCounts.sessions, 0);
      assert.equal(inspection.rowsByTable.users[0][1], 'owner@example.com');
      assert.equal(inspection.rowsByTable.users[0][5], false);
      assert.equal(inspection.rowsByTable.tickets[0][12], null);
      assert.equal(inspection.rowsByTable.saspay_transactions[0][2], null);
      assert.equal(inspection.financialTotals.saspaySucceededAmount, 15000);
      assert.equal(inspection.financialTotals.subscriptionsTotalAmount, 15000);

      const dryReport = await migrateSqliteToPostgres({ sqlitePath: tmpSqlite, dryRun: true });
      assert.equal(dryReport.dryRun, true);
      assert.equal(dryReport.verified, true);
      assert.equal(dryReport.totalSourceRows, 13);
      assert.equal(dryReport.sourceFinancialTotals.saspaySucceededAmount, 15000);
      assert.equal(dryReport.targetCounts, null);

      const orphanDry = await migrateSqliteToPostgres({ sqlitePath: orphanSqlite, dryRun: true });
      assert.equal(orphanDry.skippedOrphanCounts.companies, 1);
      assert.equal(orphanDry.skippedOrphanCounts.sessions, 1);
      assert.equal(orphanDry.skippedOrphanCounts.clients, 1);
      assert.equal(orphanDry.skippedOrphanCounts.conversations, 1);
      assert.equal(orphanDry.skippedOrphanCounts.tickets, 1);
      assert.equal(orphanDry.verified, false);
    } finally {
      if (fs.existsSync(tmpSqlite)) fs.unlinkSync(tmpSqlite);
      if (fs.existsSync(orphanSqlite)) fs.unlinkSync(orphanSqlite);
    }
  });

  it('5. Exécute migrations concurrentes + migrateSqliteToPostgres() réel + réexécution idempotente [PostgreSQL]', async (t) => {
    if (!isPostgresConfigured()) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }
    const check = await checkPostgresConnection();
    if (!check.ok) {
      t.skip('Serveur PostgreSQL / Cloud SQL non disponible dans cet environnement');
      return;
    }

    const [m1, m2] = await Promise.all([runPostgresMigrations(), runPostgresMigrations()]);
    assert.ok(Array.isArray(m1.applied) && Array.isArray(m1.skipped));
    assert.ok(Array.isArray(m2.applied) && Array.isArray(m2.skipped));

    const third = await runPostgresMigrations();
    assert.equal(third.applied.length, 0);
    assert.ok(third.skipped.includes('001_initial_schema.sql'));
    assert.ok(third.skipped.includes('002_production_hardening.sql'));

    // Réelle migration SQLite -> PostgreSQL avec fixture isolée
    const suffix = crypto.randomBytes(4).toString('hex');
    const sqlitePath = path.join(os.tmpdir(), `replydesk_real_pg_${suffix}.db`);
    const now = '2026-11-25T10:30:00.000Z';
    const userId = `usr_pgmig_${suffix}`;
    const companyId = `cmp_pgmig_${suffix}`;

    const sqlite = new DatabaseSync(sqlitePath);
    try {
      sqlite.exec(`
        CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, full_name TEXT NOT NULL, role_title TEXT NOT NULL, password_hash TEXT NOT NULL, is_demo INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE companies (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, name TEXT NOT NULL, slug TEXT NOT NULL, sector TEXT NOT NULL, currency TEXT NOT NULL, support_email TEXT NOT NULL, support_phone TEXT NOT NULL, ticket_prefix TEXT NOT NULL, plan TEXT NOT NULL, plan_status TEXT NOT NULL, next_billing_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE company_members (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, member_name TEXT NOT NULL, member_email TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE company_invites (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, full_name TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL, invited_by_user_id TEXT, accepted_at TEXT, expires_at TEXT, created_at TEXT NOT NULL);
        CREATE TABLE clients (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, full_name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT NOT NULL, organization TEXT NOT NULL, preferred_channel TEXT NOT NULL, status TEXT NOT NULL, notes TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE conversations (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, client_id TEXT NOT NULL, assigned_user_id TEXT, channel TEXT NOT NULL, subject TEXT NOT NULL, status TEXT NOT NULL, priority TEXT NOT NULL, unread_count INTEGER NOT NULL, last_message_preview TEXT NOT NULL, last_message_at TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE messages (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, conversation_id TEXT NOT NULL, sender_type TEXT NOT NULL, sender_name TEXT NOT NULL, sender_user_id TEXT, message_type TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE tickets (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, reference TEXT NOT NULL, client_id TEXT NOT NULL, conversation_id TEXT, assigned_user_id TEXT, title TEXT NOT NULL, description TEXT NOT NULL, category TEXT NOT NULL, priority TEXT NOT NULL, status TEXT NOT NULL, resolution_note TEXT NOT NULL, due_date TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE saspay_transactions (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, user_id TEXT, reference TEXT NOT NULL UNIQUE, provider_tx_id TEXT NOT NULL, checkout_session_id TEXT NOT NULL, saspay_tx_id TEXT NOT NULL, checkout_url TEXT NOT NULL, tx_type TEXT NOT NULL, client_id TEXT, conversation_id TEXT, plan_id TEXT NOT NULL, description TEXT NOT NULL, amount INTEGER NOT NULL, currency TEXT NOT NULL, country TEXT NOT NULL, payment_method TEXT NOT NULL, operator_label TEXT NOT NULL, ussd_code TEXT NOT NULL, customer_phone TEXT NOT NULL, customer_email TEXT NOT NULL, status TEXT NOT NULL, mode TEXT NOT NULL, failure_reason TEXT NOT NULL, paid_at TEXT, subscription_start_at TEXT, subscription_end_at TEXT, last_status_check_at TEXT, raw_payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE subscriptions (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, user_id TEXT, plan_id TEXT NOT NULL, status TEXT NOT NULL, saspay_session_id TEXT NOT NULL, saspay_tx_id TEXT NOT NULL UNIQUE, reference TEXT NOT NULL, amount INTEGER NOT NULL, currency TEXT NOT NULL, paid_at TEXT NOT NULL, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE canned_responses (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, title TEXT NOT NULL, shortcut TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE activity_logs (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, actor_name TEXT NOT NULL, action_type TEXT NOT NULL, summary TEXT NOT NULL, created_at TEXT NOT NULL);
      `);
      sqlite
        .prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(userId, `mig.${suffix}@replydesk.test`, 'Mig Owner', 'CEO', 'salt:hash', 0, now, now);
      sqlite
        .prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?)')
        .run(`sess_pgmig_${suffix}`, userId, `tokhash_pgmig_${suffix}`, '2026-12-10T10:00:00.000Z', now);
      sqlite
        .prepare('INSERT INTO companies VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(companyId, userId, 'PG Mig Co', `pg-mig-${suffix}`, 'SaaS', 'XOF', 'support@pgmig.test', '', 'PM', 'pro', 'active', '2026-12-25T10:00:00.000Z', now, now);
      sqlite
        .prepare('INSERT INTO company_members VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(`mem_pgmig_${suffix}`, companyId, userId, 'owner', 'Mig Owner', `mig.${suffix}@replydesk.test`, now);
      sqlite
        .prepare('INSERT INTO company_invites VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(`inv_pgmig_${suffix}`, companyId, 'Agent Mig', `agent.${suffix}@replydesk.test`, 'agent', 'pending', userId, null, '2026-12-10T10:00:00.000Z', now);
      sqlite
        .prepare('INSERT INTO clients VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(`cli_pgmig_${suffix}`, companyId, 'Client Mig', `client.${suffix}@replydesk.test`, '', 'Acme', 'whatsapp', 'active', '', now, now);
      sqlite
        .prepare('INSERT INTO conversations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(`conv_pgmig_${suffix}`, companyId, `cli_pgmig_${suffix}`, userId, 'whatsapp', 'Sujet PG', 'open', 'normal', 1, 'Salut PG', now, now);
      sqlite
        .prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(`msg_pgmig_${suffix}`, companyId, `conv_pgmig_${suffix}`, 'client', 'Client Mig', null, 'reply', 'Salut PG', now);
      sqlite
        .prepare('INSERT INTO tickets VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(`tkt_pgmig_${suffix}`, companyId, `#PM-1007`, `cli_pgmig_${suffix}`, `conv_pgmig_${suffix}`, userId, 'Ticket PG', 'Desc', 'support', 'normal', 'new', '', null, now, now);
      sqlite
        .prepare('INSERT INTO saspay_transactions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(`tx_pgmig_ok_${suffix}`, companyId, userId, `SP-MIG-OK-${suffix}`, `p_${suffix}`, `cs_ok_${suffix}`, `sp_tx_ok_${suffix}`, `https://saspay.me/c/ok_${suffix}`, 'subscription', null, null, 'pro', 'Pro', 15000, 'XOF', 'TG', 'card', 'Card', '3DS', '', `mig.${suffix}@replydesk.test`, 'succeeded', 'sandbox', '', now, now, '2026-12-25T10:00:00.000Z', null, '{}', now, now);
      sqlite
        .prepare('INSERT INTO saspay_transactions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(`tx_pgmig_pend_${suffix}`, companyId, userId, `SP-MIG-P-${suffix}`, `p2_${suffix}`, `cs_pend_${suffix}`, '', `https://saspay.me/c/p_${suffix}`, 'client_payment', `cli_pgmig_${suffix}`, `conv_pgmig_${suffix}`, '', 'Facture client', 45000, 'XOF', 'TG', 'wave', 'Wave', 'App', '', `client.${suffix}@replydesk.test`, 'pending', 'sandbox', '', null, null, null, null, '{}', now, now);
      sqlite
        .prepare('INSERT INTO subscriptions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(`sub_pgmig_${suffix}`, companyId, userId, 'pro', 'active', `cs_ok_${suffix}`, `sp_tx_ok_${suffix}`, `SP-MIG-OK-${suffix}`, 15000, 'XOF', now, now, '2026-12-25T10:00:00.000Z', now, now);
      sqlite
        .prepare('INSERT INTO canned_responses VALUES (?, ?, ?, ?, ?, ?)')
        .run(`tpl_pgmig_${suffix}`, companyId, 'Bienvenue', '/hi', 'Bienvenue PG !', now);
      sqlite
        .prepare('INSERT INTO activity_logs VALUES (?, ?, ?, ?, ?, ?)')
        .run(`act_pgmig_${suffix}`, companyId, 'Mig Owner', 'company_created', 'Migration PG', now);
    } finally {
      sqlite.close();
    }

    const adminPool = createPool({ useAdminCredentials: true });
    try {
      // 1ère exécution : insertion complète des 14 lignes
      const firstRun = await migrateSqliteToPostgres({
        sqlitePath,
        applyMigrations: true,
        pool: adminPool,
      });
      assert.equal(firstRun.verified, true);
      assert.equal(firstRun.insertedCounts.users, 1);
      assert.equal(firstRun.insertedCounts.companies, 1);
      assert.equal(firstRun.insertedCounts.tickets, 1);
      assert.equal(firstRun.insertedCounts.saspay_transactions, 2);
      assert.equal(firstRun.insertedCounts.subscriptions, 1);
      assert.equal(firstRun.targetMigratedCounts?.saspay_transactions, 2);
      assert.equal(firstRun.targetFinancialTotals?.saspayTotalAmount, 60000);
      assert.equal(firstRun.targetFinancialTotals?.saspaySucceededAmount, 15000);
      assert.equal(firstRun.targetFinancialTotals?.subscriptionsTotalAmount, 15000);

      // Vérifie ticket_seq (>= 7 car #PM-1007) et due_date NULL préservé dans PostgreSQL
      const pgCompany = await adminPool.query<{ ticket_seq: number }>(
        'SELECT ticket_seq FROM companies WHERE id = $1',
        [companyId]
      );
      assert.ok((pgCompany.rows[0]?.ticket_seq ?? 0) >= 7);

      const pgTicket = await adminPool.query<{ due_date: string | null }>(
        'SELECT due_date FROM tickets WHERE id = $1',
        [`tkt_pgmig_${suffix}`]
      );
      assert.equal(pgTicket.rows[0]?.due_date, null);

      // 2ème exécution : idempotence complète sans doublon ni conflit secondaire
      const secondRun = await migrateSqliteToPostgres({
        sqlitePath,
        applyMigrations: false,
        pool: adminPool,
      });
      assert.equal(secondRun.verified, true);
      for (const table of MIGRATION_TABLE_ORDER) {
        assert.equal(secondRun.insertedCounts[table], 0, `${table} ne doit pas réinsérer`);
        assert.equal(
          secondRun.secondaryConflictCounts[table],
          0,
          `${table} ne doit avoir aucun conflit secondaire`
        );
      }
      assert.equal(secondRun.idempotentSkippedCounts.users, 1);
      assert.equal(secondRun.idempotentSkippedCounts.saspay_transactions, 2);
      assert.equal(secondRun.targetFinancialTotals?.saspayTotalAmount, 60000);
    } finally {
      await adminPool.query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
      await adminPool.end().catch(() => {});
      if (fs.existsSync(sqlitePath)) fs.unlinkSync(sqlitePath);
    }
  });

  it('6. Détecte collisions LOWER(email), pertes de transactions pending, conflits secondaires et vérifie ticket_seq', async () => {
    function createEmptySchemaDb(dbPath: string): DatabaseSync {
      const s = new DatabaseSync(dbPath);
      s.exec(`
        CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, full_name TEXT NOT NULL, role_title TEXT NOT NULL, password_hash TEXT NOT NULL, is_demo INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, expires_at TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE companies (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, name TEXT NOT NULL, slug TEXT NOT NULL, sector TEXT NOT NULL, currency TEXT NOT NULL, support_email TEXT NOT NULL, support_phone TEXT NOT NULL, ticket_prefix TEXT NOT NULL, plan TEXT NOT NULL, plan_status TEXT NOT NULL, next_billing_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE company_members (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, member_name TEXT NOT NULL, member_email TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE company_invites (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, full_name TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL, invited_by_user_id TEXT, accepted_at TEXT, expires_at TEXT, created_at TEXT NOT NULL);
        CREATE TABLE clients (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, full_name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT NOT NULL, organization TEXT NOT NULL, preferred_channel TEXT NOT NULL, status TEXT NOT NULL, notes TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE conversations (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, client_id TEXT NOT NULL, assigned_user_id TEXT, channel TEXT NOT NULL, subject TEXT NOT NULL, status TEXT NOT NULL, priority TEXT NOT NULL, unread_count INTEGER NOT NULL, last_message_preview TEXT NOT NULL, last_message_at TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE messages (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, conversation_id TEXT NOT NULL, sender_type TEXT NOT NULL, sender_name TEXT NOT NULL, sender_user_id TEXT, message_type TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE tickets (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, reference TEXT NOT NULL, client_id TEXT NOT NULL, conversation_id TEXT, assigned_user_id TEXT, title TEXT NOT NULL, description TEXT NOT NULL, category TEXT NOT NULL, priority TEXT NOT NULL, status TEXT NOT NULL, resolution_note TEXT NOT NULL, due_date TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE saspay_transactions (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, user_id TEXT, reference TEXT NOT NULL UNIQUE, provider_tx_id TEXT NOT NULL, checkout_session_id TEXT NOT NULL, saspay_tx_id TEXT NOT NULL, checkout_url TEXT NOT NULL, tx_type TEXT NOT NULL, client_id TEXT, conversation_id TEXT, plan_id TEXT NOT NULL, description TEXT NOT NULL, amount INTEGER NOT NULL, currency TEXT NOT NULL, country TEXT NOT NULL, payment_method TEXT NOT NULL, operator_label TEXT NOT NULL, ussd_code TEXT NOT NULL, customer_phone TEXT NOT NULL, customer_email TEXT NOT NULL, status TEXT NOT NULL, mode TEXT NOT NULL, failure_reason TEXT NOT NULL, paid_at TEXT, subscription_start_at TEXT, subscription_end_at TEXT, last_status_check_at TEXT, raw_payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE subscriptions (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, user_id TEXT, plan_id TEXT NOT NULL, status TEXT NOT NULL, saspay_session_id TEXT NOT NULL, saspay_tx_id TEXT NOT NULL UNIQUE, reference TEXT NOT NULL, amount INTEGER NOT NULL, currency TEXT NOT NULL, paid_at TEXT NOT NULL, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE canned_responses (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, title TEXT NOT NULL, shortcut TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE activity_logs (id TEXT PRIMARY KEY, company_id TEXT NOT NULL, actor_name TEXT NOT NULL, action_type TEXT NOT NULL, summary TEXT NOT NULL, created_at TEXT NOT NULL);
      `);
      return s;
    }

    const now = '2026-11-25T10:00:00.000Z';

    // 6a. Collision LOWER(email) + perte d'une transaction SasPay pending (orpheline) -> verified: false
    const collisionDb = path.join(os.tmpdir(), `rd_mig_col_${process.pid}_${Date.now()}.db`);
    const s1 = createEmptySchemaDb(collisionDb);
    try {
      s1.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('u1', 'Owner@Example.com', 'One', 'CEO', 'h', 0, now, now);
      s1.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('u2', 'owner@example.com', 'Two', 'Ops', 'h', 0, now, now);
      s1.prepare('INSERT INTO companies VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run('c1', 'u1', 'Co', 'co-1', 'SaaS', 'XOF', '', '', 'CUSTOM', 'starter', 'active', null, now, now);
      // Transaction pending orpheline (company_id inexistant) -> ne doit jamais retourner verified: true !
      s1.prepare('INSERT INTO saspay_transactions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        'tx_pending_orphan', 'cmp_missing', 'u1', 'SP-PEND-1', 'p1', 'cs_p1', '', 'https://saspay.me/p/1', 'subscription', null, null, 'pro', 'Pro', 15000, 'XOF', 'TG', 'card', 'Card', '3DS', '', 'owner@example.com', 'pending', 'sandbox', '', null, null, null, null, '{}', now, now
      );
    } finally {
      s1.close();
    }

    try {
      const repCol = await migrateSqliteToPostgres({ sqlitePath: collisionDb, dryRun: true });
      assert.equal(repCol.emailCollisions.length, 1);
      assert.equal(repCol.emailCollisions[0], 'owner@example.com');
      assert.equal(repCol.rawSourceFinancialTotals.saspayTotalAmount, 15000);
      assert.equal(repCol.sourceFinancialTotals.saspayTotalAmount, 0);
      assert.equal(repCol.verified, false);
    } finally {
      if (fs.existsSync(collisionDb)) fs.unlinkSync(collisionDb);
    }

    // 6b. Conflit de contrainte secondaire vs réexécution idempotente & perte de transaction pending dans PG (via Pool factice)
    const normalDb = path.join(os.tmpdir(), `rd_mig_sec_${process.pid}_${Date.now()}.db`);
    const s2 = createEmptySchemaDb(normalDb);
    try {
      s2.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('u1', 'unique@example.com', 'Owner', 'CEO', 'h', 0, now, now);
      s2.prepare('INSERT INTO companies VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run('c1', 'u1', 'Co', 'co-1', 'SaaS', 'XOF', '', '', 'CUSTOM', 'starter', 'active', null, now, now);
      s2.prepare('INSERT INTO clients VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run('cl1', 'c1', 'Cli', 'c@e.com', '', '', 'whatsapp', 'active', '', now, now);
      s2.prepare('INSERT INTO tickets VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run('tk1', 'c1', '#CUSTOM-1012', 'cl1', null, 'u1', 'T1', 'D', 'support', 'normal', 'new', '', null, now, now);
      s2.prepare('INSERT INTO saspay_transactions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        'tx_pend_1', 'c1', 'u1', 'SP-PEND-2', 'p2', 'cs_p2', '', 'https://saspay.me/p/2', 'subscription', null, null, 'pro', 'Pro', 15000, 'XOF', 'TG', 'card', 'Card', '3DS', '', 'unique@example.com', 'pending', 'sandbox', '', null, null, null, null, '{}', now, now
      );
    } finally {
      s2.close();
    }

    const createMockPool = (opts: {
      secondaryConflictOnUsers?: boolean;
      dropPendingTx?: boolean;
      idempotentRerun?: boolean;
    }) => {
      const executedQueries: string[] = [];
      const handleQuery = async (sql: string) => {
        executedQueries.push(sql);
        if (sql.includes('information_schema.tables')) {
          return { rows: EXPECTED_TABLES.map((t) => ({ table_name: t })), rowCount: EXPECTED_TABLES.length };
        }
        if (/^INSERT INTO /i.test(sql)) {
          if (opts.secondaryConflictOnUsers && sql.includes('INSERT INTO users ')) {
            return { rows: [], rowCount: 0 };
          }
          if (opts.idempotentRerun) {
            return { rows: [], rowCount: 0 };
          }
          if (opts.dropPendingTx && sql.includes('INSERT INTO saspay_transactions ')) {
            return { rows: [], rowCount: 0 };
          }
          return { rows: [], rowCount: 1 };
        }
        if (/^SELECT 1 FROM /i.test(sql)) {
          if (opts.idempotentRerun) {
            return { rows: [{ '?column?': 1 }], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        }
        if (sql.includes('FROM saspay_transactions') && sql.includes('SUM(amount)')) {
          return {
            rows: [{ total_amount: opts.dropPendingTx ? 0 : 15000, succeeded_amount: 0 }],
            rowCount: 1,
          };
        }
        if (sql.includes('FROM subscriptions') && sql.includes('SUM(amount)')) {
          return { rows: [{ total_amount: 0 }], rowCount: 1 };
        }
        if (sql.includes('WHERE id = ANY')) {
          const tableMatch = /FROM (\w+) WHERE id = ANY/i.exec(sql);
          const tbl = tableMatch?.[1] || '';
          if (opts.secondaryConflictOnUsers && tbl === 'users') {
            return { rows: [{ c: 0 }], rowCount: 1 };
          }
          if (opts.dropPendingTx && tbl === 'saspay_transactions') {
            return { rows: [{ c: 0 }], rowCount: 1 };
          }
          return { rows: [{ c: 1 }], rowCount: 1 };
        }
        if (sql.includes('SELECT COUNT(*)::int AS c FROM')) {
          return { rows: [{ c: 1 }], rowCount: 1 };
        }
        return { rows: [], rowCount: 1 };
      };
      const fakePool = {
        query: handleQuery,
        connect: async () => ({
          query: handleQuery,
          release: () => {},
        }),
      } as unknown as import('pg').Pool;
      return { fakePool, executedQueries };
    };

    try {
      // Scénario 1 : conflit sur contrainte secondaire -> secondaryConflictCounts.users === 1 & verified === false
      const secMock = createMockPool({ secondaryConflictOnUsers: true });
      const secReport = await migrateSqliteToPostgres({
        sqlitePath: normalDb,
        applyMigrations: false,
        pool: secMock.fakePool,
      });
      assert.equal(secReport.secondaryConflictCounts.users, 1);
      assert.equal(secReport.idempotentSkippedCounts.users, 0);
      assert.equal(secReport.verified, false);
      assert.ok(secMock.executedQueries.some((q) => q.includes('SET ticket_seq = GREATEST')));
      assert.ok(secMock.executedQueries.some((q) => q.includes("substring(t.reference FROM '-([0-9]+)$')")));

      // Scénario 2 : perte d'une transaction pending -> verified === false & écart saspayTotalAmount détecté
      const pendMock = createMockPool({ dropPendingTx: true });
      const pendReport = await migrateSqliteToPostgres({
        sqlitePath: normalDb,
        applyMigrations: false,
        pool: pendMock.fakePool,
      });
      assert.equal(pendReport.rawSourceFinancialTotals.saspayTotalAmount, 15000);
      assert.equal(pendReport.targetFinancialTotals?.saspayTotalAmount, 0);
      assert.equal(pendReport.verified, false);

      // Scénario 3 : réexécution idempotente sur mêmes IDs -> idempotentSkippedCounts > 0 & verified === true
      const idemMock = createMockPool({ idempotentRerun: true });
      const idemReport = await migrateSqliteToPostgres({
        sqlitePath: normalDb,
        applyMigrations: false,
        pool: idemMock.fakePool,
      });
      assert.equal(idemReport.idempotentSkippedCounts.users, 1);
      assert.equal(idemReport.secondaryConflictCounts.users, 0);
      assert.equal(idemReport.verified, true);
    } finally {
      if (fs.existsSync(normalDb)) fs.unlinkSync(normalDb);
    }
  });
});

