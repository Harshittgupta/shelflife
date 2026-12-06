import { existsSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { PrivateKey } from '@hiero-ledger/sdk';
import { decodePaymentRequiredHeader } from '@x402/core/http';
import { MarketAgentController } from '@shelflife/agents';
import { HederaSigner, TESTNET_USDC_TOKEN_ID } from '@shelflife/hedera';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  PgMarketStateStore,
  X402Service,
  createAppServer,
  migrateUp,
  parseOurAccountsSet,
  readPublicAgentLedger,
} from '../index.js';

function resolveTestDatabaseUrl(): string | undefined {
  const fromEnv = process.env['TEST_DATABASE_URL']?.trim();
  if (fromEnv) return fromEnv;

  const envPath = resolve(process.cwd(), '.env');
  if (!existsSync(envPath)) return undefined;
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (trimmed.startsWith('TEST_DATABASE_URL=')) {
      const val = trimmed.slice('TEST_DATABASE_URL='.length).trim();
      return val || undefined;
    }
  }
  return undefined;
}

const TEST_DATABASE_URL = resolveTestDatabaseUrl();
if (process.env['CI'] === 'true' && !TEST_DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must be configured in CI for market-runner tests');
}

describe.skipIf(!TEST_DATABASE_URL)(
  'MarketAgent Postgres integration & GET /agent/ledger (§4.3, §4.12)',
  () => {
    let pool: Pool | undefined;
    let server: Server | undefined;
    let baseUrl = '';

    const marketAccountId = '0.0.11747969';
    const treasuryAccountId = '0.0.11748076';
    let mockBalanceTinybars = 200_000_000;

    beforeAll(async () => {
      if (!TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL required');

      const adminPool = new Pool({ connectionString: TEST_DATABASE_URL });
      try {
        await adminPool.query('DROP SCHEMA IF EXISTS test_market_runner CASCADE');
        await adminPool.query('CREATE SCHEMA test_market_runner');
      } finally {
        await adminPool.end();
      }

      pool = new Pool({
        connectionString: TEST_DATABASE_URL,
        options: '-c search_path=test_market_runner,public',
      });
      await migrateUp(pool);

      const x402 = new X402Service({
        writePool: pool,
        readPool: pool,
        marketAccountId,
        priceTinybars: 94_000_000n,
        ourAccounts: new Set([marketAccountId]),
        mirrorNode: {
          fetchTransactionById: () => Promise.resolve([]),
        },
      });

      const mirrorMock = {
        fetchAccountBalance: (acct: string) =>
          Promise.resolve({
            account: acct,
            balance: acct === marketAccountId ? mockBalanceTinybars : 100_000_000,
            tokens:
              acct === marketAccountId
                ? [{ token_id: TESTNET_USDC_TOKEN_ID, balance: 50_000 }]
                : [],
          }),
        fetchTopicMessages: (topicId: string) => {
          if (topicId === '0.0.11748089') {
            return Promise.resolve([
              {
                topic_id: topicId,
                sequence_number: 1,
                consensus_timestamp: '1796534319.000000001',
                message: Buffer.from(
                  JSON.stringify({
                    v: 1,
                    type: 'forecast_call',
                    asset: 'USDC',
                    amount: '50000',
                    payerAccount: '0.0.11727236',
                    txId: '0.0.7162784-1796534319-704760694',
                    isInternal: false,
                    ts: '2026-12-06T05:18:39.000Z',
                  }),
                ).toString('base64'),
                text: '',
                json: {
                  v: 1,
                  type: 'forecast_call',
                  asset: 'USDC',
                  amount: '50000',
                  payerAccount: '0.0.11727236',
                  txId: '0.0.7162784-1796534319-704760694',
                  isInternal: false,
                  ts: '2026-12-06T05:18:39.000Z',
                },
              },
              {
                topic_id: topicId,
                sequence_number: 2,
                consensus_timestamp: '1796533847.000000001',
                message: '',
                text: '',
                json: {
                  v: 1,
                  type: 'forecast_call',
                  asset: 'HBAR',
                  amount: '94000000',
                  payerAccount: '0.0.11747967',
                  txId: '0.0.7162784-1796533847-680819947',
                  isInternal: true,
                  ts: '2026-12-06T05:10:47.000Z',
                },
              },
            ]);
          }
          return Promise.resolve([]);
        },
        fetchAccountTransactions: () => Promise.resolve([]),
      };

      server = createAppServer({
        writePool: pool,
        readPool: pool,
        x402,
        getAgentLedger: () =>
          readPublicAgentLedger({
            mirrorNode: mirrorMock,
            marketAccountId,
            treasuryAccountId,
            usdcTokenId: TESTNET_USDC_TOKEN_ID,
            topics: {
              fees: '0.0.11748087',
              costs: '0.0.11748088',
              'forecast-calls': '0.0.11748089',
              'agent-decisions': '0.0.11748090',
            },
            ourAccounts: parseOurAccountsSet({ OUR_ACCOUNTS: `${marketAccountId}, 0.0.11747967` }),
            network: 'testnet',
          }),
      });

      await new Promise<void>((res) => {
        server?.listen(0, '127.0.0.1', () => {
          const addr = server?.address();
          if (addr && typeof addr === 'object') {
            baseUrl = `http://127.0.0.1:${String(addr.port)}`;
          }
          res();
        });
      });
    });

    beforeEach(async () => {
      if (!pool) return;
      mockBalanceTinybars = 200_000_000;
      await pool.query(
        `UPDATE market_agent_state
            SET quote_price_tinybars = NULL,
                fee_bps = 200,
                last_price_step_at = NULL,
                last_ledger_fingerprint = NULL
          WHERE id = 'default'`,
      );
      await pool.query(
        `UPDATE x402_sales_state SET paused = FALSE, pause_reason = NULL WHERE id = 'default'`,
      );
    });

    afterAll(async () => {
      if (server) {
        await new Promise<void>((res) => {
          server?.close(() => {
            res();
          });
        });
      }
      if (pool) {
        await pool.query('DROP SCHEMA IF EXISTS test_market_runner CASCADE').catch(() => undefined);
        await pool.end();
      }
    });

    it('persists QUOTE price step-up across restarts, pauses on low balance, and preserves shopper double-charge locks', async () => {
      if (!pool) throw new Error('pool missing');
      const signer = new HederaSigner({
        accounts: {
          market: {
            accountId: marketAccountId,
            privateKey: PrivateKey.generateECDSA().toStringDer(),
          },
        },
        treasuryAccountId,
        perTxMaxTinybars: 1_000_000_000n,
        perTxMaxUsdcUnits: 10_000_000n,
        maxFeeBps: 500,
        escrowPaused: false,
      });

      const store = new PgMarketStateStore(pool, pool);
      const controller = new MarketAgentController({
        mirrorNode: {
          fetchAccountBalance: () =>
            Promise.resolve({ account: marketAccountId, balance: mockBalanceTinybars, tokens: [] }),
          fetchTopicMessages: () => Promise.resolve([]),
          fetchAccountTransactions: () => Promise.resolve([]),
        },
        signer,
        store,
        marketAccountId,
        treasuryAccountId,
        usdcTokenId: TESTNET_USDC_TOKEN_ID,
        topics: { fees: '0.0.11748087', costs: '0.0.11748088', 'agent-decisions': '0.0.11748090' },
        ourAccounts: new Set([marketAccountId]),
        baseQuotePriceTinybars: 94_000_000n,
        nowMs: () => Date.parse('2026-12-06T06:00:00.000Z'),
      });

      // 1) Low runway raises QUOTE price to 104,000,000 tinybars in DB, reflected live by /quote 402 header
      const r1 = await controller.runCycle();
      expect(r1.decision?.nextQuotePriceTinybars).toBe(104_000_000n);

      const q402 = await fetch(
        `${baseUrl}/quote?listPricePaise=10000&category=staples&dateType=best_before&expiryDate=2026-12-10`,
      );
      expect(q402.status).toBe(402);
      const pr = decodePaymentRequiredHeader(q402.headers.get('PAYMENT-REQUIRED') ?? '');
      expect(pr.accepts.find((a) => a.asset === '0.0.0')?.amount).toBe('104000000');

      // 2) Drop balance below floor -> /quote pauses cleanly with 503
      mockBalanceTinybars = 50_000_000;
      const r2 = await controller.runCycle();
      expect(r2.decision?.pausePaidSales).toBe(true);
      const pausedRes = await fetch(
        `${baseUrl}/quote?listPricePaise=10000&category=staples&dateType=best_before&expiryDate=2026-12-10`,
      );
      expect(pausedRes.status).toBe(503);

      // 3) Double-charge audit lock must NOT be cleared even when balance rises back above floor
      await pool.query(
        `UPDATE x402_sales_state
            SET paused = TRUE, pause_reason = 'Seller charged twice on retry'
          WHERE id = 'default'`,
      );
      mockBalanceTinybars = 500_000_000;
      await controller.runCycle();
      const sRow = await pool.query<{ paused: boolean; pause_reason: string | null }>(
        `SELECT paused, pause_reason FROM x402_sales_state WHERE id = 'default'`,
      );
      expect(sRow.rows[0]?.paused).toBe(true);
      expect(sRow.rows[0]?.pause_reason).toContain('charged twice');
    });

    it('serves public read-only GET /agent/ledger strictly from HCS + Mirror Node with HashScan links and exclusions', async () => {
      const res = await fetch(`${baseUrl}/agent/ledger`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        source: string;
        marketAccount: { accountId: string; balanceTinybars: string; hashscanUrl: string };
        treasuryAccount: { accountId: string; hashscanUrl: string };
        totals: {
          excludedInternalRecords: number;
          revenueByAsset: Record<string, string>;
        };
        recentEntries: Array<{
          hashscanTopicUrl: string;
          hashscanTxUrl: string | null;
          isExcluded: boolean;
        }>;
      };

      expect(body.source).toBe('hedera_mirror_node_and_hcs');
      expect(body.marketAccount.accountId).toBe(marketAccountId);
      expect(body.marketAccount.hashscanUrl).toBe(
        `https://hashscan.io/testnet/account/${marketAccountId}`,
      );
      expect(body.treasuryAccount.accountId).toBe(treasuryAccountId);
      expect(body.totals.excludedInternalRecords).toBe(1);
      expect(body.totals.revenueByAsset['USDC']).toBe('50000');
      expect(body.totals.revenueByAsset['HBAR']).toBeUndefined();
      expect(body.recentEntries.length).toBe(2);
      expect(body.recentEntries[0]?.hashscanTxUrl).toContain(
        'https://hashscan.io/testnet/transaction/',
      );
    });
  },
);
