import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateUp } from './db/migrate.js';
import { createDbPools } from './db/pool.js';
import { createAppServer } from './server.js';

async function start(): Promise<void> {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  const envPath = resolve(rootDir, '.env');
  if (!process.env['DATABASE_URL'] && existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }

  const writeUrl = process.env['DATABASE_URL']?.trim() ?? '';
  if (!writeUrl) {
    throw new Error('DATABASE_URL must be configured');
  }

  const pools = createDbPools({
    writeUrl,
    readUrl: process.env['DATABASE_READ_URL']?.trim() || writeUrl,
  });

  await migrateUp(pools.writePool);

  const webDistDir = resolve(rootDir, 'apps/web/dist');
  const port = Number(process.env['PORT']?.trim() || '3000');
  const server = createAppServer({
    writePool: pools.writePool,
    readPool: pools.readPool,
    webDistDir: existsSync(webDistDir) ? webDistDir : undefined,
    network: process.env['HEDERA_NETWORK']?.trim() || 'testnet',
  });

  server.listen(port, () => {
    process.stdout.write(`ShelfLife API listening on port ${String(port)}\n`);
  });

  const shutdown = (): void => {
    server.close(() => {
      void pools.close();
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : 'Startup failed';
  process.stderr.write(`Fatal: ${msg}\n`);
  process.exitCode = 1;
});
