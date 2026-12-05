import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { migrateUp } from './migrate.js';
import { createDbPools } from './pool.js';

/**
 * Migrate `DATABASE_URL` forward (up only, never down).
 * Loads `.env` if present and `DATABASE_URL` is not already set in the environment.
 */
async function main(): Promise<void> {
  const envPath = resolve(process.cwd(), '.env');
  if (!process.env['DATABASE_URL'] && existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }

  const databaseUrl = process.env['DATABASE_URL']?.trim();
  if (!databaseUrl) {
    throw new Error('DATABASE_URL must be set to run db:migrate');
  }

  const pools = createDbPools({ writeUrl: databaseUrl });
  try {
    const applied = await migrateUp(pools.writePool);
    if (applied.length === 0) {
      process.stdout.write('db:migrate -> database is already up to date.\n');
    } else {
      process.stdout.write(`db:migrate -> applied: ${applied.join(', ')}\n`);
    }
  } finally {
    await pools.close();
  }
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : 'Unknown migration error';
  process.stderr.write(`Error: ${msg}\n`);
  process.exitCode = 1;
});
