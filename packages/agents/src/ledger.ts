import {
  isCountedLedgerRecord,
  summarizeRevenueAndCosts,
  toMirrorTransactionId,
  type DecodedTopicMessage,
  type HcsTopicName,
  type MirrorNodeClient,
  type MirrorTransaction,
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

function classifyMirrorTxCosts(params: {
  txs: readonly MirrorTransaction[];
  marketAccountId: string;
  treasuryAccountId: string | null;
  ourAccounts: ReadonlySet<string>;
  seenCostTxIds: ReadonlySet<string>;
  cutoffMs: number;
}): UnloggedMirrorCost[] {
  const found: UnloggedMirrorCost[] = [];
  for (const tx of params.txs) {
    if (tx.result !== 'SUCCESS') continue;
    const normId = toMirrorTransactionId(tx.transaction_id);
    if (params.seenCostTxIds.has(normId)) continue;

    const sec = Number(tx.consensus_timestamp.split('.')[0] ?? '0');
    const txMs = Number.isFinite(sec) ? sec * 1000 : 0;
    if (txMs > 0 && txMs < params.cutoffMs) continue;
    const ts = new Date(txMs || Date.now()).toISOString();

    const transfers = tx.transfers ?? [];
    const marketDelta = transfers
      .filter((t) => t.account === params.marketAccountId)
      .reduce((acc, t) => acc + BigInt(t.amount), 0n);

    if (marketDelta >= 0n) continue;
    const debited = -marketDelta;

    const isTreasurySweep =
      params.treasuryAccountId !== null &&
      transfers.some((t) => t.account === params.treasuryAccountId && t.amount > 0);
    if (isTreasurySweep) {
      // Sweeping profit to our own treasury is an equity transfer, not an operational cost.
      continue;
    }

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

    found.push({
      txId: normId,
      tinybars: debited,
      category,
      ts,
    });
  }
  return found;
}

/**
 * Read market agent balances, counted HCS revenue/cost totals, recent entries, and unlogged
 * Mirror Node costs strictly from Hedera Mirror Node + HCS topics (never Postgres; §4.12).
 */
export async function readMarketLedgerFromHedera(params: {
  mirrorNode: Pick<
    MirrorNodeClient,
    'fetchAccountBalance' | 'fetchTopicMessages' | 'fetchAccountTransactions'
  >;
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

  const [marketBal, treasuryBal, accountTxs] = await Promise.all([
    params.mirrorNode.fetchAccountBalance(params.marketAccountId),
    treasuryId ? params.mirrorNode.fetchAccountBalance(treasuryId) : Promise.resolve(null),
    params.mirrorNode.fetchAccountTransactions(params.marketAccountId, {
      limit: 50,
      order: 'desc',
      maxPages: 2,
    }),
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
        limit: 50,
        order: 'desc',
        maxPages: 4,
      }),
    })),
  );

  const ledgerRecords: Array<Record<string, unknown>> = [];
  const trailingRecords: Array<Record<string, unknown>> = [];
  const seenCostTxIds = new Set<string>();
  const recentEntries: PublicLedgerEntry[] = [];

  for (const { topic, topicId, messages } of fetchedByTopic) {
    for (const msg of messages) {
      const rec = msg.json;
      if (!rec) continue;

      if (rec['type'] === 'cost') {
        const txRef = resolveTxRefFromRecord(rec);
        if (txRef) seenCostTxIds.add(txRef);
      }

      const payer = typeof rec['payerAccount'] === 'string' ? rec['payerAccount'] : '';
      const isInternal =
        rec['isInternal'] === true ||
        rec['internal'] === true ||
        (payer !== '' && params.ourAccounts.has(payer));
      const isExcluded =
        !isCountedLedgerRecord(rec) || (rec['type'] === 'forecast_call' && isInternal);

      if (topic !== 'agent-decisions') {
        ledgerRecords.push(rec);
        if (parseTimestampMs(msg) >= cutoffMs) {
          trailingRecords.push(rec);
        }
      }

      const txRef = resolveTxRefFromRecord(rec);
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

  const unloggedCosts = classifyMirrorTxCosts({
    txs: accountTxs,
    marketAccountId: params.marketAccountId,
    treasuryAccountId: treasuryId,
    ourAccounts: params.ourAccounts,
    seenCostTxIds,
    cutoffMs,
  });

  const fullSummary = summarizeRevenueAndCosts(ledgerRecords, params.ourAccounts);
  const trailingSummary = summarizeRevenueAndCosts(trailingRecords, params.ourAccounts);

  const costsByAsset = { ...fullSummary.costsByAsset };
  const trailingCostsByAsset = { ...trailingSummary.costsByAsset };
  for (const uc of unloggedCosts) {
    costsByAsset['HBAR'] = (costsByAsset['HBAR'] ?? 0n) + uc.tinybars;
    trailingCostsByAsset['HBAR'] = (trailingCostsByAsset['HBAR'] ?? 0n) + uc.tinybars;
  }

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
    unloggedCosts,
    recentEntries: recentEntries.slice(0, 50),
  };
}
