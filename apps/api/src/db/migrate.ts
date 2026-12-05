import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';

const DEFAULT_MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

async function ensureMigrationsTable(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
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

/** Apply all pending `.up.sql` migrations in ascending version order. */
export async function migrateUp(
  pool: Pool,
  migrationsDir = DEFAULT_MIGRATIONS_DIR,
): Promise<string[]> {
  await ensureMigrationsTable(pool);
  const versions = await listMigrationVersions(migrationsDir);
  const appliedResult = await pool.query<{ version: string }>(
    'SELECT version FROM schema_migrations',
  );
  const applied = new Set(appliedResult.rows.map((r) => r.version));

  const newlyApplied: string[] = [];
  for (const version of versions) {
    if (applied.has(version)) continue;

    const sql = await readFile(join(migrationsDir, `${version}.up.sql`), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version]);
      await client.query('COMMIT');
      newlyApplied.push(version);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
  return newlyApplied;
}

/** Revert the latest `steps` applied migrations using `.down.sql` scripts. */
export async function migrateDown(
  pool: Pool,
  steps = 1,
  migrationsDir = DEFAULT_MIGRATIONS_DIR,
): Promise<string[]> {
  await ensureMigrationsTable(pool);
  const appliedResult = await pool.query<{ version: string }>(
    'SELECT version FROM schema_migrations ORDER BY version DESC LIMIT $1',
    [steps],
  );

  const reverted: string[] = [];
  for (const row of appliedResult.rows) {
    const sql = await readFile(join(migrationsDir, `${row.version}.down.sql`), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('DELETE FROM schema_migrations WHERE version = $1', [row.version]);
      await client.query('COMMIT');
      reverted.push(row.version);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
  return reverted;
}
