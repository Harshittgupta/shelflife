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
  ts: string;
  inTrailingWindow: boolean;
}

export type MirrorInflowCategory = 'seed' | 'top_up' | 'internal_self_test' | 'escrow_return';

export interface ClassifiedMirrorInflow {
  txId: string;
  hashscanUrl: string;
  consensusTimestamp: string;
  txType: string;
  category: MirrorInflowCategory;
  fromAccounts: string[];
  amountTinybars: bigint;
}

export interface MirrorCapitalSummary {
  capitalTinybars: bigint;
  internalSelfTestTinybars: bigint;
  escrowReturnsTinybars: bigint;
  transfers: ClassifiedMirrorInflow[];
}

export interface LedgerReconciliation {
  startingBalanceTinybars: bigint;
  capitalTinybars: bigint;
  internalSelfTestTinybars: bigint;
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
  trailingRevenueByAsset: Record<string, bigint>;
  trailingCostsByAsset: Record<string, bigint>;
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

function resolveTxRefFromRecord(record: Record<string, unknown>): string | null {
  for (const field of ['txRef', 'txId', 'sweepTxId', 'paymentRef']) {
    const val = record[field];
    if (typeof val === 'string' && /^\d+\.\d+\.\d+[-@]\d+/.test(val.trim())) {
      return toMirrorTransactionId(val.trim());
    }
  }
  return null;
}

function classifyMirrorLedgerFlows(params: {
  txs: readonly MirrorTransaction[];
  marketAccountId: string;
  treasuryAccountId: string | null;
  ourAccounts: ReadonlySet<string>;
  seenCostTxIds: ReadonlySet<string>;
  excludedInternalTxIds: ReadonlySet<string>;
  countedRevenueTxIds: ReadonlySet<string>;
  cutoffMs: number;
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
  let escrowReturnsTinybars = 0n;
  let treasurySweepsTinybars = 0n;

  for (const tx of params.txs) {
    const normId = toMirrorTransactionId(tx.transaction_id);
    const sec = Number(tx.consensus_timestamp.split('.')[0] ?? '0');
    const txMs = Number.isFinite(sec) ? sec * 1000 : 0;
    const inTrailingWindow = txMs === 0 || txMs >= params.cutoffMs;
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
      if (params.excludedInternalTxIds.has(normId)) {
        category = 'internal_self_test';
        internalSelfTestTinybars += marketDelta;
      } else if (senders.some((s) => params.ourAccounts.has(s.account))) {
        category = tx.name === 'CRYPTOCREATEACCOUNT' ? 'seed' : 'top_up';
        capitalTinybars += marketDelta;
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
      // Sweeping profit to our own treasury is an equity transfer, not an operational cost.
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

    unloggedCosts.push({
      txId: normId,
      tinybars: debited,
      category,
      ts,
      inTrailingWindow,
    });
  }

  inflowTransfers.sort((a, b) => b.consensusTimestamp.localeCompare(a.consensusTimestamp));
  return {
    unloggedCosts,
    inflows: {
      capitalTinybars,
      internalSelfTestTinybars,
      escrowReturnsTinybars,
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
  nowMs?: number | undefined;
}): Promise<HederaMarketLedgerSnapshot> {
  const network = params.network ?? 'testnet';
  const baseUrl = hashscanBase(network);
  const nowMs = params.nowMs ?? Date.now();
  const windowDays = params.trailingWindowDays ?? 7;
  const cutoffMs = nowMs - windowDays * 86_400_000;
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
  const seenCostTxIds = new Set<string>();
  const excludedInternalTxIds = new Set<string>();
  const countedRevenueTxIds = new Set<string>();
  const recentEntries: PublicLedgerEntry[] = [];

  for (const { topic, topicId, messages } of fetchedByTopic) {
    for (const msg of messages) {
      const rec = msg.json;
      if (!rec) continue;

      const txRef = resolveTxRefFromRecord(rec);
      if (rec['type'] === 'cost' && txRef) {
        seenCostTxIds.add(txRef);
      }

      const payer = typeof rec['payerAccount'] === 'string' ? rec['payerAccount'] : '';
      const isInternal =
        rec['isInternal'] === true ||
        rec['internal'] === true ||
        (payer !== '' && params.ourAccounts.has(payer));
      const isExcluded =
        !isCountedLedgerRecord(rec) || (rec['type'] === 'forecast_call' && isInternal);

      if (rec['type'] === 'forecast_call' && txRef) {
        if (isInternal) {
          excludedInternalTxIds.add(txRef);
        } else if (isCountedLedgerRecord(rec)) {
          countedRevenueTxIds.add(txRef);
        }
      } else if (rec['type'] === 'fee' && txRef && isCountedLedgerRecord(rec)) {
        countedRevenueTxIds.add(txRef);
      }

      if (topic !== 'agent-decisions') {
        ledgerRecords.push(rec);
        if (parseTimestampMs(msg) >= cutoffMs) {
          trailingRecords.push(rec);
        }
      }

      recentEntries.push({
        topic,
        topicId,
        sequenceNumber: msg.sequence_number,
        consensusTimestamp: msg.consensus_timestamp,
        hashscanTopicUrl: `${baseUrl}/topic/${topicId}`,
        hashscanTxUrl: txRef ? `${baseUrl}/transaction/${txRef}` : null,
        isExcluded,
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
    excludedInternalTxIds,
    countedRevenueTxIds,
    cutoffMs,
    baseUrl,
  });

  const fullSummary = summarizeRevenueAndCosts(ledgerRecords, params.ourAccounts);
  const trailingSummary = summarizeRevenueAndCosts(trailingRecords, params.ourAccounts);

  const costsByAsset = { ...fullSummary.costsByAsset };
  const trailingCostsByAsset = { ...trailingSummary.costsByAsset };
  for (const uc of flows.unloggedCosts) {
    costsByAsset['HBAR'] = (costsByAsset['HBAR'] ?? 0n) + uc.tinybars;
    if (uc.inTrailingWindow) {
      trailingCostsByAsset['HBAR'] = (trailingCostsByAsset['HBAR'] ?? 0n) + uc.tinybars;
    }
  }

  const outsideRevenueTinybars = fullSummary.revenueByAsset['HBAR'] ?? 0n;
  const totalCostsTinybars = costsByAsset['HBAR'] ?? 0n;
  const expectedBalanceTinybars =
    flows.inflows.capitalTinybars +
    flows.inflows.internalSelfTestTinybars +
    flows.inflows.escrowReturnsTinybars +
    outsideRevenueTinybars -
    totalCostsTinybars -
    flows.treasurySweepsTinybars;
  const differenceTinybars = balanceTinybars - expectedBalanceTinybars;

  const usdEstimate = exchangeRate
    ? computeLedgerUsdEstimate({
        revenueByAsset: fullSummary.revenueByAsset,
        costsByAsset,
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
    trailingRevenueByAsset: trailingSummary.revenueByAsset,
    trailingCostsByAsset,
    countedRecords: fullSummary.countedRecords,
    excludedVerificationRecords: fullSummary.excludedVerificationRecords,
    excludedInternalRecords: fullSummary.excludedInternalRecords,
    unloggedCosts: flows.unloggedCosts,
    capital: flows.inflows,
    reconciliation: {
      startingBalanceTinybars: 0n,
      capitalTinybars: flows.inflows.capitalTinybars,
      internalSelfTestTinybars: flows.inflows.internalSelfTestTinybars,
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
