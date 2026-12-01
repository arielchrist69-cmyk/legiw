import 'dotenv/config';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Pool } from 'pg';
import { createPool } from '../server/db.ts';
import { runPostgresMigrations, verifyPostgresSchemaTables } from '../server/migrate.ts';

export const MIGRATION_TABLE_ORDER = [
  'users',
  'sessions',
  'companies',
  'company_members',
  'company_invites',
  'clients',
  'conversations',
  'messages',
  'tickets',
  'saspay_transactions',
  'subscriptions',
  'canned_responses',
  'activity_logs',
] as const;

export type MigrationTableName = (typeof MIGRATION_TABLE_ORDER)[number];

interface TableColumnSpec {
  columns: readonly string[];
  transformRow: (row: Record<string, unknown>, context: MigrationContext) => unknown[];
}

interface MigrationContext {
  userIds: Set<string>;
  companyIds: Set<string>;
  clientIds: Set<string>;
  conversationIds: Set<string>;
  warnings: string[];
}

function asIsoOrNull(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString();
}

function asRequiredIso(value: unknown): string {
  return asIsoOrNull(value) || new Date().toISOString();
}

function asStr(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : value == null ? fallback : String(value);
}

function asNullableFk(
  value: unknown,
  validSet: Set<string>,
  label: string,
  rowId: string,
  warnings: string[]
): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  if (!validSet.has(value)) {
    warnings.push(`${label} introuvable (${value}) sur enregistrement ${rowId} -> mis à NULL.`);
    return null;
  }
  return value;
}

function hasValidMandatoryFk(value: unknown, validSet: Set<string>): boolean {
  return typeof value === 'string' && value.trim().length > 0 && validSet.has(value);
}

const TABLE_SPECS: Record<MigrationTableName, TableColumnSpec> = {
  users: {
    columns: [
      'id',
      'email',
      'full_name',
      'role_title',
      'password_hash',
      'is_demo',
      'created_at',
      'updated_at',
    ],
    transformRow: (r) => [
      asStr(r.id),
      asStr(r.email).toLowerCase(),
      asStr(r.full_name),
      asStr(r.role_title, 'Responsable Support'),
      asStr(r.password_hash),
      Boolean(r.is_demo),
      asRequiredIso(r.created_at),
      asRequiredIso(r.updated_at || r.created_at),
    ],
  },
  sessions: {
    columns: ['id', 'user_id', 'token_hash', 'expires_at', 'created_at'],
    transformRow: (r) => [
      asStr(r.id),
      asStr(r.user_id),
      asStr(r.token_hash),
      asRequiredIso(r.expires_at),
      asRequiredIso(r.created_at),
    ],
  },
  companies: {
    columns: [
      'id',
      'owner_id',
      'name',
      'slug',
      'sector',
      'currency',
      'support_email',
      'support_phone',
      'ticket_prefix',
      'plan',
      'plan_status',
      'next_billing_at',
      'created_at',
      'updated_at',
    ],
    transformRow: (r) => [
      asStr(r.id),
      asStr(r.owner_id),
      asStr(r.name),
      asStr(r.slug),
      asStr(r.sector, 'Services & E-commerce'),
      asStr(r.currency, 'XAF'),
      asStr(r.support_email),
      asStr(r.support_phone),
      asStr(r.ticket_prefix, 'RD'),
      asStr(r.plan, 'starter'),
      asStr(r.plan_status, 'active'),
      asIsoOrNull(r.next_billing_at),
      asRequiredIso(r.created_at),
      asRequiredIso(r.updated_at || r.created_at),
    ],
  },
  company_members: {
    columns: ['id', 'company_id', 'user_id', 'role', 'member_name', 'member_email', 'created_at'],
    transformRow: (r) => {
      const role = r.role === 'owner' || r.role === 'admin' || r.role === 'agent' ? r.role : 'agent';
      return [
        asStr(r.id),
        asStr(r.company_id),
        asStr(r.user_id),
        role,
        asStr(r.member_name),
        asStr(r.member_email),
        asRequiredIso(r.created_at),
      ];
    },
  },
  company_invites: {
    columns: [
      'id',
      'company_id',
      'full_name',
      'email',
      'role',
      'status',
      'invited_by_user_id',
      'accepted_at',
      'expires_at',
      'created_at',
    ],
    transformRow: (r, ctx) => {
      const role = r.role === 'admin' ? 'admin' : 'agent';
      const allowedStatuses = ['pending', 'accepted', 'declined', 'revoked', 'expired'];
      const status =
        typeof r.status === 'string' && allowedStatuses.includes(r.status) ? r.status : 'pending';
      return [
        asStr(r.id),
        asStr(r.company_id),
        asStr(r.full_name),
        asStr(r.email).toLowerCase(),
        role,
        status,
        asNullableFk(r.invited_by_user_id, ctx.userIds, 'invited_by_user_id', asStr(r.id), ctx.warnings),
        asIsoOrNull(r.accepted_at),
        asIsoOrNull(r.expires_at),
        asRequiredIso(r.created_at),
      ];
    },
  },
  clients: {
    columns: [
      'id',
      'company_id',
      'full_name',
      'email',
      'phone',
      'organization',
      'preferred_channel',
      'status',
      'notes',
      'created_at',
      'updated_at',
    ],
    transformRow: (r) => [
      asStr(r.id),
      asStr(r.company_id),
      asStr(r.full_name),
      asStr(r.email),
      asStr(r.phone),
      asStr(r.organization),
      asStr(r.preferred_channel, 'whatsapp'),
      asStr(r.status, 'active'),
      asStr(r.notes),
      asRequiredIso(r.created_at),
      asRequiredIso(r.updated_at || r.created_at),
    ],
  },
  conversations: {
    columns: [
      'id',
      'company_id',
      'client_id',
      'assigned_user_id',
      'channel',
      'subject',
      'status',
      'priority',
      'unread_count',
      'last_message_preview',
      'last_message_at',
      'created_at',
    ],
    transformRow: (r, ctx) => [
      asStr(r.id),
      asStr(r.company_id),
      asStr(r.client_id),
      asNullableFk(r.assigned_user_id, ctx.userIds, 'conversations.assigned_user_id', asStr(r.id), ctx.warnings),
      asStr(r.channel, 'whatsapp'),
      asStr(r.subject),
      asStr(r.status, 'open'),
      asStr(r.priority, 'normal'),
      Number(r.unread_count ?? 0),
      asStr(r.last_message_preview),
      asRequiredIso(r.last_message_at || r.created_at),
      asRequiredIso(r.created_at),
    ],
  },
  messages: {
    columns: [
      'id',
      'company_id',
      'conversation_id',
      'sender_type',
      'sender_name',
      'sender_user_id',
      'message_type',
      'body',
      'created_at',
    ],
    transformRow: (r, ctx) => [
      asStr(r.id),
      asStr(r.company_id),
      asStr(r.conversation_id),
      asStr(r.sender_type, 'agent'),
      asStr(r.sender_name),
      asNullableFk(r.sender_user_id, ctx.userIds, 'messages.sender_user_id', asStr(r.id), ctx.warnings),
      asStr(r.message_type, 'reply'),
      asStr(r.body),
      asRequiredIso(r.created_at),
    ],
  },
  tickets: {
    columns: [
      'id',
      'company_id',
      'reference',
      'client_id',
      'conversation_id',
      'assigned_user_id',
      'title',
      'description',
      'category',
      'priority',
      'status',
      'resolution_note',
      'due_date',
      'created_at',
      'updated_at',
    ],
    transformRow: (r, ctx) => [
      asStr(r.id),
      asStr(r.company_id),
      asStr(r.reference),
      asStr(r.client_id),
      asNullableFk(r.conversation_id, ctx.conversationIds, 'tickets.conversation_id', asStr(r.id), ctx.warnings),
      asNullableFk(r.assigned_user_id, ctx.userIds, 'tickets.assigned_user_id', asStr(r.id), ctx.warnings),
      asStr(r.title),
      asStr(r.description),
      asStr(r.category, 'support'),
      asStr(r.priority, 'normal'),
      asStr(r.status, 'new'),
      asStr(r.resolution_note),
      r.due_date == null ? null : asStr(r.due_date),
      asRequiredIso(r.created_at),
      asRequiredIso(r.updated_at || r.created_at),
    ],
  },
  saspay_transactions: {
    columns: [
      'id',
      'company_id',
      'user_id',
      'reference',
      'provider_tx_id',
      'checkout_session_id',
      'saspay_tx_id',
      'checkout_url',
      'tx_type',
      'client_id',
      'conversation_id',
      'plan_id',
      'description',
      'amount',
      'currency',
      'country',
      'payment_method',
      'operator_label',
      'ussd_code',
      'customer_phone',
      'customer_email',
      'status',
      'mode',
      'failure_reason',
      'paid_at',
      'subscription_start_at',
      'subscription_end_at',
      'last_status_check_at',
      'raw_payload',
      'created_at',
      'updated_at',
    ],
    transformRow: (r, ctx) => [
      asStr(r.id),
      asStr(r.company_id),
      asNullableFk(r.user_id, ctx.userIds, 'saspay_transactions.user_id', asStr(r.id), ctx.warnings),
      asStr(r.reference),
      asStr(r.provider_tx_id),
      asStr(r.checkout_session_id),
      asStr(r.saspay_tx_id),
      asStr(r.checkout_url),
      asStr(r.tx_type, 'subscription'),
      asNullableFk(r.client_id, ctx.clientIds, 'saspay_transactions.client_id', asStr(r.id), ctx.warnings),
      asNullableFk(
        r.conversation_id,
        ctx.conversationIds,
        'saspay_transactions.conversation_id',
        asStr(r.id),
        ctx.warnings
      ),
      asStr(r.plan_id),
      asStr(r.description),
      Math.round(Number(r.amount ?? 0)),
      asStr(r.currency, 'XOF'),
      asStr(r.country, 'TG'),
      asStr(r.payment_method, 'card'),
      asStr(r.operator_label),
      asStr(r.ussd_code),
      asStr(r.customer_phone),
      asStr(r.customer_email),
      asStr(r.status, 'pending'),
      asStr(r.mode, 'sandbox'),
      asStr(r.failure_reason),
      asIsoOrNull(r.paid_at),
      asIsoOrNull(r.subscription_start_at),
      asIsoOrNull(r.subscription_end_at),
      asIsoOrNull(r.last_status_check_at),
      asStr(r.raw_payload),
      asRequiredIso(r.created_at),
      asRequiredIso(r.updated_at || r.created_at),
    ],
  },
  subscriptions: {
    columns: [
      'id',
      'company_id',
      'user_id',
      'plan_id',
      'status',
      'saspay_session_id',
      'saspay_tx_id',
      'reference',
      'amount',
      'currency',
      'paid_at',
      'starts_at',
      'ends_at',
      'created_at',
      'updated_at',
    ],
    transformRow: (r, ctx) => [
      asStr(r.id),
      asStr(r.company_id),
      asNullableFk(r.user_id, ctx.userIds, 'subscriptions.user_id', asStr(r.id), ctx.warnings),
      asStr(r.plan_id),
      asStr(r.status, 'active'),
      asStr(r.saspay_session_id),
      asStr(r.saspay_tx_id),
      asStr(r.reference),
      Math.round(Number(r.amount ?? 0)),
      asStr(r.currency, 'XOF'),
      asRequiredIso(r.paid_at),
      asRequiredIso(r.starts_at),
      asRequiredIso(r.ends_at),
      asRequiredIso(r.created_at),
      asRequiredIso(r.updated_at || r.created_at),
    ],
  },
  canned_responses: {
    columns: ['id', 'company_id', 'title', 'shortcut', 'body', 'created_at'],
    transformRow: (r) => [
      asStr(r.id),
      asStr(r.company_id),
      asStr(r.title),
      asStr(r.shortcut),
      asStr(r.body),
      asRequiredIso(r.created_at),
    ],
  },
  activity_logs: {
    columns: ['id', 'company_id', 'actor_name', 'action_type', 'summary', 'created_at'],
    transformRow: (r) => [
      asStr(r.id),
      asStr(r.company_id),
      asStr(r.actor_name),
      asStr(r.action_type),
      asStr(r.summary),
      asRequiredIso(r.created_at),
    ],
  },
};

export interface FinancialTotalsSummary {
  saspayTotalAmount: number;
  saspaySucceededAmount: number;
  subscriptionsTotalAmount: number;
}

export interface SqliteInspectionResult {
  sqlitePath: string;
  sqliteSnapshotMode: 'direct-ro' | 'wal-temp-copy-ro';
  tableCounts: Record<MigrationTableName, number>;
  validTableCounts: Record<MigrationTableName, number>;
  skippedOrphanCounts: Record<MigrationTableName, number>;
  emailCollisions: string[];
  rawFinancialTotals: FinancialTotalsSummary;
  financialTotals: FinancialTotalsSummary;
  totalRows: number;
  warnings: string[];
  rowsByTable: Record<MigrationTableName, Array<unknown[]>>;
}

export function resolveDefaultSqlitePath(): string {
  const configured =
    process.env.REPLYDESK_SQLITE_PATH?.trim() || process.env.REPLYDESK_DB_PATH?.trim();
  return configured
    ? path.resolve(configured)
    : path.join(path.resolve(process.cwd(), 'data'), 'replydesk.db');
}

function isRowForeignKeyValid(
  table: MigrationTableName,
  row: Record<string, unknown>,
  ctx: MigrationContext
): string | null {
  const rowId = asStr(row.id);
  switch (table) {
    case 'sessions':
      return hasValidMandatoryFk(row.user_id, ctx.userIds)
        ? null
        : `sessions(${rowId}) orphelin : user_id=${asStr(row.user_id)} introuvable.`;
    case 'companies':
      return hasValidMandatoryFk(row.owner_id, ctx.userIds)
        ? null
        : `companies(${rowId}) orphelin : owner_id=${asStr(row.owner_id)} introuvable.`;
    case 'company_members':
      if (!hasValidMandatoryFk(row.company_id, ctx.companyIds)) {
        return `company_members(${rowId}) orphelin : company_id=${asStr(row.company_id)} introuvable.`;
      }
      if (!hasValidMandatoryFk(row.user_id, ctx.userIds)) {
        return `company_members(${rowId}) orphelin : user_id=${asStr(row.user_id)} introuvable.`;
      }
      return null;
    case 'company_invites':
    case 'clients':
    case 'canned_responses':
    case 'activity_logs':
    case 'saspay_transactions':
    case 'subscriptions':
      return hasValidMandatoryFk(row.company_id, ctx.companyIds)
        ? null
        : `${table}(${rowId}) orphelin : company_id=${asStr(row.company_id)} introuvable.`;
    case 'conversations':
      if (!hasValidMandatoryFk(row.company_id, ctx.companyIds)) {
        return `conversations(${rowId}) orphelin : company_id=${asStr(row.company_id)} introuvable.`;
      }
      if (!hasValidMandatoryFk(row.client_id, ctx.clientIds)) {
        return `conversations(${rowId}) orphelin : client_id=${asStr(row.client_id)} introuvable.`;
      }
      return null;
    case 'messages':
      if (!hasValidMandatoryFk(row.company_id, ctx.companyIds)) {
        return `messages(${rowId}) orphelin : company_id=${asStr(row.company_id)} introuvable.`;
      }
      if (!hasValidMandatoryFk(row.conversation_id, ctx.conversationIds)) {
        return `messages(${rowId}) orphelin : conversation_id=${asStr(row.conversation_id)} introuvable.`;
      }
      return null;
    case 'tickets':
      if (!hasValidMandatoryFk(row.company_id, ctx.companyIds)) {
        return `tickets(${rowId}) orphelin : company_id=${asStr(row.company_id)} introuvable.`;
      }
      if (!hasValidMandatoryFk(row.client_id, ctx.clientIds)) {
        return `tickets(${rowId}) orphelin : client_id=${asStr(row.client_id)} introuvable.`;
      }
      return null;
    default:
      return null;
  }
}

export function inspectSqliteDatabase(sqlitePath = resolveDefaultSqlitePath()): SqliteInspectionResult {
  if (!fs.existsSync(sqlitePath)) {
    throw new Error(`Base SQLite source introuvable (lecture seule) : ${sqlitePath}`);
  }

  // If WAL/SHM sidecar files exist, snapshot them to a temporary directory and read the copy
  // so uncheckpointed WAL pages are reliably replayed WITHOUT EVER modifying the source SQLite files.
  const walPath = `${sqlitePath}-wal`;
  const shmPath = `${sqlitePath}-shm`;
  const hasWalSidecar = fs.existsSync(walPath) || fs.existsSync(shmPath);

  let tempSnapshotDir: string | null = null;
  let openTarget = sqlitePath;
  let openReadOnly = true;

  if (hasWalSidecar) {
    tempSnapshotDir = fs.mkdtempSync(path.join(os.tmpdir(), 'replydesk-sqlite-ro-'));
    const snapDb = path.join(tempSnapshotDir, 'snapshot.db');
    fs.copyFileSync(sqlitePath, snapDb);
    if (fs.existsSync(walPath)) {
      fs.copyFileSync(walPath, `${snapDb}-wal`);
    }
    if (fs.existsSync(shmPath)) {
      fs.copyFileSync(shmPath, `${snapDb}-shm`);
    }
    openTarget = snapDb;
    openReadOnly = false;
  }

  const sqlite = new DatabaseSync(openTarget, { readOnly: openReadOnly });
  try {
    if (!openReadOnly) {
      sqlite.exec('PRAGMA busy_timeout = 5000;');
    }
    const existingTables = new Set(
      (
        sqlite
          .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
          .all() as Array<{ name: string }>
      ).map((t) => t.name)
    );

    const rawByTable = {} as Record<MigrationTableName, Array<Record<string, unknown>>>;
    const tableCounts = {} as Record<MigrationTableName, number>;
    let totalRows = 0;

    for (const table of MIGRATION_TABLE_ORDER) {
      if (!existingTables.has(table)) {
        rawByTable[table] = [];
        tableCounts[table] = 0;
        continue;
      }
      const rows = sqlite.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>;
      rawByTable[table] = rows;
      tableCounts[table] = rows.length;
      totalRows += rows.length;
    }

    const ctx: MigrationContext = {
      userIds: new Set(rawByTable.users.map((r) => asStr(r.id))),
      companyIds: new Set(rawByTable.companies.map((r) => asStr(r.id))),
      clientIds: new Set(rawByTable.clients.map((r) => asStr(r.id))),
      conversationIds: new Set(rawByTable.conversations.map((r) => asStr(r.id))),
      warnings: [],
    };

    // Compute raw financial totals BEFORE orphan filtering so no lost transaction (including pending) goes unnoticed
    let rawSaspayTotalAmount = 0;
    let rawSaspaySucceededAmount = 0;
    let rawSubscriptionsTotalAmount = 0;
    for (const row of rawByTable.saspay_transactions) {
      const amt = Math.round(Number(row.amount ?? 0));
      rawSaspayTotalAmount += amt;
      if (row.status === 'succeeded') {
        rawSaspaySucceededAmount += amt;
      }
    }
    for (const row of rawByTable.subscriptions) {
      rawSubscriptionsTotalAmount += Math.round(Number(row.amount ?? 0));
    }

    // Detect case-insensitive email duplicates in SQLite users (would collide on LOWER(email) unique index in PG)
    const emailGroups = new Map<string, string[]>();
    for (const u of rawByTable.users) {
      const lower = asStr(u.email).trim().toLowerCase();
      if (!lower) continue;
      const ids = emailGroups.get(lower) ?? [];
      ids.push(asStr(u.id));
      emailGroups.set(lower, ids);
    }
    const emailCollisions: string[] = [];
    for (const [emailLower, ids] of emailGroups.entries()) {
      if (ids.length > 1) {
        emailCollisions.push(emailLower);
        ctx.warnings.push(
          `Collision d'unicité LOWER(email) détectée dans SQLite pour "${emailLower}" (users: ${ids.join(', ')}). Résolution manuelle requise.`
        );
      }
    }

    const validTableCounts = {} as Record<MigrationTableName, number>;
    const skippedOrphanCounts = {} as Record<MigrationTableName, number>;
    const rowsByTable = {} as Record<MigrationTableName, Array<unknown[]>>;

    // Filter out orphan rows in parent-before-child topological order
    const validUserIds = new Set<string>();
    const validCompanyIds = new Set<string>();
    const validClientIds = new Set<string>();
    const validConversationIds = new Set<string>();

    const activeCtx: MigrationContext = {
      userIds: validUserIds,
      companyIds: validCompanyIds,
      clientIds: validClientIds,
      conversationIds: validConversationIds,
      warnings: ctx.warnings,
    };

    let saspayTotalAmount = 0;
    let saspaySucceededAmount = 0;
    let subscriptionsTotalAmount = 0;

    for (const table of MIGRATION_TABLE_ORDER) {
      const spec = TABLE_SPECS[table];
      const transformed: Array<unknown[]> = [];
      let skippedOrphans = 0;

      for (const row of rawByTable[table]) {
        const fkError = isRowForeignKeyValid(table, row, activeCtx);
        if (fkError) {
          skippedOrphans += 1;
          ctx.warnings.push(`${fkError} Enregistrement ignoré.`);
          continue;
        }
        const rowId = asStr(row.id);
        if (table === 'users') validUserIds.add(rowId);
        if (table === 'companies') validCompanyIds.add(rowId);
        if (table === 'clients') validClientIds.add(rowId);
        if (table === 'conversations') validConversationIds.add(rowId);

        if (table === 'saspay_transactions') {
          const amt = Math.round(Number(row.amount ?? 0));
          saspayTotalAmount += amt;
          if (row.status === 'succeeded') {
            saspaySucceededAmount += amt;
          }
        }
        if (table === 'subscriptions') {
          subscriptionsTotalAmount += Math.round(Number(row.amount ?? 0));
        }

        transformed.push(spec.transformRow(row, activeCtx));
      }

      rowsByTable[table] = transformed;
      validTableCounts[table] = transformed.length;
      skippedOrphanCounts[table] = skippedOrphans;
    }

    return {
      sqlitePath,
      sqliteSnapshotMode: hasWalSidecar ? 'wal-temp-copy-ro' : 'direct-ro',
      tableCounts,
      validTableCounts,
      skippedOrphanCounts,
      emailCollisions,
      rawFinancialTotals: {
        saspayTotalAmount: rawSaspayTotalAmount,
        saspaySucceededAmount: rawSaspaySucceededAmount,
        subscriptionsTotalAmount: rawSubscriptionsTotalAmount,
      },
      financialTotals: {
        saspayTotalAmount,
        saspaySucceededAmount,
        subscriptionsTotalAmount,
      },
      totalRows,
      warnings: ctx.warnings,
      rowsByTable,
    };
  } finally {
    sqlite.close();
    if (tempSnapshotDir) {
      fs.rmSync(tempSnapshotDir, { recursive: true, force: true });
    }
  }
}

export interface DataMigrationReport {
  dryRun: boolean;
  sqlitePath: string;
  sqliteSnapshotMode: 'direct-ro' | 'wal-temp-copy-ro';
  sourceCounts: Record<MigrationTableName, number>;
  validSourceCounts: Record<MigrationTableName, number>;
  skippedOrphanCounts: Record<MigrationTableName, number>;
  insertedCounts: Record<MigrationTableName, number>;
  idempotentSkippedCounts: Record<MigrationTableName, number>;
  secondaryConflictCounts: Record<MigrationTableName, number>;
  skippedConflictCounts: Record<MigrationTableName, number>;
  targetCounts: Record<MigrationTableName, number> | null;
  targetMigratedCounts: Record<MigrationTableName, number> | null;
  emailCollisions: string[];
  rawSourceFinancialTotals: FinancialTotalsSummary;
  sourceFinancialTotals: FinancialTotalsSummary;
  targetFinancialTotals: FinancialTotalsSummary | null;
  totalSourceRows: number;
  warnings: string[];
  verified: boolean;
}

export async function migrateSqliteToPostgres(options?: {
  sqlitePath?: string;
  dryRun?: boolean;
  applyMigrations?: boolean;
  pool?: Pool;
}): Promise<DataMigrationReport> {
  const sqlitePath = options?.sqlitePath ?? resolveDefaultSqlitePath();
  const dryRun = Boolean(options?.dryRun);
  const applyMigrations = options?.applyMigrations ?? true;

  const inspection = inspectSqliteDatabase(sqlitePath);
  const emptyCounts = Object.fromEntries(MIGRATION_TABLE_ORDER.map((t) => [t, 0])) as Record<
    MigrationTableName,
    number
  >;

  const totalSkippedOrphans = MIGRATION_TABLE_ORDER.reduce(
    (sum, table) => sum + (inspection.skippedOrphanCounts[table] || 0),
    0
  );

  const hasFinancialOrphanLoss =
    inspection.skippedOrphanCounts.saspay_transactions > 0 ||
    inspection.skippedOrphanCounts.subscriptions > 0 ||
    inspection.financialTotals.saspayTotalAmount !== inspection.rawFinancialTotals.saspayTotalAmount ||
    inspection.financialTotals.saspaySucceededAmount !==
      inspection.rawFinancialTotals.saspaySucceededAmount ||
    inspection.financialTotals.subscriptionsTotalAmount !==
      inspection.rawFinancialTotals.subscriptionsTotalAmount;

  if (dryRun) {
    return {
      dryRun: true,
      sqlitePath: inspection.sqlitePath,
      sqliteSnapshotMode: inspection.sqliteSnapshotMode,
      sourceCounts: inspection.tableCounts,
      validSourceCounts: inspection.validTableCounts,
      skippedOrphanCounts: inspection.skippedOrphanCounts,
      insertedCounts: { ...emptyCounts },
      idempotentSkippedCounts: { ...emptyCounts },
      secondaryConflictCounts: { ...emptyCounts },
      skippedConflictCounts: { ...emptyCounts },
      targetCounts: null,
      targetMigratedCounts: null,
      emailCollisions: inspection.emailCollisions,
      rawSourceFinancialTotals: inspection.rawFinancialTotals,
      sourceFinancialTotals: inspection.financialTotals,
      targetFinancialTotals: null,
      totalSourceRows: inspection.totalRows,
      warnings: inspection.warnings,
      verified:
        totalSkippedOrphans === 0 &&
        !hasFinancialOrphanLoss &&
        inspection.emailCollisions.length === 0,
    };
  }

  const ownPool = !options?.pool;
  const pool = options?.pool ?? createPool({ useAdminCredentials: true });

  try {
    if (applyMigrations) {
      await runPostgresMigrations({ pool });
    }

    const schemaCheck = await verifyPostgresSchemaTables(pool);
    if (!schemaCheck.ok) {
      throw new Error(
        `Tables PostgreSQL manquantes avant migration : ${schemaCheck.missing.join(', ')}`
      );
    }

    const insertedCounts = { ...emptyCounts };
    const idempotentSkippedCounts = { ...emptyCounts };
    const secondaryConflictCounts = { ...emptyCounts };
    const skippedConflictCounts = { ...emptyCounts };
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      for (const table of MIGRATION_TABLE_ORDER) {
        const spec = TABLE_SPECS[table];
        const rows = inspection.rowsByTable[table];
        if (rows.length === 0) continue;

        const placeholders = spec.columns.map((_, idx) => `$${idx + 1}`).join(', ');
        // Catch conflicts across primary keys AND secondary unique indexes (LOWER(email), token_hash, etc.)
        const insertSql = `INSERT INTO ${table} (${spec.columns.join(', ')}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`;
        const idCheckSql = `SELECT 1 FROM ${table} WHERE id = $1 LIMIT 1`;

        for (const values of rows) {
          const res = await client.query(insertSql, values);
          const inserted = res.rowCount ?? 0;
          insertedCounts[table] += inserted;
          if (inserted === 0) {
            skippedConflictCounts[table] += 1;
            const idExists = await client.query(idCheckSql, [values[0]]);
            if ((idExists.rowCount ?? idExists.rows.length) > 0) {
              idempotentSkippedCounts[table] += 1;
            } else {
              secondaryConflictCounts[table] += 1;
            }
          }
        }
      }

      // Synchronize companies.ticket_seq after ticket migration
      await client.query(`
        UPDATE companies c
        SET ticket_seq = GREATEST(
          c.ticket_seq,
          COALESCE((
            SELECT MAX(
              CASE
                WHEN substring(t.reference FROM '-([0-9]+)$') ~ '^[0-9]{1,7}$'
                THEN GREATEST(substring(t.reference FROM '-([0-9]+)$')::int - 1000, 0)
                ELSE 0
              END
            )
            FROM tickets t
            WHERE t.company_id = c.id
          ), 0),
          COALESCE((SELECT COUNT(*)::int FROM tickets t WHERE t.company_id = c.id), 0)
        )
      `);

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    let verified = true;

    if (inspection.emailCollisions.length > 0) {
      verified = false;
    }

    if (totalSkippedOrphans > 0) {
      verified = false;
      const orphanDetails = MIGRATION_TABLE_ORDER.filter(
        (t) => (inspection.skippedOrphanCounts[t] || 0) > 0
      )
        .map((t) => `${t}=${inspection.skippedOrphanCounts[t]}`)
        .join(', ');
      inspection.warnings.push(
        `Enregistrements sources ignorés (${totalSkippedOrphans} orphelin(s) : ${orphanDetails}) — vérification globale marquée verified=false.`
      );
    }

    if (
      inspection.skippedOrphanCounts.saspay_transactions > 0 ||
      inspection.skippedOrphanCounts.subscriptions > 0
    ) {
      verified = false;
      inspection.warnings.push(
        `Perte financière potentielle : enregistrement(s) orphelin(s) ignoré(s) (saspay_transactions=${inspection.skippedOrphanCounts.saspay_transactions}, subscriptions=${inspection.skippedOrphanCounts.subscriptions}).`
      );
    }

    for (const table of MIGRATION_TABLE_ORDER) {
      if (idempotentSkippedCounts[table] > 0) {
        inspection.warnings.push(
          `${idempotentSkippedCounts[table]} ligne(s) déjà migrée(s) sur ${table} (réexécution idempotente sur même ID).`
        );
      }
      if (secondaryConflictCounts[table] > 0) {
        verified = false;
        inspection.warnings.push(
          `CONFLIT CONTRAINTE SECONDAIRE sur ${table} : ${secondaryConflictCounts[table]} ligne(s) rejetée(s) sans même ID dans PostgreSQL (ex. LOWER(email), slug, reference ou saspay_tx_id).`
        );
      }
    }

    // Post-migration verification: exact migrated IDs + total row counts + ALL financial sums (including pending)
    const targetCounts = { ...emptyCounts };
    const targetMigratedCounts = { ...emptyCounts };
    for (const table of MIGRATION_TABLE_ORDER) {
      const totalRes = await pool.query<{ c: number }>(`SELECT COUNT(*)::int AS c FROM ${table}`);
      targetCounts[table] = Number(totalRes.rows[0]?.c ?? 0);

      const expectedIds = inspection.rowsByTable[table].map((row) => String(row[0]));
      if (expectedIds.length === 0) {
        targetMigratedCounts[table] = 0;
        continue;
      }

      const byIdsRes = await pool.query<{ c: number }>(
        `SELECT COUNT(*)::int AS c FROM ${table} WHERE id = ANY($1::text[])`,
        [expectedIds]
      );
      targetMigratedCounts[table] = Number(byIdsRes.rows[0]?.c ?? 0);
      if (targetMigratedCounts[table] < expectedIds.length) {
        verified = false;
        inspection.warnings.push(
          `Écart de vérification par IDs sur ${table} : attendus=${expectedIds.length}, présents_par_ID=${targetMigratedCounts[table]}`
        );
      }
    }

    const expectedSasPayIds = inspection.rowsByTable.saspay_transactions.map((row) => String(row[0]));
    const expectedSubIds = inspection.rowsByTable.subscriptions.map((row) => String(row[0]));

    const txFinRes =
      expectedSasPayIds.length > 0
        ? await pool.query<{ total_amount: number; succeeded_amount: number }>(
            `SELECT COALESCE(SUM(amount), 0)::bigint AS total_amount,
                    COALESCE(SUM(amount) FILTER (WHERE status = 'succeeded'), 0)::bigint AS succeeded_amount
             FROM saspay_transactions
             WHERE id = ANY($1::text[])`,
            [expectedSasPayIds]
          )
        : { rows: [{ total_amount: 0, succeeded_amount: 0 }] };

    const subFinRes =
      expectedSubIds.length > 0
        ? await pool.query<{ total_amount: number }>(
            `SELECT COALESCE(SUM(amount), 0)::bigint AS total_amount
             FROM subscriptions
             WHERE id = ANY($1::text[])`,
            [expectedSubIds]
          )
        : { rows: [{ total_amount: 0 }] };

    const targetFinancialTotals: FinancialTotalsSummary = {
      saspayTotalAmount: Number(txFinRes.rows[0]?.total_amount ?? 0),
      saspaySucceededAmount: Number(txFinRes.rows[0]?.succeeded_amount ?? 0),
      subscriptionsTotalAmount: Number(subFinRes.rows[0]?.total_amount ?? 0),
    };

    if (
      targetFinancialTotals.saspayTotalAmount <
        inspection.rawFinancialTotals.saspayTotalAmount ||
      targetFinancialTotals.saspaySucceededAmount <
        inspection.rawFinancialTotals.saspaySucceededAmount ||
      targetFinancialTotals.subscriptionsTotalAmount <
        inspection.rawFinancialTotals.subscriptionsTotalAmount
    ) {
      verified = false;
      inspection.warnings.push(
        `Écart sur sommes financières (y compris pending/orphelins) : SQLite_brut=${JSON.stringify(inspection.rawFinancialTotals)}, PostgreSQL_IDs=${JSON.stringify(targetFinancialTotals)}`
      );
    }

    return {
      dryRun: false,
      sqlitePath: inspection.sqlitePath,
      sqliteSnapshotMode: inspection.sqliteSnapshotMode,
      sourceCounts: inspection.tableCounts,
      validSourceCounts: inspection.validTableCounts,
      skippedOrphanCounts: inspection.skippedOrphanCounts,
      insertedCounts,
      idempotentSkippedCounts,
      secondaryConflictCounts,
      skippedConflictCounts,
      targetCounts,
      targetMigratedCounts,
      emailCollisions: inspection.emailCollisions,
      rawSourceFinancialTotals: inspection.rawFinancialTotals,
      sourceFinancialTotals: inspection.financialTotals,
      targetFinancialTotals,
      totalSourceRows: inspection.totalRows,
      warnings: inspection.warnings,
      verified,
    };
  } finally {
    if (ownPool) {
      await pool.end().catch(() => {});
    }
  }
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const applyMigrations = !args.includes('--skip-migrations');
  const pathArg = args.find((a) => a.startsWith('--sqlite-path='));
  const sqlitePath = pathArg ? path.resolve(pathArg.slice('--sqlite-path='.length)) : undefined;

  try {
    const report = await migrateSqliteToPostgres({
      sqlitePath,
      dryRun,
      applyMigrations,
    });
    console.log(JSON.stringify(report, null, 2));
    if (!report.verified) {
      process.exitCode = 1;
    }
  } catch (err) {
    console.error('[REPLYDESK_SQLITE_TO_PG_ERROR]', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}
