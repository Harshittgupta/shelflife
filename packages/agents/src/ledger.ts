import {
  computeLedgerUsdEstimate,
  isCountedLedgerRecord,
  summarizeRevenueAndCosts,
  toMirrorTransactionId,
  type DecodedTopicMessage,
  type HcsTopicName,
  type MirrorNodeClient,
  type MirrorTransaction,
  type UsdLedgerEstimate,
} from '@shelflife/hedera';

export const DEFAULT_DEMO_PERIOD_START = '2026-12-06T05:00:00Z';

/**
 * Known setup/verification transactions paid by `0.0.11747969` during development & Step 7
 * (failed dev `TOKENASSOCIATE` + pre-demo HBAR escrow verification `0.0.11749999` / `0.0.11750040` / `0.0.11750047`).
 */
export const KNOWN_SETUP_TESTING_TX_IDS: ReadonlySet<string> = new Set([
  '0.0.11747969-1796495841-983588705',
  '0.0.11747969-1796495851-253260662',
  '0.0.11747969-1796495890-645353457',
  '0.0.11747969-1796495897-011500290',
  '0.0.11747969-1796496048-894827520',
  '0.0.11747969-1796496063-296170355',
  '0.0.11747969-1796496097-528898140',
  '0.0.11747969-1796496103-441391913',
]);

export type LedgerCostKind = 'setup_testing' | 'operating' | 'internal_demo_order';

export function parseDemoPeriodStartMs(raw: string | undefined): number {
  const trimmed = raw?.trim();
  const parsed = trimmed ? Date.parse(trimmed) : NaN;
  return Number.isFinite(parsed) ? parsed : Date.parse(DEFAULT_DEMO_PERIOD_START);
}

/**
 * Deterministic classifier separating one-time setup/testing expenses and internal demo orders
 * from ongoing operating costs (§4.14).
 */
export function classifyLedgerCostKind(params: {
  txId?: string | null | undefined;
  txResult?: string | undefined;
  category?: unknown;
  recordType?: unknown;
  recordEvent?: unknown;
  isInternalDemoOrder?: boolean | undefined;
  timestampMs: number;
  demoPeriodStartMs: number;
  setupTestingTxIds?: ReadonlySet<string> | undefined;
}): LedgerCostKind {
  if (params.txResult !== undefined && params.txResult !== 'SUCCESS') {
    return 'setup_testing';
  }
  if (
    params.recordType === 'system_check' ||
    params.recordEvent === 'hcs_relay_smoke_check' ||
    params.category === 'escrow_verify' ||
    params.category === 'setup'
  ) {
    return 'setup_testing';
  }
  const txSet = params.setupTestingTxIds ?? KNOWN_SETUP_TESTING_TX_IDS;
  if (params.txId && txSet.has(toMirrorTransactionId(params.txId))) {
    return 'setup_testing';
  }
  if (params.timestampMs > 0 && params.timestampMs < params.demoPeriodStartMs) {
    return 'setup_testing';
  }
  if (params.isInternalDemoOrder === true) {
    return 'internal_demo_order';
  }
  return 'operating';
}

export interface LedgerTopicMap {
  fees?: string | undefined;
  costs?: string | undefined;
  'forecast-calls'?: string | undefined;
  'agent-decisions'?: string | undefined;
}

export interface UnloggedMirrorCost {
  txId: string;
  tinybars: bigint;
  category: 'network_fee' | 'shopper_test' | 'escrow_create';
  costKind: LedgerCostKind;
  ts: string;
  timestampMs: number;
  inTrailingWindow: boolean;
}

export type MirrorInflowCategory =
  'seed' | 'top_up' | 'internal_self_test' | 'internal_demo_fee' | 'escrow_return';

export interface ClassifiedMirrorInflow {
  txId: string;
  hashscanUrl: string;
  consensusTimestamp: string;
  txType: string;
  category: MirrorInflowCategory;
  fromAccounts: string[];
  amountTinybars: bigint;
  afterDemoStart: boolean;
}

export interface MirrorCapitalSummary {
  capitalTinybars: bigint;
  internalSelfTestTinybars: bigint;
  internalDemoFeesTinybars: bigint;
  escrowReturnsTinybars: bigint;
  postDemoTopUpTinybars: bigint;
  postDemoTopUpsDetected: boolean;
  postDemoTopUpTxIds: string[];
  transfers: ClassifiedMirrorInflow[];
}

export interface InternalDemoOrdersSummary {
  orderCount: number;
  feesByAsset: Record<string, bigint>;
  costsByAsset: Record<string, bigint>;
  netByAsset: Record<string, bigint>;
}

export interface DemoPeriodOperatingSummary {
  demoPeriodStart: string;
  paidCallsCount: number;
  revenueByAsset: Record<string, bigint>;
  operatingCostsByAsset: Record<string, bigint>;
  operatingNetByAsset: Record<string, bigint>;
}

export interface LedgerReconciliation {
  startingBalanceTinybars: bigint;
  capitalTinybars: bigint;
  internalSelfTestTinybars: bigint;
  internalDemoFeesTinybars: bigint;
  escrowReturnsTinybars: bigint;
  outsideRevenueTinybars: bigint;
  costsTinybars: bigint;
  treasurySweepsTinybars: bigint;
  expectedBalanceTinybars: bigint;
  actualBalanceTinybars: bigint;
  differenceTinybars: bigint;
  reconciled: boolean;
}

export interface PublicLedgerEntry {
  topic: HcsTopicName;
  topicId: string;
  sequenceNumber: number;
  consensusTimestamp: string;
  hashscanTopicUrl: string;
  hashscanTxUrl: string | null;
  isExcluded: boolean;
  costKind?: LedgerCostKind | undefined;
  record: Record<string, unknown>;
}

export interface HederaMarketLedgerSnapshot {
  network: 'testnet' | 'mainnet';
  marketAccountId: string;
  treasuryAccountId: string | null;
  balanceTinybars: bigint;
  usdcBalanceUnits: bigint;
  treasuryBalanceTinybars: bigint | null;
  revenueByAsset: Record<string, bigint>;
  costsByAsset: Record<string, bigint>;
  setupTestingCostsByAsset: Record<string, bigint>;
  operatingCostsByAsset: Record<string, bigint>;
  internalDemoOrders: InternalDemoOrdersSummary;
  trailingRevenueByAsset: Record<string, bigint>;
  trailingCostsByAsset: Record<string, bigint>;
  demoPeriod: DemoPeriodOperatingSummary;
  countedRecords: number;
  excludedVerificationRecords: number;
  excludedInternalRecords: number;
  unloggedCosts: UnloggedMirrorCost[];
  capital: MirrorCapitalSummary;
  reconciliation: LedgerReconciliation;
  usdEstimate: UsdLedgerEstimate | null;
  recentEntries: PublicLedgerEntry[];
}

function hashscanBase(network: 'testnet' | 'mainnet'): string {
  return `https://hashscan.io/${network}`;
}

function parseTimestampMs(msg: DecodedTopicMessage): number {
  const recTs = msg.json && typeof msg.json['ts'] === 'string' ? Date.parse(msg.json['ts']) : NaN;
  if (Number.isFinite(recTs)) return recTs;
  const sec = Number(msg.consensus_timestamp.split('.')[0] ?? '0');
  return Number.isFinite(sec) && sec > 0 ? sec * 1000 : 0;
}

function resolveTxEventTimestampMs(txRef: string | null, msg: DecodedTopicMessage): number {
  if (txRef) {
    const parts = txRef.split('-');
    const sec = Number(parts[1] ?? '0');
    if (Number.isFinite(sec) && sec > 1_000_000_000) {
      return sec * 1000;
    }
  }
  return parseTimestampMs(msg);
}

function resolveTxRefsFromRecord(record: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const field of ['txRef', 'txId', 'sweepTxId', 'paymentRef']) {
    const val = record[field];
    if (typeof val !== 'string') continue;
    for (const part of val.split(',')) {
      const cleaned = part.trim();
      if (/^\d+\.\d+\.\d+[-@]\d+/.test(cleaned)) {
        out.push(toMirrorTransactionId(cleaned));
      }
    }
  }
  return out;
}

function isInternalDemoOrderRecord(
  record: Record<string, unknown>,
  ourAccounts: ReadonlySet<string>,
): boolean {
  if (record['internalDemoOrder'] === true) return true;
  const buyer = typeof record['buyerAccount'] === 'string' ? record['buyerAccount'].trim() : '';
  return buyer !== '' && ourAccounts.has(buyer);
}

function classifyMirrorLedgerFlows(params: {
  txs: readonly MirrorTransaction[];
  marketAccountId: string;
  treasuryAccountId: string | null;
  ourAccounts: ReadonlySet<string>;
  seenCostTxIds: ReadonlySet<string>;
  internalDemoCostTxIds: ReadonlySet<string>;
  internalDemoFeeTxIds: ReadonlySet<string>;
  excludedInternalTxIds: ReadonlySet<string>;
  countedRevenueTxIds: ReadonlySet<string>;
  cutoffMs: number;
  demoPeriodStartMs: number;
  setupTestingTxIds: ReadonlySet<string>;
  baseUrl: string;
}): {
  unloggedCosts: UnloggedMirrorCost[];
  inflows: MirrorCapitalSummary;
  treasurySweepsTinybars: bigint;
} {
  const unloggedCosts: UnloggedMirrorCost[] = [];
  const inflowTransfers: ClassifiedMirrorInflow[] = [];
  let capitalTinybars = 0n;
  let internalSelfTestTinybars = 0n;
  let internalDemoFeesTinybars = 0n;
  let escrowReturnsTinybars = 0n;
  let postDemoTopUpTinybars = 0n;
  const postDemoTopUpTxIds: string[] = [];
  let treasurySweepsTinybars = 0n;

  for (const tx of params.txs) {
    const normId = toMirrorTransactionId(tx.transaction_id);
    const sec = Number(tx.consensus_timestamp.split('.')[0] ?? '0');
    const txMs = Number.isFinite(sec) ? sec * 1000 : 0;
    const inTrailingWindow = txMs === 0 || txMs >= params.cutoffMs;
    const afterDemoStart = txMs > 0 && txMs >= params.demoPeriodStartMs;
    const ts = new Date(txMs || Date.now()).toISOString();

    const transfers = tx.transfers ?? [];
    const marketDelta = transfers
      .filter((t) => t.account === params.marketAccountId)
      .reduce((acc, t) => acc + BigInt(t.amount), 0n);

    if (marketDelta > 0n && tx.result === 'SUCCESS') {
      if (params.countedRevenueTxIds.has(normId)) {
        continue;
      }

      const senders = transfers
        .filter(
          (t) =>
            t.amount < 0 &&
            t.account !== params.marketAccountId &&
            !/^0\.0\.(\d{1,3})$/.test(t.account),
        )
        .map((t) => ({ account: t.account, amount: BigInt(-t.amount) }));

      let category: MirrorInflowCategory;
      if (params.internalDemoFeeTxIds.has(normId)) {
        category = 'internal_demo_fee';
        internalDemoFeesTinybars += marketDelta;
      } else if (params.excludedInternalTxIds.has(normId)) {
        category = 'internal_self_test';
        internalSelfTestTinybars += marketDelta;
      } else if (senders.some((s) => params.ourAccounts.has(s.account))) {
        category = tx.name === 'CRYPTOCREATEACCOUNT' ? 'seed' : 'top_up';
        capitalTinybars += marketDelta;
        if (afterDemoStart) {
          postDemoTopUpTinybars += marketDelta;
          postDemoTopUpTxIds.push(normId);
        }
      } else {
        category = 'escrow_return';
        escrowReturnsTinybars += marketDelta;
      }

      inflowTransfers.push({
        txId: normId,
        hashscanUrl: `${params.baseUrl}/transaction/${normId}`,
        consensusTimestamp: tx.consensus_timestamp,
        txType: tx.name,
        category,
        fromAccounts: senders.map((s) => s.account),
        amountTinybars: marketDelta,
        afterDemoStart,
      });
      continue;
    }

    if (marketDelta >= 0n) continue;
    const debited = -marketDelta;

    const isTreasurySweep =
      tx.result === 'SUCCESS' &&
      params.treasuryAccountId !== null &&
      transfers.some((t) => t.account === params.treasuryAccountId && t.amount > 0);
    if (isTreasurySweep) {
      treasurySweepsTinybars += debited;
      continue;
    }

    if (params.seenCostTxIds.has(normId)) continue;

    let category: 'network_fee' | 'shopper_test' | 'escrow_create' = 'network_fee';
    if (tx.name === 'CRYPTOCREATEACCOUNT' || tx.name === 'TOKENASSOCIATE') {
      category = 'escrow_create';
    } else if (
      transfers.some(
        (t) =>
          t.amount > 0 &&
          t.account !== params.marketAccountId &&
          !params.ourAccounts.has(t.account) &&
          !/^0\.0\.\d{1,4}$/.test(t.account),
      )
    ) {
      category = 'shopper_test';
    }

    const costKind = classifyLedgerCostKind({
      txId: normId,
      txResult: tx.result,
      category,
      isInternalDemoOrder: params.internalDemoCostTxIds.has(normId),
      timestampMs: txMs,
      demoPeriodStartMs: params.demoPeriodStartMs,
      setupTestingTxIds: params.setupTestingTxIds,
    });

    unloggedCosts.push({
      txId: normId,
      tinybars: debited,
      category,
      costKind,
      ts,
      timestampMs: txMs,
      inTrailingWindow,
    });
  }

  inflowTransfers.sort((a, b) => b.consensusTimestamp.localeCompare(a.consensusTimestamp));
  return {
    unloggedCosts,
    inflows: {
      capitalTinybars,
      internalSelfTestTinybars,
      internalDemoFeesTinybars,
      escrowReturnsTinybars,
      postDemoTopUpTinybars,
      postDemoTopUpsDetected: postDemoTopUpTxIds.length > 0,
      postDemoTopUpTxIds,
      transfers: inflowTransfers,
    },
    treasurySweepsTinybars,
  };
}

/**
 * Read market agent balances, counted HCS revenue/cost totals, recent entries, and unlogged
 * Mirror Node costs strictly from Hedera Mirror Node + HCS topics (never Postgres; §4.12).
 */
export async function readMarketLedgerFromHedera(params: {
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
  trailingWindowDays?: number | undefined;
  demoPeriodStartMs?: number | undefined;
  setupTestingTxIds?: ReadonlySet<string> | undefined;
  nowMs?: number | undefined;
}): Promise<HederaMarketLedgerSnapshot> {
  const network = params.network ?? 'testnet';
  const baseUrl = hashscanBase(network);
  const nowMs = params.nowMs ?? Date.now();
  const windowDays = params.trailingWindowDays ?? 7;
  const cutoffMs = nowMs - windowDays * 86_400_000;
  const demoPeriodStartMs = params.demoPeriodStartMs ?? Date.parse(DEFAULT_DEMO_PERIOD_START);
  const setupTestingTxIds = params.setupTestingTxIds ?? KNOWN_SETUP_TESTING_TX_IDS;
  const treasuryId = params.treasuryAccountId?.trim() || null;

  const [marketBal, treasuryBal, accountTxs, exchangeRate] = await Promise.all([
    params.mirrorNode.fetchAccountBalance(params.marketAccountId),
    treasuryId ? params.mirrorNode.fetchAccountBalance(treasuryId) : Promise.resolve(null),
    params.mirrorNode.fetchAccountTransactions(params.marketAccountId, {
      limit: 100,
      order: 'desc',
      maxPages: 25,
    }),
    params.mirrorNode.fetchNetworkExchangeRate
      ? params.mirrorNode.fetchNetworkExchangeRate().catch(() => null)
      : Promise.resolve(null),
  ]);

  const balanceTinybars = BigInt(marketBal?.balance ?? 0);
  const usdcEntry = marketBal?.tokens.find((t) => t.token_id === params.usdcTokenId);
  const usdcBalanceUnits = BigInt(usdcEntry?.balance ?? 0);
  const treasuryBalanceTinybars = treasuryBal !== null ? BigInt(treasuryBal.balance) : null;

  const topicEntries: Array<{ topic: HcsTopicName; topicId: string }> = [];
  for (const [topic, topicId] of [
    ['fees', params.topics.fees],
    ['costs', params.topics.costs],
    ['forecast-calls', params.topics['forecast-calls']],
    ['agent-decisions', params.topics['agent-decisions']],
  ] as const) {
    const cleaned = topicId?.trim();
    if (cleaned) {
      topicEntries.push({ topic, topicId: cleaned });
    }
  }

  const fetchedByTopic = await Promise.all(
    topicEntries.map(async (entry) => ({
      ...entry,
      messages: await params.mirrorNode.fetchTopicMessages(entry.topicId, {
        limit: 100,
        order: 'desc',
        maxPages: 25,
      }),
    })),
  );

  const ledgerRecords: Array<Record<string, unknown>> = [];
  const trailingRecords: Array<Record<string, unknown>> = [];
  const demoRevenueRecords: Array<Record<string, unknown>> = [];
  const setupTestingCostsByAsset: Record<string, bigint> = {};
  const operatingCostsByAsset: Record<string, bigint> = {};
  const demoOperatingCostsByAsset: Record<string, bigint> = {};
  const internalDemoFeesByAsset: Record<string, bigint> = {};
  const internalDemoCostsByAsset: Record<string, bigint> = {};
  const internalDemoOrderIds = new Set<string>();
  const seenCostTxIds = new Set<string>();
  const internalDemoCostTxIds = new Set<string>();
  const internalDemoFeeTxIds = new Set<string>();
  const excludedInternalTxIds = new Set<string>();
  const countedRevenueTxIds = new Set<string>();
  const recentEntries: PublicLedgerEntry[] = [];
  let demoPaidCallsCount = 0;

  for (const { topic, topicId, messages } of fetchedByTopic) {
    for (const msg of messages) {
      const rec = msg.json;
      if (!rec) continue;

      const txRefs = resolveTxRefsFromRecord(rec);
      const primaryTxRef = txRefs[0] ?? null;
      const eventMs = resolveTxEventTimestampMs(primaryTxRef, msg);
      if (rec['type'] === 'cost') {
        for (const ref of txRefs) seenCostTxIds.add(ref);
      }

      const payer = typeof rec['payerAccount'] === 'string' ? rec['payerAccount'] : '';
      const isInternalPayer =
        rec['isInternal'] === true ||
        rec['internal'] === true ||
        (payer !== '' && params.ourAccounts.has(payer));
      const isInternalDemo = isInternalDemoOrderRecord(rec, params.ourAccounts);
      const isExcluded =
        !isCountedLedgerRecord(rec) ||
        (rec['type'] === 'forecast_call' && isInternalPayer) ||
        (rec['type'] === 'fee' && (isInternalPayer || isInternalDemo));

      if (rec['type'] === 'forecast_call' && !isExcluded) {
        if (eventMs >= demoPeriodStartMs) {
          demoPaidCallsCount += 1;
        }
      }
      if (rec['type'] === 'forecast_call') {
        for (const ref of txRefs) {
          if (isInternalPayer) excludedInternalTxIds.add(ref);
          else if (isCountedLedgerRecord(rec)) countedRevenueTxIds.add(ref);
        }
      } else if (rec['type'] === 'fee' && isCountedLedgerRecord(rec)) {
        if (isInternalDemo) {
          for (const ref of txRefs) internalDemoFeeTxIds.add(ref);
          const ord = typeof rec['orderId'] === 'string' ? rec['orderId'] : '';
          if (ord) internalDemoOrderIds.add(ord);
          const asset = typeof rec['asset'] === 'string' ? rec['asset'] : 'HBAR';
          const rawAmt = rec['amount'];
          if (
            typeof rawAmt === 'string' ||
            typeof rawAmt === 'number' ||
            typeof rawAmt === 'bigint'
          ) {
            internalDemoFeesByAsset[asset] =
              (internalDemoFeesByAsset[asset] ?? 0n) + BigInt(rawAmt);
          }
        } else {
          for (const ref of txRefs) countedRevenueTxIds.add(ref);
        }
      }

      let costKind: LedgerCostKind | undefined;
      if (rec['type'] === 'cost' && isCountedLedgerRecord(rec) && rec['amount'] != null) {
        const asset = typeof rec['asset'] === 'string' ? rec['asset'] : 'HBAR';
        const rawAmt = rec['amount'];
        if (
          typeof rawAmt === 'string' ||
          typeof rawAmt === 'number' ||
          typeof rawAmt === 'bigint'
        ) {
          const amount = BigInt(rawAmt);
          costKind = classifyLedgerCostKind({
            txId: primaryTxRef,
            category: rec['category'],
            recordType: rec['type'],
            recordEvent: rec['event'],
            isInternalDemoOrder: isInternalDemo,
            timestampMs: eventMs,
            demoPeriodStartMs,
            setupTestingTxIds,
          });
          if (costKind === 'setup_testing') {
            setupTestingCostsByAsset[asset] = (setupTestingCostsByAsset[asset] ?? 0n) + amount;
          } else if (costKind === 'internal_demo_order') {
            for (const ref of txRefs) internalDemoCostTxIds.add(ref);
            const ord = typeof rec['orderId'] === 'string' ? rec['orderId'] : '';
            if (ord) internalDemoOrderIds.add(ord);
            internalDemoCostsByAsset[asset] = (internalDemoCostsByAsset[asset] ?? 0n) + amount;
          } else {
            operatingCostsByAsset[asset] = (operatingCostsByAsset[asset] ?? 0n) + amount;
            if (eventMs >= demoPeriodStartMs) {
              demoOperatingCostsByAsset[asset] = (demoOperatingCostsByAsset[asset] ?? 0n) + amount;
            }
          }
        }
      }

      if (topic !== 'agent-decisions') {
        ledgerRecords.push(rec);
        if (parseTimestampMs(msg) >= cutoffMs) {
          trailingRecords.push(rec);
        }
        if (
          eventMs >= demoPeriodStartMs &&
          (rec['type'] === 'fee' || rec['type'] === 'forecast_call')
        ) {
          demoRevenueRecords.push(rec);
        }
      }

      recentEntries.push({
        topic,
        topicId,
        sequenceNumber: msg.sequence_number,
        consensusTimestamp: msg.consensus_timestamp,
        hashscanTopicUrl: `${baseUrl}/topic/${topicId}`,
        hashscanTxUrl: primaryTxRef ? `${baseUrl}/transaction/${primaryTxRef}` : null,
        isExcluded,
        costKind,
        record: rec,
      });
    }
  }

  recentEntries.sort((a, b) => b.consensusTimestamp.localeCompare(a.consensusTimestamp));

  const flows = classifyMirrorLedgerFlows({
    txs: accountTxs,
    marketAccountId: params.marketAccountId,
    treasuryAccountId: treasuryId,
    ourAccounts: params.ourAccounts,
    seenCostTxIds,
    internalDemoCostTxIds,
    internalDemoFeeTxIds,
    excludedInternalTxIds,
    countedRevenueTxIds,
    cutoffMs,
    demoPeriodStartMs,
    setupTestingTxIds,
    baseUrl,
  });

  const fullSummary = summarizeRevenueAndCosts(ledgerRecords, params.ourAccounts);
  const trailingSummary = summarizeRevenueAndCosts(trailingRecords, params.ourAccounts);
  const demoRevenueSummary = summarizeRevenueAndCosts(demoRevenueRecords, params.ourAccounts);

  const costsByAsset = { ...fullSummary.costsByAsset };
  const trailingCostsByAsset = { ...trailingSummary.costsByAsset };
  for (const uc of flows.unloggedCosts) {
    costsByAsset['HBAR'] = (costsByAsset['HBAR'] ?? 0n) + uc.tinybars;
    if (uc.inTrailingWindow) {
      trailingCostsByAsset['HBAR'] = (trailingCostsByAsset['HBAR'] ?? 0n) + uc.tinybars;
    }
    if (uc.costKind === 'setup_testing') {
      setupTestingCostsByAsset['HBAR'] = (setupTestingCostsByAsset['HBAR'] ?? 0n) + uc.tinybars;
    } else if (uc.costKind === 'internal_demo_order') {
      internalDemoCostsByAsset['HBAR'] = (internalDemoCostsByAsset['HBAR'] ?? 0n) + uc.tinybars;
    } else {
      operatingCostsByAsset['HBAR'] = (operatingCostsByAsset['HBAR'] ?? 0n) + uc.tinybars;
      if (uc.timestampMs === 0 || uc.timestampMs >= demoPeriodStartMs) {
        demoOperatingCostsByAsset['HBAR'] = (demoOperatingCostsByAsset['HBAR'] ?? 0n) + uc.tinybars;
      }
    }
  }

  const internalDemoNetByAsset: Record<string, bigint> = {};
  for (const asset of new Set([
    ...Object.keys(internalDemoFeesByAsset),
    ...Object.keys(internalDemoCostsByAsset),
  ])) {
    internalDemoNetByAsset[asset] =
      (internalDemoFeesByAsset[asset] ?? 0n) - (internalDemoCostsByAsset[asset] ?? 0n);
  }

  const demoOperatingNetByAsset: Record<string, bigint> = {};
  for (const asset of new Set([
    ...Object.keys(demoRevenueSummary.revenueByAsset),
    ...Object.keys(demoOperatingCostsByAsset),
  ])) {
    demoOperatingNetByAsset[asset] =
      (demoRevenueSummary.revenueByAsset[asset] ?? 0n) - (demoOperatingCostsByAsset[asset] ?? 0n);
  }

  const outsideRevenueTinybars = fullSummary.revenueByAsset['HBAR'] ?? 0n;
  const totalCostsTinybars = costsByAsset['HBAR'] ?? 0n;
  const expectedBalanceTinybars =
    flows.inflows.capitalTinybars +
    flows.inflows.internalSelfTestTinybars +
    flows.inflows.internalDemoFeesTinybars +
    flows.inflows.escrowReturnsTinybars +
    outsideRevenueTinybars -
    totalCostsTinybars -
    flows.treasurySweepsTinybars;
  const differenceTinybars = balanceTinybars - expectedBalanceTinybars;

  const usdEstimate = exchangeRate
    ? computeLedgerUsdEstimate({
        revenueByAsset: fullSummary.revenueByAsset,
        costsByAsset,
        demoRevenueByAsset: demoRevenueSummary.revenueByAsset,
        demoOperatingCostsByAsset,
        demoPaidCallsCount,
        rate: exchangeRate,
      })
    : null;

  return {
    network,
    marketAccountId: params.marketAccountId,
    treasuryAccountId: treasuryId,
    balanceTinybars,
    usdcBalanceUnits,
    treasuryBalanceTinybars,
    revenueByAsset: fullSummary.revenueByAsset,
    costsByAsset,
    setupTestingCostsByAsset,
    operatingCostsByAsset,
    internalDemoOrders: {
      orderCount: internalDemoOrderIds.size,
      feesByAsset: internalDemoFeesByAsset,
      costsByAsset: internalDemoCostsByAsset,
      netByAsset: internalDemoNetByAsset,
    },
    trailingRevenueByAsset: trailingSummary.revenueByAsset,
    trailingCostsByAsset,
    demoPeriod: {
      demoPeriodStart: new Date(demoPeriodStartMs).toISOString(),
      paidCallsCount: demoPaidCallsCount,
      revenueByAsset: demoRevenueSummary.revenueByAsset,
      operatingCostsByAsset: demoOperatingCostsByAsset,
      operatingNetByAsset: demoOperatingNetByAsset,
    },
    countedRecords: fullSummary.countedRecords,
    excludedVerificationRecords: fullSummary.excludedVerificationRecords,
    excludedInternalRecords: fullSummary.excludedInternalRecords,
    unloggedCosts: flows.unloggedCosts,
    capital: flows.inflows,
    reconciliation: {
      startingBalanceTinybars: 0n,
      capitalTinybars: flows.inflows.capitalTinybars,
      internalSelfTestTinybars: flows.inflows.internalSelfTestTinybars,
      internalDemoFeesTinybars: flows.inflows.internalDemoFeesTinybars,
      escrowReturnsTinybars: flows.inflows.escrowReturnsTinybars,
      outsideRevenueTinybars,
      costsTinybars: totalCostsTinybars,
      treasurySweepsTinybars: flows.treasurySweepsTinybars,
      expectedBalanceTinybars,
      actualBalanceTinybars: balanceTinybars,
      differenceTinybars,
      reconciled: differenceTinybars === 0n,
    },
    usdEstimate,
    recentEntries: recentEntries.slice(0, 50),
  };
}
