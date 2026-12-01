import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Pool } from 'pg';
import { createPool } from './db.ts';

export const EXPECTED_TABLES = [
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

export interface MigrationFile {
  version: string;
  name: string;
  filePath: string;
  sql: string;
  checksum: string;
}

export function loadMigrationFiles(
  migrationsDir = path.resolve(process.cwd(), 'migrations')
): MigrationFile[] {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Répertoire de migrations introuvable : ${migrationsDir}`);
  }
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));

  return files.map((fileName) => {
    const filePath = path.join(migrationsDir, fileName);
    const sql = fs.readFileSync(filePath, 'utf8');
    const checksum = crypto.createHash('sha256').update(sql, 'utf8').digest('hex');
    const version = fileName.split('_')[0] || fileName;
    return {
      version,
      name: fileName,
      filePath,
      sql,
      checksum,
    };
  });
}

const MIGRATION_ADVISORY_LOCK_KEY = 748291034;

export async function runPostgresMigrations(options?: {
  pool?: Pool;
  migrationsDir?: string;
}): Promise<{ applied: string[]; skipped: string[] }> {
  const ownPool = !options?.pool;
  const pool = options?.pool ?? createPool({ useAdminCredentials: true });
  const migrations = loadMigrationFiles(options?.migrationsDir);
  const applied: string[] = [];
  const skipped: string[] = [];

  try {
    const client = await pool.connect();
    try {
      await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);

      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          checksum TEXT NOT NULL,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      for (const migration of migrations) {
        const existing = await client.query<{ version: string; checksum: string }>(
          'SELECT version, checksum FROM schema_migrations WHERE version = $1',
          [migration.version]
        );
        if (existing.rows[0]) {
          if (existing.rows[0].checksum !== migration.checksum) {
            throw new Error(
              `Checksum modifié pour la migration déjà appliquée ${migration.name}. Créez une nouvelle migration incrémentale.`
            );
          }
          skipped.push(migration.name);
          continue;
        }

        try {
          await client.query('BEGIN');
          await client.query(migration.sql);
          await client.query(
            'INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)',
            [migration.version, migration.name, migration.checksum]
          );
          await client.query('COMMIT');
          applied.push(migration.name);
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        }
      }
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_KEY]).catch(() => {});
      client.release();
    }

    return { applied, skipped };
  } finally {
    if (ownPool) {
      await pool.end().catch(() => {});
    }
  }
}

export async function verifyPostgresSchemaTables(pool: Pool): Promise<{
  ok: boolean;
  present: string[];
  missing: string[];
}> {
  const result = await pool.query<{ table_name: string }>(
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
  );
  const presentSet = new Set(result.rows.map((r) => r.table_name));
  const missing = EXPECTED_TABLES.filter((t) => !presentSet.has(t));
  return {
    ok: missing.length === 0,
    present: Array.from(presentSet).sort(),
    missing,
  };
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  const pool = createPool({ useAdminCredentials: true });
  try {
    const res = await runPostgresMigrations({ pool });
    const verification = await verifyPostgresSchemaTables(pool);
    console.log(
      JSON.stringify({
        ok: verification.ok,
        applied: res.applied,
        skipped: res.skipped,
        missingTables: verification.missing,
      })
    );
    if (!verification.ok) {
      process.exitCode = 1;
    }
  } catch (err) {
    console.error('[REPLYDESK_MIGRATE_ERROR]', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    await pool.end().catch(() => {});
  }
}
