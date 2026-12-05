import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MirrorNodeClient, TESTNET_USDC_TOKEN_ID } from '@shelflife/hedera';
import { migrateUp } from './db/migrate.js';
import { createDbPools } from './db/pool.js';
import { createAppServer } from './server.js';
import { X402Service, parseOurAccountsSet } from './x402/service.js';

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

  const marketAccountId = process.env['MARKET_AGENT_ACCOUNT_ID']?.trim() ?? '';
  const x402 = marketAccountId
    ? new X402Service({
        writePool: pools.writePool,
        readPool: pools.readPool,
        mirrorNode: new MirrorNodeClient(process.env['MIRROR_NODE_URL']),
        marketAccountId,
        priceUsdcUnits: BigInt(process.env['FORECAST_PRICE_USDC_UNITS']?.trim() || '50000'),
        usdcTokenId: process.env['USDC_TOKEN_ID']?.trim() || TESTNET_USDC_TOKEN_ID,
        ourAccounts: parseOurAccountsSet(process.env),
      })
    : undefined;

  const webDistDir = resolve(rootDir, 'apps/web/dist');
  const port = Number(process.env['PORT']?.trim() || '3000');
  const server = createAppServer({
    writePool: pools.writePool,
    readPool: pools.readPool,
    x402,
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
