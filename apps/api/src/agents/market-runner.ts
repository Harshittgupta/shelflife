import { AccountId, Client } from '@hiero-ledger/sdk';
import {
  DEFAULT_MARKET_AGENT_BOUNDS,
  MarketAgentController,
  defaultHederaTreasurySweepExecutor,
  parseDemoPeriodStartMs,
  readMarketLedgerFromHedera,
  type LedgerTopicMap,
  type MarketAgentBounds,
  type MarketStateStore,
  type PersistedMarketAgentState,
} from '@shelflife/agents';
import {
  HcsPublisher,
  HederaSigner,
  MirrorNodeClient,
  OutboxRelay,
  createSdkHcsTransport,
  type OutboxRow,
  type OutboxStore,
} from '@shelflife/hedera';
import type { Pool } from 'pg';
import { withOutboxTransaction } from '../db/outbox.js';

export const DEFAULT_MARKET_LOOP_INTERVAL_SECONDS = 300;
export const DEFAULT_TREASURY_ACCOUNT_ID = '0.0.11748076';

function serializeBigIntRecord(map: Record<string, bigint>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(map).sort()) {
    const val = map[key];
    if (val !== undefined) out[key] = val.toString();
  }
  return out;
}

/**
 * Restart-safe Postgres adapter storing `market_agent_state`, `agent_decisions`, `x402_sales_state`,
 * and atomic outbox events in one transaction (§4.2, §4.12).
 */
export class PgMarketStateStore implements MarketStateStore {
  private readonly writePool: Pool;
  private readonly readPool: Pool;

  constructor(writePool: Pool, readPool: Pool = writePool) {
    this.writePool = writePool;
    this.readPool = readPool;
  }

  async loadState(defaults: {
    quotePriceTinybars: bigint;
    feeBps: number;
  }): Promise<PersistedMarketAgentState> {
    const res = await this.readPool.query<{
      quote_price_tinybars: string | null;
      fee_bps: number;
      last_price_step_at: Date | string | null;
      last_ledger_fingerprint: string | null;
      last_snapshot_at: Date | string | null;
    }>(
      `SELECT quote_price_tinybars::text, fee_bps, last_price_step_at, last_ledger_fingerprint, last_snapshot_at
         FROM market_agent_state
        WHERE id = 'default'`,
    );
    const salesRes = await this.readPool.query<{ paused: boolean; pause_reason: string | null }>(
      `SELECT paused, pause_reason FROM x402_sales_state WHERE id = 'default'`,
    );
    const salesRow = salesRes.rows[0];
    const wasLowBalancePaused = Boolean(
      salesRow?.paused && salesRow.pause_reason?.startsWith('Market agent low balance'),
    );

    const row = res.rows[0];
    if (!row) {
      return {
        quotePriceTinybars: defaults.quotePriceTinybars,
        feeBps: defaults.feeBps,
        lastPriceStepAtMs: null,
        lastLedgerFingerprint: null,
        lastSnapshotAtMs: null,
        wasLowBalancePaused,
      };
    }

    const parsedStepMs =
      row.last_price_step_at instanceof Date
        ? row.last_price_step_at.getTime()
        : typeof row.last_price_step_at === 'string'
          ? Date.parse(row.last_price_step_at)
          : NaN;

    const parsedSnapMs =
      row.last_snapshot_at instanceof Date
        ? row.last_snapshot_at.getTime()
        : typeof row.last_snapshot_at === 'string'
          ? Date.parse(row.last_snapshot_at)
          : NaN;

    return {
      quotePriceTinybars: row.quote_price_tinybars
        ? BigInt(row.quote_price_tinybars)
        : defaults.quotePriceTinybars,
      feeBps: row.fee_bps,
      lastPriceStepAtMs: Number.isFinite(parsedStepMs) ? parsedStepMs : null,
      lastLedgerFingerprint: row.last_ledger_fingerprint,
      lastSnapshotAtMs: Number.isFinite(parsedSnapMs) ? parsedSnapMs : null,
      wasLowBalancePaused,
    };
  }

  async persistCycle(params: {
    nextState: PersistedMarketAgentState;
    pausePaidSales: boolean;
    pauseReason: string | null;
    agentDecisionRow: {
      agent: string;
      promptVersion: string;
      inputsHash: string;
      toolCall: string;
      outcome: string;
    } | null;
    outboxEvents: ReadonlyArray<{
      event: string;
      hcsTopic: string;
      payload: Record<string, unknown>;
    }>;
    nowMs: number;
  }): Promise<void> {
    const lastStepIso =
      params.nextState.lastPriceStepAtMs !== null
        ? new Date(params.nextState.lastPriceStepAtMs).toISOString()
        : null;
    const lastSnapshotIso =
      params.nextState.lastSnapshotAtMs !== undefined && params.nextState.lastSnapshotAtMs !== null
        ? new Date(params.nextState.lastSnapshotAtMs).toISOString()
        : null;
    const nowIso = new Date(params.nowMs).toISOString();

    await withOutboxTransaction(this.writePool, async ({ client, enqueueOutbox }) => {
      await client.query(
        `INSERT INTO market_agent_state (
           id, quote_price_tinybars, fee_bps, last_price_step_at, last_ledger_fingerprint, last_snapshot_at, last_cycle_at, updated_at
         )
         VALUES ('default', $1, $2, $3::timestamptz, $4, $5::timestamptz, $6::timestamptz, now())
         ON CONFLICT (id) DO UPDATE
           SET quote_price_tinybars = EXCLUDED.quote_price_tinybars,
               fee_bps = EXCLUDED.fee_bps,
               last_price_step_at = EXCLUDED.last_price_step_at,
               last_ledger_fingerprint = EXCLUDED.last_ledger_fingerprint,
               last_snapshot_at = EXCLUDED.last_snapshot_at,
               last_cycle_at = EXCLUDED.last_cycle_at,
               updated_at = now()`,
        [
          params.nextState.quotePriceTinybars.toString(),
          params.nextState.feeBps,
          lastStepIso,
          params.nextState.lastLedgerFingerprint,
          lastSnapshotIso,
          nowIso,
        ],
      );

      if (params.pausePaidSales) {
        await client.query(
          `INSERT INTO x402_sales_state (id, paused, pause_reason, updated_at)
           VALUES ('default', TRUE, $1, now())
           ON CONFLICT (id) DO UPDATE
             SET paused = TRUE,
                 pause_reason = EXCLUDED.pause_reason,
                 updated_at = now()`,
          [params.pauseReason ?? 'Market agent low balance'],
        );
      } else {
        // Never overwrite an external shopper double-charge pause; only recover from a prior low-balance pause.
        await client.query(
          `UPDATE x402_sales_state
              SET paused = FALSE,
                  pause_reason = NULL,
                  updated_at = now()
            WHERE id = 'default'
              AND paused = TRUE
              AND pause_reason LIKE 'Market agent low balance%'`,
        );
      }

      if (params.agentDecisionRow) {
        await client.query(
          `INSERT INTO agent_decisions (agent, prompt_version, inputs_hash, tool_call, outcome, ts)
           VALUES ($1, $2, $3, $4, $5, $6::timestamptz)`,
          [
            params.agentDecisionRow.agent,
            params.agentDecisionRow.promptVersion,
            params.agentDecisionRow.inputsHash,
            params.agentDecisionRow.toolCall,
            params.agentDecisionRow.outcome,
            nowIso,
          ],
        );
      }

      for (const evt of params.outboxEvents) {
        enqueueOutbox(evt);
      }
    });
  }
}

/** Postgres adapter for the in-process crash-safe `OutboxRelay` (§4.2). */
export class PgOutboxStore implements OutboxStore {
  private readonly writePool: Pool;

  constructor(writePool: Pool) {
    this.writePool = writePool;
  }

  async fetchUnpublished(limit: number): Promise<OutboxRow[]> {
    const res = await this.writePool.query<{
      id: string | number;
      event: string;
      payload: Record<string, unknown>;
      hcs_topic: string;
    }>(
      `SELECT id, event, payload, hcs_topic
         FROM ledger_outbox
        WHERE published_at IS NULL
        ORDER BY id ASC
        LIMIT $1`,
      [limit],
    );
    return res.rows.map((r) => ({
      id: Number(r.id),
      event: r.event,
      payload: r.payload,
      hcs_topic: r.hcs_topic,
    }));
  }

  async markPublished(id: number, hcsSeq: number): Promise<void> {
    await this.writePool.query(
      `UPDATE ledger_outbox
          SET hcs_seq = $1,
              published_at = now()
        WHERE id = $2`,
      [hcsSeq, id],
    );
  }
}

export function resolveMarketAgentBoundsFromEnv(
  env: Record<string, string | undefined> = process.env,
): MarketAgentBounds {
  const numOr = (key: string, fallback: number): number => {
    const raw = env[key]?.trim();
    if (!raw) return fallback;
    const n = Number(raw);
    return Number.isSafeInteger(n) ? n : fallback;
  };
  const bigOr = (key: string, fallback: bigint): bigint => {
    const raw = env[key]?.trim();
    if (!raw) return fallback;
    return BigInt(raw);
  };

  const lowBalance = bigOr(
    'LOW_BALANCE_THRESHOLD_TINYBARS',
    DEFAULT_MARKET_AGENT_BOUNDS.balanceFloorTinybars,
  );

  return {
    quotePriceMinTinybars: bigOr(
      'QUOTE_PRICE_MIN_TINYBARS',
      DEFAULT_MARKET_AGENT_BOUNDS.quotePriceMinTinybars,
    ),
    quotePriceMaxTinybars: bigOr(
      'QUOTE_PRICE_MAX_TINYBARS',
      DEFAULT_MARKET_AGENT_BOUNDS.quotePriceMaxTinybars,
    ),
    quotePriceStepTinybars: bigOr(
      'QUOTE_PRICE_STEP_TINYBARS',
      DEFAULT_MARKET_AGENT_BOUNDS.quotePriceStepTinybars,
    ),
    feeDefaultBps: numOr('FEE_DEFAULT_BPS', DEFAULT_MARKET_AGENT_BOUNDS.feeDefaultBps),
    minFeeBps: numOr('MIN_FEE_BPS', DEFAULT_MARKET_AGENT_BOUNDS.minFeeBps),
    maxFeeBps: numOr('MAX_FEE_BPS', DEFAULT_MARKET_AGENT_BOUNDS.maxFeeBps),
    feeStepBps: numOr('FEE_STEP_BPS', DEFAULT_MARKET_AGENT_BOUNDS.feeStepBps),
    minIntervalMs:
      numOr(
        'FEE_MIN_INTERVAL_MINUTES',
        Math.round(DEFAULT_MARKET_AGENT_BOUNDS.minIntervalMs / 60_000),
      ) * 60_000,
    balanceFloorTinybars: bigOr('MARKET_BALANCE_FLOOR_TINYBARS', lowBalance),
    lowRunwayBalanceTinybars: bigOr(
      'MARKET_LOW_RUNWAY_TINYBARS',
      DEFAULT_MARKET_AGENT_BOUNDS.lowRunwayBalanceTinybars,
    ),
    minRunwayDays: numOr('MARKET_MIN_RUNWAY_DAYS', DEFAULT_MARKET_AGENT_BOUNDS.minRunwayDays),
    workingBalanceTinybars: bigOr(
      'MARKET_WORKING_BALANCE_TINYBARS',
      DEFAULT_MARKET_AGENT_BOUNDS.workingBalanceTinybars,
    ),
    minSweepTinybars: bigOr(
      'MARKET_SWEEP_MIN_TINYBARS',
      DEFAULT_MARKET_AGENT_BOUNDS.minSweepTinybars,
    ),
    sweepFeeReserveTinybars: DEFAULT_MARKET_AGENT_BOUNDS.sweepFeeReserveTinybars,
    perTxMaxTinybars: bigOr('PER_TX_MAX_TINYBARS', DEFAULT_MARKET_AGENT_BOUNDS.perTxMaxTinybars),
    snapshotMinIntervalMs:
      numOr(
        'LEDGER_SNAPSHOT_MIN_MINUTES',
        Math.round((DEFAULT_MARKET_AGENT_BOUNDS.snapshotMinIntervalMs ?? 60 * 60_000) / 60_000),
      ) * 60_000,
  };
}

export function resolveLedgerTopicMapFromEnv(
  env: Record<string, string | undefined> = process.env,
): LedgerTopicMap {
  return {
    fees: env['HCS_TOPIC_FEES']?.trim() || undefined,
    costs: env['HCS_TOPIC_COSTS']?.trim() || undefined,
    'forecast-calls': env['HCS_TOPIC_FORECAST_CALLS']?.trim() || undefined,
    'agent-decisions': env['HCS_TOPIC_AGENT_DECISIONS']?.trim() || undefined,
  };
}

/**
 * Public read-only `/agent/ledger` builder: reads exclusively from Hedera Mirror Node + HCS
 * topics (never Postgres; §4.7, §4.12).
 */
export async function readPublicAgentLedger(params: {
  mirrorNode: Pick<
    MirrorNodeClient,
    'fetchAccountBalance' | 'fetchTopicMessages' | 'fetchAccountTransactions'
  > &
    Partial<Pick<MirrorNodeClient, 'fetchNetworkExchangeRate'>>;
  marketAccountId: string;
  treasuryAccountId?: string | undefined;
  usdcTokenId: string;
  topics: LedgerTopicMap;
  ourAccounts: ReadonlySet<string>;
  network?: 'testnet' | 'mainnet' | undefined;
  demoPeriodStartMs?: number | undefined;
}): Promise<Record<string, unknown>> {
  const network = params.network ?? 'testnet';
  const snapshot = await readMarketLedgerFromHedera(params);
  const hashscanBase = `https://hashscan.io/${network}`;

  return {
    network: snapshot.network,
    source: 'hedera_mirror_node_and_hcs',
    marketAccount: {
      accountId: snapshot.marketAccountId,
      balanceTinybars: snapshot.balanceTinybars.toString(),
      usdcUnits: snapshot.usdcBalanceUnits.toString(),
      hashscanUrl: `${hashscanBase}/account/${snapshot.marketAccountId}`,
    },
    treasuryAccount: snapshot.treasuryAccountId
      ? {
          accountId: snapshot.treasuryAccountId,
          balanceTinybars: snapshot.treasuryBalanceTinybars?.toString() ?? '0',
          hashscanUrl: `${hashscanBase}/account/${snapshot.treasuryAccountId}`,
        }
      : null,
    totals: {
      countedRecords: snapshot.countedRecords,
      excludedVerificationRecords: snapshot.excludedVerificationRecords,
      excludedInternalRecords: snapshot.excludedInternalRecords,
      revenueByAsset: serializeBigIntRecord(snapshot.revenueByAsset),
      costsByAsset: serializeBigIntRecord(snapshot.costsByAsset),
      setupTestingCostsByAsset: serializeBigIntRecord(snapshot.setupTestingCostsByAsset),
      operatingCostsByAsset: serializeBigIntRecord(snapshot.operatingCostsByAsset),
      trailing7dRevenueByAsset: serializeBigIntRecord(snapshot.trailingRevenueByAsset),
      trailing7dCostsByAsset: serializeBigIntRecord(snapshot.trailingCostsByAsset),
    },
    internalDemoOrders: {
      orderCount: snapshot.internalDemoOrders.orderCount,
      feesByAsset: serializeBigIntRecord(snapshot.internalDemoOrders.feesByAsset),
      costsByAsset: serializeBigIntRecord(snapshot.internalDemoOrders.costsByAsset),
      netByAsset: serializeBigIntRecord(snapshot.internalDemoOrders.netByAsset),
    },
    demoPeriod: {
      demoPeriodStart: snapshot.demoPeriod.demoPeriodStart,
      paidCallsCount: snapshot.demoPeriod.paidCallsCount,
      revenueByAsset: serializeBigIntRecord(snapshot.demoPeriod.revenueByAsset),
      operatingCostsByAsset: serializeBigIntRecord(snapshot.demoPeriod.operatingCostsByAsset),
      operatingNetByAsset: serializeBigIntRecord(snapshot.demoPeriod.operatingNetByAsset),
    },
    capital: {
      capitalTinybars: snapshot.capital.capitalTinybars.toString(),
      internalSelfTestTinybars: snapshot.capital.internalSelfTestTinybars.toString(),
      internalDemoFeesTinybars: snapshot.capital.internalDemoFeesTinybars.toString(),
      escrowReturnsTinybars: snapshot.capital.escrowReturnsTinybars.toString(),
      postDemoTopUpTinybars: snapshot.capital.postDemoTopUpTinybars.toString(),
      postDemoTopUpsDetected: snapshot.capital.postDemoTopUpsDetected,
      postDemoTopUpTxIds: snapshot.capital.postDemoTopUpTxIds,
      transfers: snapshot.capital.transfers.map((t) => ({
        txId: t.txId,
        hashscanUrl: t.hashscanUrl,
        consensusTimestamp: t.consensusTimestamp,
        txType: t.txType,
        category: t.category,
        fromAccounts: t.fromAccounts,
        amountTinybars: t.amountTinybars.toString(),
        afterDemoStart: t.afterDemoStart,
      })),
    },
    reconciliation: {
      startingBalanceTinybars: snapshot.reconciliation.startingBalanceTinybars.toString(),
      capitalTinybars: snapshot.reconciliation.capitalTinybars.toString(),
      internalSelfTestTinybars: snapshot.reconciliation.internalSelfTestTinybars.toString(),
      internalDemoFeesTinybars: snapshot.reconciliation.internalDemoFeesTinybars.toString(),
      escrowReturnsTinybars: snapshot.reconciliation.escrowReturnsTinybars.toString(),
      outsideRevenueTinybars: snapshot.reconciliation.outsideRevenueTinybars.toString(),
      costsTinybars: snapshot.reconciliation.costsTinybars.toString(),
      treasurySweepsTinybars: snapshot.reconciliation.treasurySweepsTinybars.toString(),
      expectedBalanceTinybars: snapshot.reconciliation.expectedBalanceTinybars.toString(),
      actualBalanceTinybars: snapshot.reconciliation.actualBalanceTinybars.toString(),
      differenceTinybars: snapshot.reconciliation.differenceTinybars.toString(),
      reconciled: snapshot.reconciliation.reconciled,
    },
    usdEstimate: snapshot.usdEstimate
      ? {
          isEstimate: snapshot.usdEstimate.isEstimate,
          usdcAssumedUsd: snapshot.usdEstimate.usdcAssumedUsd,
          hbarPriceUsd: snapshot.usdEstimate.hbarPriceUsd,
          rateTimestamp: snapshot.usdEstimate.rateTimestamp,
          outsideRevenueMicroUsd: snapshot.usdEstimate.outsideRevenueMicroUsd.toString(),
          costsMicroUsd: snapshot.usdEstimate.costsMicroUsd.toString(),
          netMicroUsd: snapshot.usdEstimate.netMicroUsd.toString(),
          outsideRevenueUsd: snapshot.usdEstimate.outsideRevenueUsd,
          costsUsd: snapshot.usdEstimate.costsUsd,
          netUsd: snapshot.usdEstimate.netUsd,
          demoOperatingRevenueUsd: snapshot.usdEstimate.demoOperatingRevenueUsd,
          demoOperatingCostsUsd: snapshot.usdEstimate.demoOperatingCostsUsd,
          demoOperatingNetUsd: snapshot.usdEstimate.demoOperatingNetUsd,
          revenuePerPaidCallUsd: snapshot.usdEstimate.revenuePerPaidCallUsd,
          operatingCostPerPaidCallUsd: snapshot.usdEstimate.operatingCostPerPaidCallUsd,
        }
      : null,
    recentEntries: snapshot.recentEntries,
  };
}

export { parseDemoPeriodStartMs };

export type MarketLoopTickResult = Awaited<ReturnType<MarketAgentController['runCycle']>> | null;

export interface InProcessMarketLoopHandle {
  runTickOnce: () => Promise<MarketLoopTickResult>;
  flushOutbox: () => Promise<void>;
  start: () => void;
  stop: () => void;
}

/** Build the scheduled in-process OutboxRelay + MarketAgentController loop (§4.2, §4.12, §16). */
export function createInProcessMarketLoop(params: {
  writePool: Pool;
  readPool: Pool;
  mirrorNode: MirrorNodeClient;
  signer: HederaSigner;
  marketAccountId: string;
  treasuryAccountId?: string | undefined;
  usdcTokenId: string;
  ourAccounts: ReadonlySet<string>;
  baseQuotePriceTinybars: bigint;
  env?: Record<string, string | undefined> | undefined;
  intervalMs?: number | undefined;
  onAfterCycle?: (() => Promise<unknown>) | undefined;
}): InProcessMarketLoopHandle {
  const env = params.env ?? process.env;
  const network: 'testnet' | 'mainnet' =
    env['HEDERA_NETWORK']?.trim() === 'mainnet' ? 'mainnet' : 'testnet';
  const hederaClient = network === 'mainnet' ? Client.forMainnet() : Client.forTestnet();
  const hcsFeeDest =
    env['HCS_TOPIC_AGENT_DECISIONS']?.trim() ||
    env['HCS_TOPIC_COSTS']?.trim() ||
    params.marketAccountId;

  hederaClient.setOperatorWith(
    AccountId.fromString(params.marketAccountId),
    params.signer.getPublicKey('market'),
    (message) => {
      const key = params.signer.authorize({
        requestingService: 'market-loop-operator',
        reason: 'hedera_operator_tx_fee',
        role: 'market',
        txType: hcsFeeDest === params.treasuryAccountId ? 'treasury_sweep' : 'hcs_submit',
        destination: hcsFeeDest,
        asset: 'HCS',
      });
      return Promise.resolve(key.sign(message));
    },
  );

  const topicMap: Record<string, string> = {};
  for (const [k, envKey] of [
    ['sales', 'HCS_TOPIC_SALES'],
    ['orders', 'HCS_TOPIC_ORDERS'],
    ['fees', 'HCS_TOPIC_FEES'],
    ['costs', 'HCS_TOPIC_COSTS'],
    ['forecast-calls', 'HCS_TOPIC_FORECAST_CALLS'],
    ['agent-decisions', 'HCS_TOPIC_AGENT_DECISIONS'],
  ] as const) {
    const val = env[envKey]?.trim();
    if (val) topicMap[k] = val;
  }

  const hasSubmitKey = Boolean(env['HCS_SUBMIT_KEY']?.trim());
  const outboxRelay = hasSubmitKey
    ? new OutboxRelay({
        store: new PgOutboxStore(params.writePool),
        publisher: new HcsPublisher({
          transport: createSdkHcsTransport(hederaClient, params.signer),
          storeOversizedPayload: async (hash, payload) => {
            await params.writePool.query(
              `INSERT INTO ledger_payloads (hash, json) VALUES ($1, $2::jsonb) ON CONFLICT (hash) DO NOTHING`,
              [hash, JSON.stringify(payload)],
            );
          },
        }),
        topicMap,
      })
    : null;

  const bounds = resolveMarketAgentBoundsFromEnv(env);
  const store = new PgMarketStateStore(params.writePool, params.readPool);
  const controller = new MarketAgentController({
    mirrorNode: params.mirrorNode,
    signer: params.signer,
    store,
    marketAccountId: params.marketAccountId,
    treasuryAccountId: params.treasuryAccountId,
    usdcTokenId: params.usdcTokenId,
    topics: resolveLedgerTopicMapFromEnv(env),
    ourAccounts: params.ourAccounts,
    baseQuotePriceTinybars: params.baseQuotePriceTinybars,
    bounds,
    llmConfig: {
      apiKey: env['LLM_API_KEY'],
      provider: env['LLM_PROVIDER'],
      model: env['LLM_MODEL'],
      cheapModel: env['LLM_CHEAP_MODEL'],
    },
    executeSweep: ({ treasuryAccountId, amountTinybars, signer }) =>
      defaultHederaTreasurySweepExecutor({
        marketAccountId: params.marketAccountId,
        treasuryAccountId,
        amountTinybars,
        signer,
        client: hederaClient,
      }),
    network,
  });

  const intervalSec = Number(
    env['MARKET_LOOP_INTERVAL_SECONDS']?.trim() || String(DEFAULT_MARKET_LOOP_INTERVAL_SECONDS),
  );
  const intervalMs =
    params.intervalMs ??
    (Number.isFinite(intervalSec) && intervalSec >= 10
      ? intervalSec * 1000
      : DEFAULT_MARKET_LOOP_INTERVAL_SECONDS * 1000);

  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;

  const runTickOnce = async (): Promise<MarketLoopTickResult> => {
    if (running) return null;
    running = true;
    try {
      if (outboxRelay) {
        await outboxRelay.runOnce();
      }
      const cycleResult = await controller.runCycle();
      if (params.onAfterCycle) {
        await params.onAfterCycle();
      }
      if (outboxRelay) {
        await outboxRelay.runOnce();
      }
      return cycleResult;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Market loop cycle error';
      process.stderr.write(`[market-loop] ${msg}\n`);
      return null;
    } finally {
      running = false;
    }
  };

  const flushOutbox = async (): Promise<void> => {
    if (outboxRelay) {
      await outboxRelay.runOnce();
    }
  };

  return {
    runTickOnce,
    flushOutbox,
    start: () => {
      if (timer !== null) return;
      void runTickOnce();
      timer = setInterval(() => {
        void runTickOnce();
      }, intervalMs);
      timer.unref();
    },
    stop: () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      hederaClient.close();
    },
  };
}
