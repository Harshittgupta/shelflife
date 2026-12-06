import { createHash } from 'node:crypto';
import { AccountId, Client, Hbar, TransactionId, TransferTransaction } from '@hiero-ledger/sdk';
import {
  toMirrorTransactionId,
  type GenericHcsRecord,
  type HederaSigner,
  type HcsTopicName,
  type MirrorNodeClient,
} from '@shelflife/hedera';
import { readMarketLedgerFromHedera, type LedgerTopicMap } from './ledger.js';
import {
  MARKET_AGENT_ALLOWED_TOOLS,
  MARKET_EXPLAINER_PROMPT_VERSION,
  explainMarketDecision,
  type LlmExplainerConfig,
  type MarketAgentTool,
} from './prompts.js';

export interface MarketAgentBounds {
  quotePriceMinTinybars: bigint;
  quotePriceMaxTinybars: bigint;
  quotePriceStepTinybars: bigint;
  feeDefaultBps: number;
  minFeeBps: number;
  maxFeeBps: number;
  feeStepBps: number;
  minIntervalMs: number;
  balanceFloorTinybars: bigint;
  lowRunwayBalanceTinybars: bigint;
  minRunwayDays: number;
  workingBalanceTinybars: bigint;
  minSweepTinybars: bigint;
  sweepFeeReserveTinybars: bigint;
  perTxMaxTinybars: bigint;
  snapshotMinIntervalMs?: number | undefined;
}

export const DEFAULT_MARKET_AGENT_BOUNDS: MarketAgentBounds = {
  quotePriceMinTinybars: 50_000_000n, // 0.50 HBAR
  quotePriceMaxTinybars: 200_000_000n, // 2.00 HBAR
  quotePriceStepTinybars: 10_000_000n, // 0.10 HBAR
  feeDefaultBps: 200,
  minFeeBps: 100,
  maxFeeBps: 500,
  feeStepBps: 50,
  minIntervalMs: 30 * 60_000,
  balanceFloorTinybars: 100_000_000n, // 1.00 HBAR
  lowRunwayBalanceTinybars: 300_000_000n, // 3.00 HBAR
  minRunwayDays: 7,
  workingBalanceTinybars: 1_000_000_000n, // 10.00 HBAR
  minSweepTinybars: 50_000_000n, // 0.50 HBAR
  sweepFeeReserveTinybars: 500_000n, // 0.005 HBAR tx fee headroom
  perTxMaxTinybars: 1_000_000_000n, // 10.00 HBAR per tx cap
  snapshotMinIntervalMs: 60 * 60_000, // LEDGER_SNAPSHOT_MIN_MINUTES=60
};

export interface MarketDecisionInput {
  balanceTinybars: bigint;
  trailingRevenueByAsset: Record<string, bigint>;
  trailingCostsByAsset: Record<string, bigint>;
  currentQuotePriceTinybars: bigint;
  currentFeeBps: number;
  lastPriceStepAtMs: number | null;
  treasuryAccountId: string | null;
  nowMs: number;
}

export interface MarketDecisionResult {
  toolCall: MarketAgentTool;
  outcome:
    'raise_price_step' | 'hold_interval_or_cap' | 'pause_paid_sales' | 'sweep_treasury' | 'steady';
  lowRunway: boolean;
  priceRaised: boolean;
  nextQuotePriceTinybars: bigint;
  nextFeeBps: number;
  nextLastPriceStepAtMs: number | null;
  pausePaidSales: boolean;
  sweepAmountTinybars: bigint;
  inputsHash: string;
  reason: string;
}

function clampBigInt(value: bigint, min: bigint, max: bigint): bigint {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function clampInt(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function serializeAssetMap(map: Record<string, bigint>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(map).sort()) {
    const val = map[key];
    if (val !== undefined) out[key] = val.toString();
  }
  return out;
}

/**
 * Pure deterministic Market Agent & Treasury Controller decision function (§4.12).
 * Evaluates in strict order:
 * 1) Low runway -> raise QUOTE price & fee by one step within band + min interval
 * 2) Balance below floor -> pause paid x402 sales gracefully
 * 3) Balance above working balance -> sweep surplus cleanly without ever dipping below working balance
 */
export function evaluateMarketAgentCycle(
  input: MarketDecisionInput,
  bounds: MarketAgentBounds = DEFAULT_MARKET_AGENT_BOUNDS,
): MarketDecisionResult {
  if (
    bounds.quotePriceMinTinybars <= 0n ||
    bounds.quotePriceMaxTinybars < bounds.quotePriceMinTinybars
  ) {
    throw new Error('Invalid QUOTE price bounds');
  }
  if (bounds.minFeeBps < 0 || bounds.maxFeeBps < bounds.minFeeBps) {
    throw new Error('Invalid fee bps bounds');
  }

  const hbarCost7d = input.trailingCostsByAsset['HBAR'] ?? 0n;
  const dailyBurn = hbarCost7d > 0n ? (hbarCost7d / 7n > 0n ? hbarCost7d / 7n : 1n) : 0n;
  const lowRunway =
    input.balanceTinybars < bounds.lowRunwayBalanceTinybars ||
    (dailyBurn > 0n && input.balanceTinybars < dailyBurn * BigInt(bounds.minRunwayDays));

  let nextQuotePriceTinybars = clampBigInt(
    input.currentQuotePriceTinybars,
    bounds.quotePriceMinTinybars,
    bounds.quotePriceMaxTinybars,
  );
  let nextFeeBps = clampInt(input.currentFeeBps, bounds.minFeeBps, bounds.maxFeeBps);
  let nextLastPriceStepAtMs = input.lastPriceStepAtMs;
  let priceRaised = false;
  let holdReason: string | null = null;

  // 1. Low runway -> raise QUOTE price one step (respecting band and minimum interval)
  if (lowRunway) {
    const intervalElapsed =
      input.lastPriceStepAtMs === null ||
      input.nowMs - input.lastPriceStepAtMs >= bounds.minIntervalMs;

    if (!intervalElapsed) {
      holdReason = `Runway low (${input.balanceTinybars.toString()} tinybars) but min interval (${String(Math.round(bounds.minIntervalMs / 60_000))}m) has not elapsed`;
    } else {
      const candidateQuote = clampBigInt(
        nextQuotePriceTinybars + bounds.quotePriceStepTinybars,
        bounds.quotePriceMinTinybars,
        bounds.quotePriceMaxTinybars,
      );
      const candidateFee = clampInt(
        nextFeeBps + bounds.feeStepBps,
        bounds.minFeeBps,
        bounds.maxFeeBps,
      );
      if (candidateQuote > nextQuotePriceTinybars || candidateFee > nextFeeBps) {
        nextQuotePriceTinybars = candidateQuote;
        nextFeeBps = candidateFee;
        nextLastPriceStepAtMs = input.nowMs;
        priceRaised = true;
      } else {
        holdReason = `Runway low (${input.balanceTinybars.toString()} tinybars) and price/fee already at band ceiling (${nextQuotePriceTinybars.toString()} tinybars / ${String(nextFeeBps)} bps)`;
      }
    }
  }

  // 2. Balance below floor -> pause paid sales gracefully
  const pausePaidSales = input.balanceTinybars < bounds.balanceFloorTinybars;

  // 3. Balance above working balance -> sweep surplus to treasury without dipping below working balance
  let sweepAmountTinybars = 0n;
  if (
    !pausePaidSales &&
    input.treasuryAccountId &&
    input.balanceTinybars > bounds.workingBalanceTinybars
  ) {
    const rawSurplus = input.balanceTinybars - bounds.workingBalanceTinybars;
    const netSurplus =
      rawSurplus > bounds.sweepFeeReserveTinybars
        ? rawSurplus - bounds.sweepFeeReserveTinybars
        : 0n;
    const capped = netSurplus > bounds.perTxMaxTinybars ? bounds.perTxMaxTinybars : netSurplus;
    if (
      capped >= bounds.minSweepTinybars &&
      input.balanceTinybars - capped - bounds.sweepFeeReserveTinybars >=
        bounds.workingBalanceTinybars
    ) {
      sweepAmountTinybars = capped;
    }
  }

  let toolCall: MarketAgentTool = 'publish_report';
  let outcome: MarketDecisionResult['outcome'] = 'steady';
  const reasonParts: string[] = [];

  if (priceRaised) {
    toolCall = 'adjust_fee_within_band';
    outcome = 'raise_price_step';
    reasonParts.push(
      `Low runway at ${input.balanceTinybars.toString()} tinybars; raised QUOTE price to ${nextQuotePriceTinybars.toString()} tinybars and fee to ${String(nextFeeBps)} bps`,
    );
  } else if (holdReason) {
    outcome = 'hold_interval_or_cap';
    reasonParts.push(holdReason);
  }

  if (pausePaidSales) {
    outcome = 'pause_paid_sales';
    reasonParts.push(
      `Market agent low balance: ${input.balanceTinybars.toString()} tinybars is below floor ${bounds.balanceFloorTinybars.toString()}; pausing paid sales`,
    );
  } else if (sweepAmountTinybars > 0n) {
    outcome = 'sweep_treasury';
    reasonParts.push(
      `Sweeping ${sweepAmountTinybars.toString()} tinybars surplus to treasury ${input.treasuryAccountId ?? ''} while keeping working balance >= ${bounds.workingBalanceTinybars.toString()}`,
    );
  } else if (reasonParts.length === 0) {
    reasonParts.push(
      `Balance ${input.balanceTinybars.toString()} tinybars within normal operating band (${bounds.balanceFloorTinybars.toString()}..${bounds.workingBalanceTinybars.toString()})`,
    );
  }

  const inputsHash = createHash('sha256')
    .update(
      JSON.stringify({
        balanceTinybars: input.balanceTinybars.toString(),
        trailingRevenueByAsset: serializeAssetMap(input.trailingRevenueByAsset),
        trailingCostsByAsset: serializeAssetMap(input.trailingCostsByAsset),
        currentQuotePriceTinybars: input.currentQuotePriceTinybars.toString(),
        currentFeeBps: input.currentFeeBps,
        lastPriceStepAtMs: input.lastPriceStepAtMs,
        treasuryAccountId: input.treasuryAccountId,
      }),
    )
    .digest('hex');

  return {
    toolCall,
    outcome,
    lowRunway,
    priceRaised,
    nextQuotePriceTinybars,
    nextFeeBps,
    nextLastPriceStepAtMs,
    pausePaidSales,
    sweepAmountTinybars,
    inputsHash,
    reason: reasonParts.join('; '),
  };
}

export interface PersistedMarketAgentState {
  quotePriceTinybars: bigint;
  feeBps: number;
  lastPriceStepAtMs: number | null;
  lastLedgerFingerprint: string | null;
  lastSnapshotAtMs?: number | null | undefined;
  wasLowBalancePaused?: boolean | undefined;
}

export interface MarketOutboxEnqueue {
  event: string;
  hcsTopic: HcsTopicName;
  payload: GenericHcsRecord;
}

export interface MarketStateStore {
  loadState: (defaults: {
    quotePriceTinybars: bigint;
    feeBps: number;
  }) => Promise<PersistedMarketAgentState>;
  persistCycle: (params: {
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
    outboxEvents: readonly MarketOutboxEnqueue[];
    nowMs: number;
  }) => Promise<void>;
}

export type SweepExecutor = (params: {
  treasuryAccountId: string;
  amountTinybars: bigint;
  signer: HederaSigner;
}) => Promise<string>;

export async function defaultHederaTreasurySweepExecutor(params: {
  marketAccountId: string;
  treasuryAccountId: string;
  amountTinybars: bigint;
  signer: HederaSigner;
  client: Client;
}): Promise<string> {
  const tx = new TransferTransaction()
    .addHbarTransfer(params.marketAccountId, Hbar.fromTinybars((-params.amountTinybars).toString()))
    .addHbarTransfer(params.treasuryAccountId, Hbar.fromTinybars(params.amountTinybars.toString()))
    .setTransactionId(TransactionId.generate(AccountId.fromString(params.marketAccountId)))
    .freezeWith(params.client);

  const signed = await params.signer.authorizeAndSignTransaction(
    {
      requestingService: 'market-agent-controller',
      reason: `treasury_sweep:${params.treasuryAccountId}`,
      role: 'market',
      txType: 'treasury_sweep',
      destination: params.treasuryAccountId,
      asset: 'HBAR',
      amountBaseUnits: params.amountTinybars,
    },
    tx,
  );

  const response = await signed.execute(params.client);
  const receipt = await response.getReceipt(params.client);
  if (receipt.status.toString() !== 'SUCCESS') {
    throw new Error(`Treasury sweep failed with status ${receipt.status.toString()}`);
  }
  return toMirrorTransactionId(response.transactionId.toString());
}

export interface MarketAgentControllerConfig {
  mirrorNode: Pick<
    MirrorNodeClient,
    'fetchAccountBalance' | 'fetchTopicMessages' | 'fetchAccountTransactions'
  >;
  signer: HederaSigner;
  store: MarketStateStore;
  marketAccountId: string;
  treasuryAccountId?: string | undefined;
  usdcTokenId: string;
  topics: LedgerTopicMap;
  ourAccounts: ReadonlySet<string>;
  baseQuotePriceTinybars: bigint;
  bounds?: MarketAgentBounds | undefined;
  llmConfig?: LlmExplainerConfig | undefined;
  llmGenerate?: typeof explainMarketDecision | undefined;
  executeSweep?: SweepExecutor | undefined;
  publishEveryCycle?: boolean | undefined;
  network?: 'testnet' | 'mainnet' | undefined;
  nowMs?: (() => number) | undefined;
}

export interface MarketCycleRunResult {
  skippedConcurrent: boolean;
  decision: MarketDecisionResult | null;
  sweepTxId: string | null;
  explanation: string | null;
  ledgerPublished: boolean;
}

/**
 * Restart-safe, single-flight in-process Market Agent Controller (§4.3, §4.12).
 */
export class MarketAgentController {
  private readonly cfg: MarketAgentControllerConfig;
  private readonly bounds: MarketAgentBounds;
  private readonly nowFn: () => number;
  private inFlight = false;

  constructor(config: MarketAgentControllerConfig) {
    this.cfg = config;
    this.bounds = config.bounds ?? DEFAULT_MARKET_AGENT_BOUNDS;
    this.nowFn = config.nowMs ?? (() => Date.now());
  }

  async runCycle(): Promise<MarketCycleRunResult> {
    if (this.inFlight) {
      return {
        skippedConcurrent: true,
        decision: null,
        sweepTxId: null,
        explanation: null,
        ledgerPublished: false,
      };
    }
    this.inFlight = true;

    try {
      const nowMs = this.nowFn();
      const ts = new Date(nowMs).toISOString();
      const state = await this.cfg.store.loadState({
        quotePriceTinybars: this.cfg.baseQuotePriceTinybars,
        feeBps: this.bounds.feeDefaultBps,
      });

      const ledger = await readMarketLedgerFromHedera({
        mirrorNode: this.cfg.mirrorNode,
        marketAccountId: this.cfg.marketAccountId,
        treasuryAccountId: this.cfg.treasuryAccountId,
        usdcTokenId: this.cfg.usdcTokenId,
        topics: this.cfg.topics,
        ourAccounts: this.cfg.ourAccounts,
        network: this.cfg.network,
        nowMs,
      });

      const decision = evaluateMarketAgentCycle(
        {
          balanceTinybars: ledger.balanceTinybars,
          trailingRevenueByAsset: ledger.trailingRevenueByAsset,
          trailingCostsByAsset: ledger.trailingCostsByAsset,
          currentQuotePriceTinybars: state.quotePriceTinybars,
          currentFeeBps: state.feeBps,
          lastPriceStepAtMs: state.lastPriceStepAtMs,
          treasuryAccountId: ledger.treasuryAccountId,
          nowMs,
        },
        this.bounds,
      );

      // Assert static tool allow-list (§4.3)
      if (!MARKET_AGENT_ALLOWED_TOOLS.includes(decision.toolCall)) {
        throw new Error(`Tool "${decision.toolCall}" is not in MARKET_AGENT_ALLOWED_TOOLS`);
      }

      let sweepTxId: string | null = null;
      if (decision.sweepAmountTinybars > 0n && ledger.treasuryAccountId && this.cfg.executeSweep) {
        sweepTxId = await this.cfg.executeSweep({
          treasuryAccountId: ledger.treasuryAccountId,
          amountTinybars: decision.sweepAmountTinybars,
          signer: this.cfg.signer,
        });
      }

      const wasPaused = state.wasLowBalancePaused ?? false;
      const pauseTransition = decision.pausePaidSales !== wasPaused;
      const resumedFromPause = wasPaused && !decision.pausePaidSales;
      const actionTaken =
        decision.priceRaised || pauseTransition || decision.sweepAmountTinybars > 0n;

      const outboxEvents: MarketOutboxEnqueue[] = [];

      // Log material Mirror Node external/escrow costs not yet in HCS (never self-trigger on HCS submit fees)
      for (const uc of ledger.unloggedCosts) {
        if (uc.category === 'network_fee') continue;
        outboxEvents.push({
          event: 'market_cost_observed',
          hcsTopic: 'costs',
          payload: {
            v: 1,
            type: 'cost',
            category: uc.category,
            asset: 'HBAR',
            amount: uc.tinybars.toString(),
            txRef: uc.txId,
            payerAccount: this.cfg.marketAccountId,
            ts: uc.ts,
          },
        });
      }

      const revenueSer = serializeAssetMap(ledger.trailingRevenueByAsset);
      const costsSer = serializeAssetMap(ledger.trailingCostsByAsset);
      const totalsFingerprint = JSON.stringify({
        rev: revenueSer,
        cost: costsSer,
      });
      const baselineFingerprint =
        state.lastLedgerFingerprint ?? JSON.stringify({ rev: {}, cost: {} });
      const totalsChanged = totalsFingerprint !== baselineFingerprint;
      const snapshotMinIntervalMs = this.bounds.snapshotMinIntervalMs ?? 60 * 60_000;
      const snapshotIntervalElapsed =
        state.lastSnapshotAtMs === undefined ||
        state.lastSnapshotAtMs === null ||
        nowMs - state.lastSnapshotAtMs >= snapshotMinIntervalMs;

      const shouldPublishLedger =
        this.cfg.publishEveryCycle === true || (totalsChanged && snapshotIntervalElapsed);

      if (shouldPublishLedger) {
        outboxEvents.push({
          event: 'market_fees_ledger',
          hcsTopic: 'fees',
          payload: {
            v: 1,
            type: 'ledger_summary',
            book: 'revenue',
            periodDays: 7,
            balanceTinybars: ledger.balanceTinybars.toString(),
            usdcBalanceUnits: ledger.usdcBalanceUnits.toString(),
            revenueByAsset: revenueSer,
            quotePriceTinybars: decision.nextQuotePriceTinybars.toString(),
            feeBps: decision.nextFeeBps,
            ts,
          },
        });
        outboxEvents.push({
          event: 'market_costs_ledger',
          hcsTopic: 'costs',
          payload: {
            v: 1,
            type: 'ledger_summary',
            book: 'costs',
            periodDays: 7,
            balanceTinybars: ledger.balanceTinybars.toString(),
            costsByAsset: costsSer,
            ...(sweepTxId
              ? { sweepTxId, sweepTinybars: decision.sweepAmountTinybars.toString() }
              : {}),
            ts,
          },
        });
      }

      let explanation: string | null = null;
      let loggedDecisionRow: {
        agent: string;
        promptVersion: string;
        inputsHash: string;
        toolCall: string;
        outcome: string;
      } | null = null;

      // Only log to agent_decisions and agent-decisions HCS topic when an action actually occurs
      if (actionTaken) {
        const loggedOutcome =
          resumedFromPause && decision.outcome === 'steady'
            ? 'resume_paid_sales'
            : decision.outcome;
        const loggedReason = resumedFromPause
          ? `Balance ${ledger.balanceTinybars.toString()} tinybars recovered above floor; resuming paid sales`
          : decision.reason;

        const explainFn = this.cfg.llmGenerate ?? explainMarketDecision;
        explanation = await explainFn({
          config: this.cfg.llmConfig ?? {},
          decision: {
            outcome: loggedOutcome,
            actions: [decision.toolCall],
            balanceTinybars: ledger.balanceTinybars.toString(),
            trailingRevenueTinybars: (ledger.trailingRevenueByAsset['HBAR'] ?? 0n).toString(),
            trailingCostsTinybars: (ledger.trailingCostsByAsset['HBAR'] ?? 0n).toString(),
            quotePriceTinybars: decision.nextQuotePriceTinybars.toString(),
            feeBps: decision.nextFeeBps,
            sweepAmountTinybars: decision.sweepAmountTinybars.toString(),
            salesPaused: decision.pausePaidSales,
            reason: loggedReason,
          },
        });

        loggedDecisionRow = {
          agent: 'market',
          promptVersion: MARKET_EXPLAINER_PROMPT_VERSION,
          inputsHash: decision.inputsHash,
          toolCall: decision.toolCall,
          outcome: loggedOutcome,
        };

        outboxEvents.push({
          event: 'agent_decision',
          hcsTopic: 'agent-decisions',
          payload: {
            v: 1,
            type: 'agent_decision',
            event: 'market_treasury_cycle',
            agent: 'market',
            promptVersion: MARKET_EXPLAINER_PROMPT_VERSION,
            inputsHash: decision.inputsHash,
            toolCall: decision.toolCall,
            outcome: loggedOutcome,
            balanceTinybars: ledger.balanceTinybars.toString(),
            trailingRevenueByAsset: revenueSer,
            trailingCostsByAsset: costsSer,
            quotePriceTinybars: decision.nextQuotePriceTinybars.toString(),
            feeBps: decision.nextFeeBps,
            salesPaused: decision.pausePaidSales,
            sweepTinybars: decision.sweepAmountTinybars.toString(),
            ...(sweepTxId ? { txRef: sweepTxId } : {}),
            ...(explanation ? { explanation } : {}),
            reason: loggedReason,
            ts,
          },
        });
      }

      await this.cfg.store.persistCycle({
        nextState: {
          quotePriceTinybars: decision.nextQuotePriceTinybars,
          feeBps: decision.nextFeeBps,
          lastPriceStepAtMs: decision.nextLastPriceStepAtMs,
          lastLedgerFingerprint: shouldPublishLedger
            ? totalsFingerprint
            : (state.lastLedgerFingerprint ?? null),
          lastSnapshotAtMs: shouldPublishLedger ? nowMs : (state.lastSnapshotAtMs ?? null),
          wasLowBalancePaused: decision.pausePaidSales,
        },
        pausePaidSales: decision.pausePaidSales,
        pauseReason: decision.pausePaidSales ? decision.reason : null,
        agentDecisionRow: loggedDecisionRow,
        outboxEvents,
        nowMs,
      });

      return {
        skippedConcurrent: false,
        decision,
        sweepTxId,
        explanation,
        ledgerPublished: shouldPublishLedger,
      };
    } finally {
      this.inFlight = false;
    }
  }
}
