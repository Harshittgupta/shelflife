import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountId, Client } from '@hiero-ledger/sdk';
import {
  createEnsUpdaterLoop,
  createSepoliaEnsPublicClient,
  discoverAndVerifyAgentByEns,
  parseEnsConfig,
  resolveConfiguredEnsAgents,
  type PublicLedgerSnapshotInput,
} from '@shelflife/ens';
import {
  MirrorNodeClient,
  TESTNET_USDC_TOKEN_ID,
  createHederaSignerFromEnv,
  usdCentsToTinybars,
} from '@shelflife/hedera';
import { DEFAULT_POLICY_CONFIG } from '@shelflife/policy';
import {
  createInProcessMarketLoop,
  parseDemoPeriodStartMs,
  readPublicAgentLedger,
  resolveLedgerTopicMapFromEnv,
} from './agents/market-runner.js';
import { ClaimsCoordinator } from './claims/service.js';
import { migrateUp } from './db/migrate.js';
import { createDbPools } from './db/pool.js';
import { createAppServer } from './server.js';
import { DEFAULT_QUOTE_PRICE_TINYBARS, X402Service, parseOurAccountsSet } from './x402/service.js';

async function resolveQuotePriceTinybars(mirrorNode: MirrorNodeClient): Promise<bigint> {
  const configured = process.env['QUOTE_PRICE_TINYBARS']?.trim();
  if (configured) {
    return BigInt(configured);
  }
  try {
    const rate = await mirrorNode.fetchNetworkExchangeRate();
    return usdCentsToTinybars(5, rate);
  } catch {
    return DEFAULT_QUOTE_PRICE_TINYBARS;
  }
}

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
  const treasuryAccountId = process.env['TREASURY_ACCOUNT_ID']?.trim() || undefined;
  const usdcTokenId = process.env['USDC_TOKEN_ID']?.trim() || TESTNET_USDC_TOKEN_ID;
  const network: 'testnet' | 'mainnet' =
    process.env['HEDERA_NETWORK']?.trim() === 'mainnet' ? 'mainnet' : 'testnet';
  const ourAccounts = parseOurAccountsSet(process.env);
  const mirrorNode = new MirrorNodeClient(process.env['MIRROR_NODE_URL']);
  const priceTinybars = await resolveQuotePriceTinybars(mirrorNode);
  const topics = resolveLedgerTopicMapFromEnv(process.env);

  const x402 = marketAccountId
    ? new X402Service({
        writePool: pools.writePool,
        readPool: pools.readPool,
        mirrorNode,
        marketAccountId,
        priceUsdcUnits: BigInt(process.env['FORECAST_PRICE_USDC_UNITS']?.trim() || '50000'),
        priceTinybars,
        usdcTokenId,
        ourAccounts,
      })
    : undefined;

  const demoPeriodStartMs = parseDemoPeriodStartMs(process.env['DEMO_PERIOD_START']);
  const getAgentLedger = marketAccountId
    ? () =>
        readPublicAgentLedger({
          mirrorNode,
          marketAccountId,
          treasuryAccountId,
          usdcTokenId,
          topics,
          ourAccounts,
          network,
          demoPeriodStartMs,
        })
    : undefined;

  const signer = createHederaSignerFromEnv(process.env);
  const adminToken = process.env['ADMIN_TOKEN']?.trim() || undefined;
  const rawRailBMin = Number(process.env['RAIL_B_MIN_ORDER_PAISE']?.trim() || '');
  const rawPerOrderMax = Number(process.env['PER_ORDER_MAX_PAISE']?.trim() || '');
  const policyConfig = {
    ...DEFAULT_POLICY_CONFIG,
    railBMinOrderPaise:
      Number.isSafeInteger(rawRailBMin) && rawRailBMin > 0
        ? rawRailBMin
        : DEFAULT_POLICY_CONFIG.railBMinOrderPaise,
    ...(Number.isSafeInteger(rawPerOrderMax) && rawPerOrderMax > 0
      ? { perOrderMaxPaise: rawPerOrderMax }
      : {}),
  };

  let claimsHederaClient: Client | null = null;
  let claimsCoordinator: ClaimsCoordinator | undefined;
  if (marketAccountId && process.env['MARKET_AGENT_PRIVATE_KEY']?.trim()) {
    claimsHederaClient = network === 'mainnet' ? Client.forMainnet() : Client.forTestnet();
    const hcsDest =
      process.env['HCS_TOPIC_ORDERS']?.trim() ||
      process.env['HCS_TOPIC_AGENT_DECISIONS']?.trim() ||
      marketAccountId;
    claimsHederaClient.setOperatorWith(
      AccountId.fromString(marketAccountId),
      signer.getPublicKey('market'),
      (message) => {
        const key = signer.authorize({
          requestingService: 'claims-coordinator-operator',
          reason: 'hedera_escrow_operator',
          role: 'market',
          txType: 'hcs_submit',
          destination: hcsDest,
          asset: 'HCS',
        });
        return Promise.resolve(key.sign(message));
      },
    );
    claimsCoordinator = new ClaimsCoordinator({
      writePool: pools.writePool,
      readPool: pools.readPool,
      mirrorNode,
      signer,
      hederaClient: claimsHederaClient,
      policyConfig,
      inrPerUsd: process.env['INR_PER_USD']?.trim() || '85',
      ourAccounts,
      defaultFeeBps: Number(process.env['FEE_DEFAULT_BPS']?.trim() || '200'),
      handoffCodeSecret: process.env['HANDOFF_CODE_SECRET']?.trim() || adminToken,
      network,
    });
  }

  let latestClaimsSummary: Record<string, unknown> | null = null;
  const marketLoop =
    marketAccountId && process.env['MARKET_AGENT_PRIVATE_KEY']?.trim()
      ? createInProcessMarketLoop({
          writePool: pools.writePool,
          readPool: pools.readPool,
          mirrorNode,
          signer,
          marketAccountId,
          treasuryAccountId,
          usdcTokenId,
          ourAccounts,
          baseQuotePriceTinybars: priceTinybars,
          onAfterCycle: claimsCoordinator
            ? async () => {
                latestClaimsSummary = (await claimsCoordinator.processAutoClaims({
                  trigger: 'market_loop_tick',
                })) as unknown as Record<string, unknown>;
                return latestClaimsSummary;
              }
            : undefined,
        })
      : null;

  const ensConfig = parseEnsConfig(process.env);
  const getAgents = () => resolveConfiguredEnsAgents(ensConfig);
  const resolveAgentByName = ensConfig.rpcUrl
    ? (ensName: string) =>
        discoverAndVerifyAgentByEns({
          client: createSepoliaEnsPublicClient(ensConfig.rpcUrl),
          ensName,
        })
    : undefined;
  const ensLoop = getAgentLedger
    ? createEnsUpdaterLoop({
        config: ensConfig,
        readLedger: async () => (await getAgentLedger()) as unknown as PublicLedgerSnapshotInput,
        onError: (err) => {
          const msg = err instanceof Error ? err.message : 'ENS updater cycle error';
          process.stderr.write(`[ens-updater] ${msg}\n`);
        },
      })
    : null;

  const runMarketCycle = marketLoop
    ? async (): Promise<Record<string, unknown>> => {
        latestClaimsSummary = null;
        const res = await marketLoop.runTickOnce();
        if (!res) {
          return { ok: true, status: 'skipped or already running' };
        }
        if (res.skippedConcurrent) {
          return { ok: true, status: 'no action', reason: 'cycle already running' };
        }
        const d = res.decision;
        if (!d) {
          return { ok: true, status: 'no action', claims: latestClaimsSummary };
        }
        const actionTaken = d.priceRaised || d.pausePaidSales || d.sweepAmountTinybars > 0n;
        return {
          ok: true,
          status: actionTaken ? d.outcome : 'no action',
          decision: {
            outcome: d.outcome,
            toolCall: d.toolCall,
            reason: d.reason,
            priceRaised: d.priceRaised,
            pausePaidSales: d.pausePaidSales,
            quotePriceTinybars: d.nextQuotePriceTinybars.toString(),
            feeBps: d.nextFeeBps,
            sweepAmountTinybars: d.sweepAmountTinybars.toString(),
          },
          sweepTxId: res.sweepTxId,
          explanation: res.explanation,
          ledgerPublished: res.ledgerPublished,
          claims: latestClaimsSummary,
        };
      }
    : undefined;

  const webDistDir = resolve(rootDir, 'apps/web/dist');
  const port = Number(process.env['PORT']?.trim() || '3000');
  const server = createAppServer({
    writePool: pools.writePool,
    readPool: pools.readPool,
    x402,
    getAgentLedger,
    getAgents,
    resolveAgentByName,
    adminToken,
    runMarketCycle,
    claimsCoordinator,
    onClaimsChanged: marketLoop ? () => marketLoop.flushOutbox() : undefined,
    webDistDir: existsSync(webDistDir) ? webDistDir : undefined,
    network,
  });

  server.listen(port, '0.0.0.0', () => {
    process.stdout.write(`ShelfLife API listening on 0.0.0.0:${String(port)}\n`);
    marketLoop?.start();
    ensLoop?.start();
  });

  const shutdown = (): void => {
    marketLoop?.stop();
    ensLoop?.stop();
    claimsHederaClient?.close();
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
