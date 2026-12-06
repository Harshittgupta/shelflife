import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';

const DEFAULT_MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

const MIGRATION_LOCK_KEY = 73819204;

function quoteIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

async function resolveMigrationsTableName(client: { query: Pool['query'] }): Promise<string> {
  const res = await client.query<{ schema_name: string | null }>(
    'SELECT current_schema() AS schema_name',
  );
  const schemaName = res.rows[0]?.schema_name?.trim() || 'public';
  return `${quoteIdent(schemaName)}."schema_migrations"`;
}

async function ensureMigrationsTable(client: { query: Pool['query'] }): Promise<string> {
  const tableName = await resolveMigrationsTableName(client);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${tableName} (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  return tableName;
}

/** List sorted migration versions from `<version>.up.sql` filenames. */
export async function listMigrationVersions(
  migrationsDir = DEFAULT_MIGRATIONS_DIR,
): Promise<string[]> {
  const entries = await readdir(migrationsDir);
  return entries
    .filter((name) => name.endsWith('.up.sql'))
    .map((name) => name.slice(0, -'.up.sql'.length))
    .sort();
}

/** Apply all pending `.up.sql` migrations in ascending version order (advisory-locked). */
export async function migrateUp(
  pool: Pool,
  migrationsDir = DEFAULT_MIGRATIONS_DIR,
): Promise<string[]> {
  const lockClient = await pool.connect();
  try {
    await lockClient.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    const migrationsTable = await ensureMigrationsTable(lockClient);
    const versions = await listMigrationVersions(migrationsDir);
    const appliedResult = await lockClient.query<{ version: string }>(
      `SELECT version FROM ${migrationsTable}`,
    );
    const applied = new Set(appliedResult.rows.map((r) => r.version));

    const newlyApplied: string[] = [];
    for (const version of versions) {
      if (applied.has(version)) continue;

      const sql = await readFile(join(migrationsDir, `${version}.up.sql`), 'utf8');
      try {
        await lockClient.query('BEGIN');
        await lockClient.query(sql);
        await lockClient.query(`INSERT INTO ${migrationsTable} (version) VALUES ($1)`, [version]);
        await lockClient.query('COMMIT');
        newlyApplied.push(version);
      } catch (err) {
        await lockClient.query('ROLLBACK');
        throw err;
      }
    }
    return newlyApplied;
  } finally {
    await lockClient
      .query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY])
      .catch(() => undefined);
    lockClient.release();
  }
}

/** Revert the latest `steps` applied migrations using `.down.sql` scripts (advisory-locked). */
export async function migrateDown(
  pool: Pool,
  steps = 1,
  migrationsDir = DEFAULT_MIGRATIONS_DIR,
): Promise<string[]> {
  const lockClient = await pool.connect();
  try {
    await lockClient.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    const migrationsTable = await ensureMigrationsTable(lockClient);
    const appliedResult = await lockClient.query<{ version: string }>(
      `SELECT version FROM ${migrationsTable} ORDER BY version DESC LIMIT $1`,
      [steps],
    );

    const reverted: string[] = [];
    for (const row of appliedResult.rows) {
      const sql = await readFile(join(migrationsDir, `${row.version}.down.sql`), 'utf8');
      try {
        await lockClient.query('BEGIN');
        await lockClient.query(sql);
        await lockClient.query(`DELETE FROM ${migrationsTable} WHERE version = $1`, [row.version]);
        await lockClient.query('COMMIT');
        reverted.push(row.version);
      } catch (err) {
        await lockClient.query('ROLLBACK');
        throw err;
      }
    }
    return reverted;
  } finally {
    await lockClient
      .query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY])
      .catch(() => undefined);
    lockClient.release();
  }
}
