import pg from 'pg';
import type { Pool as PgPool, PoolClient, PoolConfig, QueryResultRow } from 'pg';
import crypto from 'node:crypto';

const { Pool, types } = pg;

// Normalize PostgreSQL TIMESTAMPTZ (OID 1184) to UTC ISO-8601 strings to preserve existing API contracts
types.setTypeParser(1184, (val: string) => new Date(val).toISOString());
// Normalize PostgreSQL INT8/BIGINT (OID 20) to JS numbers when safe (COUNT/SUM aggregations)
types.setTypeParser(20, (val: string) => {
  const num = Number(val);
  return Number.isSafeInteger(num) ? num : val;
});

export interface DbClient {
  query<T extends QueryResultRow = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[]
  ): Promise<T[]>;
  queryOne<T extends QueryResultRow = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[]
  ): Promise<T | undefined>;
  execute(sql: string, params?: readonly unknown[]): Promise<{ rowCount: number }>;
}

export interface PgPoolOptions {
  useAdminCredentials?: boolean;
  env?: NodeJS.ProcessEnv;
}

export function isPostgresConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const dbUrl = (env.DATABASE_URL || '').trim();
  const dbUrlUnpooled = (env.DATABASE_URL_UNPOOLED || '').trim();
  const host = (env.SQL_HOST || '').trim();
  const database = (env.SQL_DB_NAME || '').trim();
  const user = (env.SQL_USER || env.SQL_ADMIN_USER || '').trim();
  return Boolean(dbUrl || dbUrlUnpooled || (host && database && user));
}

export function getPgPoolConfig(options: PgPoolOptions = {}): PoolConfig {
  const env = options.env ?? process.env;
  const dbUrl = options.useAdminCredentials
    ? (env.DATABASE_URL_UNPOOLED || env.DATABASE_URL || '').trim()
    : (env.DATABASE_URL || env.DATABASE_URL_UNPOOLED || '').trim();

  const parsedMax = Number(env.SQL_POOL_MAX || 10);
  const max = Number.isFinite(parsedMax) && parsedMax > 0 ? Math.min(parsedMax, 50) : 10;

  if (dbUrl) {
    let parsedSsl: PoolConfig['ssl'] = false;
    try {
      const parsedUrl = new URL(dbUrl);
      const sslModeParam = (parsedUrl.searchParams.get('sslmode') || '').trim().toLowerCase();
      const isLocalHost =
        parsedUrl.hostname === 'localhost' ||
        parsedUrl.hostname === '127.0.0.1' ||
        parsedUrl.hostname === '::1';
      if (sslModeParam === 'disable') {
        parsedSsl = false;
      } else if (
        sslModeParam === 'require' ||
        sslModeParam === 'verify-ca' ||
        sslModeParam === 'verify-full' ||
        (!sslModeParam && !isLocalHost)
      ) {
        parsedSsl = { rejectUnauthorized: env.SQL_SSL_REJECT_UNAUTHORIZED !== 'false' };
      }
    } catch {
      parsedSsl = dbUrl.includes('sslmode=require')
        ? { rejectUnauthorized: env.SQL_SSL_REJECT_UNAUTHORIZED !== 'false' }
        : false;
    }

    return {
      connectionString: dbUrl,
      ssl: parsedSsl,
      max,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    };
  }

  const host = (env.SQL_HOST || '').trim();
  const database = (env.SQL_DB_NAME || '').trim();
  const user = options.useAdminCredentials
    ? (env.SQL_ADMIN_USER || env.SQL_USER || '').trim()
    : (env.SQL_USER || '').trim();
  const password = options.useAdminCredentials
    ? env.SQL_ADMIN_PASSWORD ?? env.SQL_PASSWORD ?? ''
    : env.SQL_PASSWORD ?? '';

  if (!host) {
    throw new Error('Configuration PostgreSQL incomplète : SQL_HOST est requis (ou DATABASE_URL).');
  }
  if (!database) {
    throw new Error('Configuration PostgreSQL incomplète : SQL_DB_NAME est requis.');
  }
  if (!user) {
    throw new Error(
      options.useAdminCredentials
        ? 'Configuration PostgreSQL incomplète : SQL_ADMIN_USER ou SQL_USER est requis.'
        : 'Configuration PostgreSQL incomplète : SQL_USER est requis.'
    );
  }

  const isUnixSocket = host.startsWith('/');
  const parsedPort = Number(env.SQL_PORT || 5432);
  const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 5432;

  const sslMode = (env.SQL_SSL || '').trim().toLowerCase();
  const ssl: PoolConfig['ssl'] = isUnixSocket
    ? false
    : sslMode === 'require' || sslMode === 'true' || sslMode === '1'
      ? { rejectUnauthorized: env.SQL_SSL_REJECT_UNAUTHORIZED !== 'false' }
      : false;

  const config: PoolConfig = {
    host,
    database,
    user,
    password,
    ssl,
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  };

  if (!isUnixSocket) {
    config.port = port;
  }

  return config;
}

declare global {
  var _replydeskPgPool: PgPool | undefined;
  var _replydeskDirectLockPool: PgPool | undefined;
}

export function createPool(options: PgPoolOptions = {}): PgPool {
  const pool = new Pool(getPgPoolConfig(options));
  pool.on('error', (err) => {
    console.error('[REPLYDESK_PG_POOL_ERROR]', err.message);
  });
  return pool;
}

export function getPool(): PgPool {
  if (!globalThis._replydeskPgPool) {
    globalThis._replydeskPgPool = createPool();
  }
  return globalThis._replydeskPgPool;
}

/**
 * Returns a direct (unpooled) pool when DATABASE_URL_UNPOOLED is configured (e.g. Neon),
 * ensuring session-level advisory locks never collide with PgBouncer transaction pooling.
 */
export function getCheckoutLockPool(): PgPool {
  const unpooledUrl = (process.env.DATABASE_URL_UNPOOLED || '').trim();
  if (!unpooledUrl) {
    return getPool();
  }
  if (!globalThis._replydeskDirectLockPool) {
    globalThis._replydeskDirectLockPool = createPool({
      env: { ...process.env, DATABASE_URL: unpooledUrl },
    });
  }
  return globalThis._replydeskDirectLockPool;
}

export async function closePool(): Promise<void> {
  if (globalThis._replydeskPgPool) {
    const pool = globalThis._replydeskPgPool;
    globalThis._replydeskPgPool = undefined;
    await pool.end();
  }
  if (globalThis._replydeskDirectLockPool) {
    const lockPool = globalThis._replydeskDirectLockPool;
    globalThis._replydeskDirectLockPool = undefined;
    await lockPool.end();
  }
}

function wrapQueryable(target: PgPool | PoolClient): DbClient {
  return {
    async query<T extends QueryResultRow = Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = []
    ): Promise<T[]> {
      const result = await target.query<T>(sql, params as unknown[]);
      return result.rows;
    },
    async queryOne<T extends QueryResultRow = Record<string, unknown>>(
      sql: string,
      params: readonly unknown[] = []
    ): Promise<T | undefined> {
      const result = await target.query<T>(sql, params as unknown[]);
      return result.rows[0];
    },
    async execute(sql: string, params: readonly unknown[] = []): Promise<{ rowCount: number }> {
      const result = await target.query(sql, params as unknown[]);
      return { rowCount: result.rowCount ?? 0 };
    },
  };
}

export const db: DbClient & {
  withTransaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T>;
} = {
  async query<T extends QueryResultRow = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = []
  ): Promise<T[]> {
    return wrapQueryable(getPool()).query<T>(sql, params);
  },

  async queryOne<T extends QueryResultRow = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = []
  ): Promise<T | undefined> {
    return wrapQueryable(getPool()).queryOne<T>(sql, params);
  },

  async execute(sql: string, params: readonly unknown[] = []): Promise<{ rowCount: number }> {
    return wrapQueryable(getPool()).execute(sql, params);
  },

  async withTransaction<T>(fn: (tx: DbClient) => Promise<T>): Promise<T> {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN');
      const result = await fn(wrapQueryable(client));
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure if connection already closed
      }
      throw err;
    } finally {
      client.release();
    }
  },
};

export async function checkPostgresConnection(
  env: NodeJS.ProcessEnv = process.env
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isPostgresConfigured(env)) {
    return {
      ok: false,
      error:
        'Variables PostgreSQL (DATABASE_URL / DATABASE_URL_UNPOOLED ou SQL_HOST, SQL_DB_NAME, SQL_USER) non configurées.',
    };
  }
  const pool = new Pool({ ...getPgPoolConfig({ env }), max: 1, connectionTimeoutMillis: 8000 });
  try {
    const res = await pool.query<{ ok: number }>('SELECT 1 AS ok');
    if (res.rows[0]?.ok === 1) {
      return { ok: true };
    }
    return { ok: false, error: 'Réponse inattendue de PostgreSQL.' };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Échec de connexion PostgreSQL.',
    };
  } finally {
    await pool.end().catch(() => {});
  }
}

export function generateId(prefix = ''): string {
  const raw = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  return prefix ? `${prefix}_${raw}` : raw;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export async function logActivity(
  companyId: string,
  actorName: string,
  actionType: string,
  summary: string,
  client: DbClient = db
): Promise<void> {
  await client.execute(
    'INSERT INTO activity_logs (id, company_id, actor_name, action_type, summary, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
    [generateId('act'), companyId, actorName.slice(0, 120), actionType, summary.slice(0, 280), nowIso()]
  );
}
