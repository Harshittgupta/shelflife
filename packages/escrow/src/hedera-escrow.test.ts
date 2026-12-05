import {
  AccountCreateTransaction,
  KeyList,
  PrivateKey,
  Status,
  TokenAssociateTransaction,
  TransferTransaction,
} from '@hiero-ledger/sdk';
import {
  HederaSigner,
  SignerPolicyError,
  TESTNET_USDC_TOKEN_ID,
  computePerOrderMaxUsdcUnits,
  summarizeRevenueAndCosts,
  toMirrorTransactionId,
  type MirrorTransaction,
} from '@shelflife/hedera';
import { describe, expect, it } from 'vitest';
import {
  EscrowPolicyViolationError,
  HederaEscrowCoordinator,
  InvalidEscrowTransitionError,
  buildCreateEscrowTransaction,
  computeEscrowFeeSplit,
  freezeTransactionLocally,
  type EscrowRecord,
  type EscrowResolutionOutcome,
  type EscrowState,
  type EscrowStore,
  type HederaEscrowTransport,
  type PendingEscrowTxOp,
} from './index.js';

interface RecordedOutboxItem {
  event: string;
  hcsTopic: string;
  payload: Record<string, unknown>;
}

/** In-memory fixture store implementing `EscrowStore` for pure fixture unit tests (no live DB). */
class FixtureEscrowStore implements EscrowStore {
  readonly escrows = new Map<
    string,
    { record: EscrowRecord; deadlineMs: number; inrPerUsd: string | null }
  >();
  readonly outbox: RecordedOutboxItem[] = [];
  private seq = 0;
  private crashOnNextReleaseCommit = false;
  private readonly deadlines = new Map<string, number>();
  private readonly rates = new Map<string, string | null>();

  seedDeadline(orderId: string, deadlineMs: number): void {
    this.deadlines.set(orderId, deadlineMs);
  }

  seedInrPerUsd(orderId: string, inrPerUsd: string | null): void {
    this.rates.set(orderId, inrPerUsd);
  }

  simulateCrashOnNextReleaseCommit(): void {
    this.crashOnNextReleaseCommit = true;
  }

  createEscrow(input: {
    orderId: string;
    hederaAccount: string;
    asset: 'USDC' | 'HBAR';
    amountBaseUnits: bigint;
    idempotencyKey: string;
  }) {
    this.seq += 1;
    const now = new Date().toISOString();
    const record: EscrowRecord = {
      id: `esc-${String(this.seq)}`,
      orderId: input.orderId,
      hederaAccount: input.hederaAccount,
      asset: input.asset,
      amount: input.amountBaseUnits.toString(),
      state: 'Created',
      resolutionOutcome: null,
      pendingTxId: null,
      pendingTxOp: null,
      pendingTxBytes: null,
      createdAt: now,
      updatedAt: now,
    };
    const deadlineMs = this.deadlines.get(input.orderId) ?? Date.now() + 3_600_000;
    const inrPerUsd = this.rates.has(input.orderId)
      ? (this.rates.get(input.orderId) ?? null)
      : '85.000000';
    this.escrows.set(record.id, { record, deadlineMs, inrPerUsd });
    this.outbox.push({
      event: 'escrow_created',
      hcsTopic: 'orders',
      payload: {
        v: 1,
        type: 'order',
        event: 'escrow_created',
        orderId: record.orderId,
        escrowId: record.id,
        escrowAccount: record.hederaAccount,
        asset: record.asset,
        amount: record.amount,
        state: record.state,
        ts: now,
      },
    });
    return Promise.resolve({ escrow: { ...record }, replayed: false });
  }

  private updateState(
    escrowId: string,
    toState: EscrowState,
    eventName: string,
    extra: Record<string, unknown> = {},
    resolutionOutcome?: EscrowResolutionOutcome,
  ) {
    const entry = this.escrows.get(escrowId);
    if (!entry) throw new Error(`Escrow ${escrowId} not found`);
    const prev = entry.record.state;
    const now = new Date().toISOString();
    const clearPending = toState === 'Released' || toState === 'Refunded' || toState === 'Resolved';
    entry.record = {
      ...entry.record,
      state: toState,
      resolutionOutcome: resolutionOutcome ?? entry.record.resolutionOutcome,
      pendingTxId: clearPending ? null : entry.record.pendingTxId,
      pendingTxOp: clearPending ? null : entry.record.pendingTxOp,
      pendingTxBytes: clearPending ? null : entry.record.pendingTxBytes,
      updatedAt: now,
    };
    this.outbox.push({
      event: eventName,
      hcsTopic: 'orders',
      payload: {
        v: 1,
        type: 'order',
        event: eventName,
        orderId: entry.record.orderId,
        escrowId,
        fromState: prev,
        toState,
        asset: entry.record.asset,
        amount: entry.record.amount,
        ...extra,
        ts: now,
      },
    });
    return { escrow: { ...entry.record }, replayed: false };
  }

  markFunded(input: { escrowId: string; idempotencyKey: string; fundingTxHash?: string }) {
    return Promise.resolve(
      this.updateState(
        input.escrowId,
        'Funded',
        'escrow_funded',
        input.fundingTxHash ? { txRef: input.fundingTxHash } : {},
      ),
    );
  }

  confirmForTest(escrowId: string) {
    this.updateState(escrowId, 'Claimed', 'escrow_claimed', { codeHash: '0xtest' });
    this.updateState(escrowId, 'Confirmed', 'escrow_confirmed');
    return Promise.resolve();
  }

  releaseEscrow(input: {
    escrowId: string;
    idempotencyKey: string;
    feeBaseUnits?: bigint;
    releaseTxHash?: string;
  }) {
    if (this.crashOnNextReleaseCommit) {
      this.crashOnNextReleaseCommit = false;
      return Promise.reject(new Error('Simulated DB crash before release commit'));
    }
    return Promise.resolve(
      this.updateState(input.escrowId, 'Released', 'escrow_released', {
        ...(input.feeBaseUnits !== undefined ? { feeAmount: input.feeBaseUnits.toString() } : {}),
        ...(input.releaseTxHash ? { txRef: input.releaseTxHash } : {}),
      }),
    );
  }

  savePendingTransferTx(input: {
    escrowId: string;
    op: PendingEscrowTxOp;
    txId: string;
    txBytesBase64: string;
  }) {
    const entry = this.escrows.get(input.escrowId);
    if (!entry) return Promise.reject(new Error(`Escrow ${input.escrowId} not found`));
    entry.record = {
      ...entry.record,
      pendingTxId: input.txId,
      pendingTxOp: input.op,
      pendingTxBytes: input.txBytesBase64,
    };
    return Promise.resolve({ ...entry.record });
  }

  getOrderContext(orderId: string) {
    const deadlineMs = this.deadlines.get(orderId) ?? Date.now() + 3_600_000;
    const inrPerUsd = this.rates.has(orderId) ? (this.rates.get(orderId) ?? null) : '85.000000';
    return Promise.resolve({ inrPerUsd, deadlineMs });
  }

  expireEscrow(input: { escrowId: string; idempotencyKey: string; nowMs?: number }) {
    const found = this.escrows.get(input.escrowId);
    if (!found) return Promise.reject(new Error('missing'));
    if ((input.nowMs ?? Date.now()) < found.deadlineMs) {
      return Promise.reject(new EscrowPolicyViolationError('Cannot expire before deadline'));
    }
    return Promise.resolve(this.updateState(input.escrowId, 'Expired', 'escrow_expired'));
  }

  refundEscrow(input: {
    escrowId: string;
    idempotencyKey: string;
    nowMs?: number;
    refundTxHash?: string;
    transferExecuted?: boolean;
    reason?: string;
  }) {
    return Promise.resolve(
      this.updateState(input.escrowId, 'Refunded', 'escrow_refunded', {
        ...(input.refundTxHash ? { txRef: input.refundTxHash } : {}),
        ...(input.transferExecuted !== undefined
          ? { transferExecuted: input.transferExecuted }
          : {}),
        ...(input.reason ? { reason: input.reason } : {}),
      }),
    );
  }

  openDispute(input: {
    escrowId: string;
    idempotencyKey: string;
    reason: string;
    evidenceRef?: string;
  }) {
    return Promise.resolve(
      this.updateState(input.escrowId, 'Disputed', 'escrow_disputed', {
        reason: input.reason,
      }),
    );
  }

  resolveDispute(input: {
    escrowId: string;
    idempotencyKey: string;
    outcome: EscrowResolutionOutcome;
    resolvedBy: string;
    txRef?: string;
    feeBaseUnits?: bigint;
  }) {
    return Promise.resolve(
      this.updateState(
        input.escrowId,
        'Resolved',
        'escrow_dispute_resolved',
        {
          outcome: input.outcome,
          ...(input.txRef ? { txRef: input.txRef } : {}),
          ...(input.feeBaseUnits !== undefined ? { feeAmount: input.feeBaseUnits.toString() } : {}),
        },
        input.outcome,
      ),
    );
  }

  logFundingRejectedRefund(input: {
    escrowId: string;
    idempotencyKey: string;
    reason: string;
    senderAccount: string;
    observedAsset: string;
    observedAmount: string;
    refundTxRef: string;
  }) {
    const entry = this.escrows.get(input.escrowId);
    if (!entry) return Promise.reject(new Error('missing'));
    this.outbox.push({
      event: 'escrow_funding_rejected_refunded',
      hcsTopic: 'orders',
      payload: {
        v: 1,
        type: 'order',
        event: 'escrow_funding_rejected_refunded',
        orderId: entry.record.orderId,
        escrowId: entry.record.id,
        escrowAccount: entry.record.hederaAccount,
        observedAsset: input.observedAsset,
        observedAmount: input.observedAmount,
        senderAccount: input.senderAccount,
        reason: input.reason,
        txRef: input.refundTxRef,
        ts: new Date().toISOString(),
      },
    });
    return Promise.resolve({ escrow: { ...entry.record }, replayed: false });
  }

  recordEscrowCreationCost(input: {
    escrowId: string;
    idempotencyKey: string;
    payerAccount: string;
    costTinybars: bigint;
    txRef: string;
  }) {
    const entry = this.escrows.get(input.escrowId);
    if (!entry) return Promise.reject(new Error('missing'));
    this.outbox.push({
      event: 'escrow_creation_cost',
      hcsTopic: 'costs',
      payload: {
        v: 1,
        type: 'cost',
        event: 'escrow_creation_cost',
        orderId: entry.record.orderId,
        escrowId: entry.record.id,
        escrowAccount: entry.record.hederaAccount,
        payerAccount: input.payerAccount,
        asset: 'HBAR',
        amount: input.costTinybars.toString(),
        txRef: input.txRef,
        ts: new Date().toISOString(),
      },
    });
    return Promise.resolve({ escrow: { ...entry.record }, replayed: false });
  }

  getEscrowWithDeadline(escrowId: string) {
    const entry = this.escrows.get(escrowId);
    if (!entry) return Promise.resolve(null);
    return Promise.resolve({
      escrow: { ...entry.record },
      deadlineMs: entry.deadlineMs,
      inrPerUsd: entry.inrPerUsd,
    });
  }
}

function createFixtureHarness(overrides?: {
  escrowPaused?: boolean;
  maxFeeBps?: number;
  perOrderMaxPaise?: number;
  perTxMaxUsdcUnits?: bigint;
}) {
  const shopKey = PrivateKey.generateECDSA();
  const buyerKey = PrivateKey.generateECDSA();
  const arbiterKey = PrivateKey.generateECDSA();
  const marketKey = PrivateKey.generateECDSA();

  const accounts = {
    shop: '0.0.1001',
    buyer: '0.0.1002',
    market: '0.0.1003',
    arbiter: '0.0.1004',
  };

  const signer = new HederaSigner({
    accounts: {
      shop: { accountId: accounts.shop, privateKey: shopKey.toStringDer() },
      buyer: { accountId: accounts.buyer, privateKey: buyerKey.toStringDer() },
      market: { accountId: accounts.market, privateKey: marketKey.toStringDer() },
      arbiter: { accountId: accounts.arbiter, privateKey: arbiterKey.toStringDer() },
    },
    usdcTokenId: TESTNET_USDC_TOKEN_ID,
    perTxMaxTinybars: 100_000_000n,
    perTxMaxUsdcUnits: overrides?.perTxMaxUsdcUnits ?? 10_000_000n,
    perOrderMaxPaise: overrides?.perOrderMaxPaise ?? 100_000,
    maxFeeBps: overrides?.maxFeeBps ?? 500,
    escrowPaused: overrides?.escrowPaused ?? false,
  });

  const submittedCreates: AccountCreateTransaction[] = [];
  const submittedAssociates: TokenAssociateTransaction[] = [];
  const submittedTransfers: TransferTransaction[] = [];
  const accountTokens = new Map<string, { maxAuto: number; associatedTokens: Set<string> }>();
  const consensusTransactions = new Map<string, MirrorTransaction>();
  const consensusReceipts = new Map<string, { status: string }>();
  const txLookupCounts = new Map<string, number>();
  const receiptLookupCounts = new Map<string, number>();
  let mirrorTransactions: MirrorTransaction[] = [];
  let mirrorLagPollsBeforeHit = 0;
  let nextSubmitError: Error | null = null;
  let nextEscrowSeq = 9001;
  let txSeq = 0;

  const transport: HederaEscrowTransport = {
    freezeTransaction(tx, payerAccountId) {
      return freezeTransactionLocally(tx, payerAccountId);
    },
    submitAccountCreate(tx) {
      submittedCreates.push(tx);
      txSeq += 1;
      nextEscrowSeq += 1;
      const accountId = `0.0.${String(nextEscrowSeq)}`;
      accountTokens.set(accountId, {
        maxAuto: Number(tx.maxAutomaticTokenAssociations?.toString() ?? '0'),
        associatedTokens: new Set(),
      });
      return Promise.resolve({
        accountId,
        transactionId: tx.transactionId?.toString() ?? `0.0.1003@1700000000.${String(txSeq)}`,
        feeChargedTinybars: 5_000_000n,
      });
    },
    submitTokenAssociate(tx) {
      submittedAssociates.push(tx);
      txSeq += 1;
      const targetAccount = tx.accountId?.toString() ?? '';
      const entry = accountTokens.get(targetAccount);
      if (entry) {
        for (const tid of tx.tokenIds ?? []) {
          entry.associatedTokens.add(tid.toString());
        }
      }
      return Promise.resolve({
        transactionId: tx.transactionId?.toString() ?? `0.0.1003@1700000000.${String(txSeq)}`,
        feeChargedTinybars: 1_000_000n,
      });
    },
    submitTransfer(tx) {
      submittedTransfers.push(tx);
      if (nextSubmitError) {
        const err = nextSubmitError;
        nextSubmitError = null;
        return Promise.reject(err);
      }
      txSeq += 1;
      const txId = tx.transactionId?.toString() ?? `0.0.1003@1700000001.${String(txSeq)}`;
      consensusTransactions.set(toMirrorTransactionId(txId), {
        transaction_id: txId,
        consensus_timestamp: `1700000001.${String(txSeq)}`,
        result: 'SUCCESS',
        name: 'CRYPTOTRANSFER',
      });
      consensusReceipts.set(toMirrorTransactionId(txId), { status: 'SUCCESS' });
      return Promise.resolve({
        transactionId: txId,
      });
    },
    fetchAccountTransactions() {
      return Promise.resolve(mirrorTransactions);
    },
    fetchTransactionById(txId) {
      const normalized = toMirrorTransactionId(txId);
      const count = (txLookupCounts.get(normalized) ?? 0) + 1;
      txLookupCounts.set(normalized, count);
      if (mirrorLagPollsBeforeHit > 0) {
        mirrorLagPollsBeforeHit -= 1;
        return Promise.resolve([]);
      }
      const hit = consensusTransactions.get(normalized);
      return Promise.resolve(hit ? [hit] : []);
    },
    fetchTransactionReceipt(txId) {
      const normalized = toMirrorTransactionId(txId);
      receiptLookupCounts.set(normalized, (receiptLookupCounts.get(normalized) ?? 0) + 1);
      const hit = consensusReceipts.get(normalized);
      if (!hit) {
        return Promise.reject(new Error(`RECEIPT_NOT_FOUND: ${txId}`));
      }
      return Promise.resolve(hit);
    },
  };

  function attemptLedgerTokenDeposit(escrowAccountId: string, tokenId: string): void {
    const state = accountTokens.get(escrowAccountId);
    if (!state) throw new Error(`Account ${escrowAccountId} not found`);
    if (state.associatedTokens.has(tokenId)) return;
    if (state.maxAuto > 0 && state.associatedTokens.size < state.maxAuto) {
      state.associatedTokens.add(tokenId);
      return;
    }
    throw new Error(`TOKEN_NOT_ASSOCIATED_TO_ACCOUNT: ${tokenId}`);
  }

  const store = new FixtureEscrowStore();
  const coordinator = new HederaEscrowCoordinator({
    escrowService: store,
    signer,
    transport,
    mirrorPollAttempts: 4,
    mirrorPollIntervalMs: 0,
    sleep: () => Promise.resolve(),
  });

  return {
    accounts,
    keys: { shopKey, buyerKey, arbiterKey, marketKey },
    signer,
    store,
    coordinator,
    submittedCreates,
    submittedAssociates,
    submittedTransfers,
    consensusTransactions,
    consensusReceipts,
    txLookupCounts,
    receiptLookupCounts,
    attemptLedgerTokenDeposit,
    setMirrorTransactions(txs: MirrorTransaction[]) {
      mirrorTransactions = txs;
    },
    setMirrorLagPolls(pollsBeforeHit: number) {
      mirrorLagPollsBeforeHit = pollsBeforeHit;
    },
    setNextSubmitError(err: Error | null) {
      nextSubmitError = err;
    },
  };
}

function requireFirst<T>(items: readonly T[]): T {
  const first = items[0];
  if (first === undefined) {
    throw new Error('Expected non-empty array');
  }
  return first;
}

function extractSignersHex(
  tx: TransferTransaction | AccountCreateTransaction | TokenAssociateTransaction,
): string[] {
  const keys: string[] = [];
  for (const pairMap of tx.getSignatures().getFlatSignatureList()) {
    for (const pk of pairMap.keys()) {
      keys.push(pk.toStringRaw());
    }
  }
  return keys;
}

function extractTokenTransferRows(tx: TransferTransaction): Array<{
  tokenId: string;
  accountId: string;
  amount: bigint;
}> {
  const rows: Array<{ tokenId: string; accountId: string; amount: bigint }> = [];
  for (const [tokenId, accountMap] of tx.tokenTransfers) {
    for (const [accountId, amount] of accountMap) {
      rows.push({
        tokenId: tokenId.toString(),
        accountId: accountId.toString(),
        amount: BigInt(amount.toString()),
      });
    }
  }
  return rows.sort((a, b) => a.accountId.localeCompare(b.accountId));
}

describe('Hedera native escrow & fee arithmetic (§4.6, §4.7)', () => {
  it('computes floor fee split where shopAmount + feeAmount === amount across edge and odd values', () => {
    const amounts = [1n, 2n, 3n, 7n, 17n, 33n, 99n, 101n, 999n, 10_001n, 500_001n, 9_999_999n];
    const bpsList = [0, 1, 100, 199, 200, 333, 500, 10_000];

    for (const amount of amounts) {
      for (const feeBps of bpsList) {
        const { feeAmount, shopAmount } = computeEscrowFeeSplit(amount, feeBps);
        expect(shopAmount + feeAmount).toBe(amount);
        expect(feeAmount).toBe((amount * BigInt(feeBps)) / 10_000n);
        expect(feeAmount).toBeGreaterThanOrEqual(0n);
        expect(shopAmount).toBeGreaterThanOrEqual(0n);
      }
    }

    // Specific boundary checks (1 unit -> 0 fee, 100% shop; odd 33 at 500 bps -> floor(0.165) = 0; 101 at 200 bps -> 2)
    expect(computeEscrowFeeSplit(1n, 500)).toEqual({ feeAmount: 0n, shopAmount: 1n });
    expect(computeEscrowFeeSplit(33n, 333)).toEqual({ feeAmount: 1n, shopAmount: 32n });
    expect(computeEscrowFeeSplit(101n, 200)).toEqual({ feeAmount: 2n, shopAmount: 99n });
  });

  it('creates 2-of-3 threshold escrow account with auto USDC associations, logs cost, and releases atomically on Confirmed', async () => {
    const h = createFixtureHarness();
    const created = await h.coordinator.createOrderEscrowAccount({
      orderId: 'ord-release-1',
      asset: 'USDC',
      amountBaseUnits: 500_000n,
      idempotencyKey: 'k-create-1',
      orderAmountPaise: 4250,
    });

    expect(created.escrow.state).toBe('Created');
    expect(h.submittedCreates).toHaveLength(1);
    const createTx = requireFirst(h.submittedCreates);
    expect(Number(createTx.maxAutomaticTokenAssociations?.toString())).toBe(0);
    expect(createTx.key).toBeInstanceOf(KeyList);
    expect((createTx.key as KeyList).threshold).toBe(2);
    expect(extractSignersHex(createTx)).toEqual([h.keys.marketKey.publicKey.toStringRaw()]);

    // Explicit TokenAssociateTransaction for USDC 0.0.429274 signed by market (payer) + shop + arbiter (2-of-3)
    expect(h.submittedAssociates).toHaveLength(1);
    const assocTx = requireFirst(h.submittedAssociates);
    expect(assocTx.accountId?.toString()).toBe(created.escrow.hederaAccount);
    expect(assocTx.tokenIds?.map((t) => t.toString())).toEqual([TESTNET_USDC_TOKEN_ID]);
    expect(extractSignersHex(assocTx).sort()).toEqual(
      [
        h.keys.marketKey.publicKey.toStringRaw(),
        h.keys.shopKey.publicKey.toStringRaw(),
        h.keys.arbiterKey.publicKey.toStringRaw(),
      ].sort(),
    );

    // USDC can be deposited, while any different token fails TOKEN_NOT_ASSOCIATED_TO_ACCOUNT
    expect(() => {
      h.attemptLedgerTokenDeposit(created.escrow.hederaAccount, TESTNET_USDC_TOKEN_ID);
    }).not.toThrow();
    expect(() => {
      h.attemptLedgerTokenDeposit(created.escrow.hederaAccount, '0.0.999999');
    }).toThrow(/TOKEN_NOT_ASSOCIATED_TO_ACCOUNT/);

    expect(() =>
      buildCreateEscrowTransaction({ signer: h.signer, maxAutomaticTokenAssociations: 1 }),
    ).toThrow(/maxAutomaticTokenAssociations=0/);

    const costSummary = summarizeRevenueAndCosts(h.store.outbox.map((o) => o.payload));
    expect(costSummary.costsByAsset['HBAR']).toBe(6_000_000n);

    // Confirm funding via Mirror Node exact USDC transfer
    h.setMirrorTransactions([
      {
        transaction_id: '0.0.1002@1700000100.1',
        consensus_timestamp: '1700000100.000000001',
        result: 'SUCCESS',
        name: 'CRYPTOTRANSFER',
        token_transfers: [
          { token_id: TESTNET_USDC_TOKEN_ID, account: h.accounts.buyer, amount: -500_000 },
          {
            token_id: TESTNET_USDC_TOKEN_ID,
            account: created.escrow.hederaAccount,
            amount: 500_000,
          },
        ],
      },
    ]);

    const funded = await h.coordinator.verifyEscrowFunding({
      escrowId: created.escrow.id,
      idempotencyKey: 'k-fund-1',
    });
    expect(funded.outcome).toBe('funded');
    expect(funded.escrow.state).toBe('Funded');

    await h.store.confirmForTest(created.escrow.id);

    const released = await h.coordinator.executeEscrowRelease({
      escrowId: created.escrow.id,
      feeBps: 200,
      idempotencyKey: 'k-release-1',
    });

    expect(released.escrow.state).toBe('Released');
    expect(released.feeAmount).toBe(10_000n);
    expect(released.shopAmount).toBe(490_000n);

    // ONE atomic TransferTransaction signed by shop + arbiter
    expect(h.submittedTransfers).toHaveLength(1);
    const releaseTx = requireFirst(h.submittedTransfers);
    expect(extractTokenTransferRows(releaseTx)).toEqual(
      [
        {
          tokenId: TESTNET_USDC_TOKEN_ID,
          accountId: created.escrow.hederaAccount,
          amount: -500_000n,
        },
        { tokenId: TESTNET_USDC_TOKEN_ID, accountId: h.accounts.shop, amount: 490_000n },
        { tokenId: TESTNET_USDC_TOKEN_ID, accountId: h.accounts.market, amount: 10_000n },
      ].sort((a, b) => a.accountId.localeCompare(b.accountId)),
    );
    expect(extractSignersHex(releaseTx).sort()).toEqual(
      [h.keys.shopKey.publicKey.toStringRaw(), h.keys.arbiterKey.publicKey.toStringRaw()].sort(),
    );
  });

  it('keeps Created, refunds sender (buyer + arbiter), and logs when underpaid, overpaid, or wrong-asset', async () => {
    const cases: Array<{
      label: string;
      tx: MirrorTransaction;
      expectBuyerArbiterRefund: boolean;
      expectedAmount?: bigint;
    }> = [
      {
        label: 'underpaid USDC',
        expectBuyerArbiterRefund: true,
        expectedAmount: 499_999n,
        tx: {
          transaction_id: '0.0.1002@1700000200.1',
          consensus_timestamp: '1700000200.1',
          result: 'SUCCESS',
          name: 'CRYPTOTRANSFER',
          token_transfers: [
            { token_id: TESTNET_USDC_TOKEN_ID, account: '0.0.1002', amount: -499_999 },
            { token_id: TESTNET_USDC_TOKEN_ID, account: 'escrow-placeholder', amount: 499_999 },
          ],
        },
      },
      {
        label: 'overpaid USDC',
        expectBuyerArbiterRefund: true,
        expectedAmount: 500_001n,
        tx: {
          transaction_id: '0.0.1002@1700000201.1',
          consensus_timestamp: '1700000201.1',
          result: 'SUCCESS',
          name: 'CRYPTOTRANSFER',
          token_transfers: [
            { token_id: TESTNET_USDC_TOKEN_ID, account: '0.0.1002', amount: -500_001 },
            { token_id: TESTNET_USDC_TOKEN_ID, account: 'escrow-placeholder', amount: 500_001 },
          ],
        },
      },
      {
        label: 'wrong asset HBAR sent for USDC escrow',
        expectBuyerArbiterRefund: true,
        expectedAmount: 500_000n,
        tx: {
          transaction_id: '0.0.1002@1700000202.1',
          consensus_timestamp: '1700000202.1',
          result: 'SUCCESS',
          name: 'CRYPTOTRANSFER',
          transfers: [
            { account: '0.0.1002', amount: -600_000 },
            { account: 'escrow-placeholder', amount: 500_000 },
            { account: '0.0.98', amount: 100_000 },
          ],
        },
      },
    ];

    for (const [idx, testCase] of cases.entries()) {
      const h = createFixtureHarness();
      const created = await h.coordinator.createOrderEscrowAccount({
        orderId: `ord-bad-fund-${String(idx)}`,
        asset: 'USDC',
        amountBaseUnits: 500_000n,
        idempotencyKey: `k-create-bad-${String(idx)}`,
      });

      const patchedTx: MirrorTransaction = {
        transaction_id: testCase.tx.transaction_id,
        consensus_timestamp: testCase.tx.consensus_timestamp,
        result: testCase.tx.result,
        name: testCase.tx.name,
        ...(testCase.tx.token_transfers
          ? {
              token_transfers: testCase.tx.token_transfers.map((t) =>
                t.account === 'escrow-placeholder'
                  ? { ...t, account: created.escrow.hederaAccount }
                  : t,
              ),
            }
          : {}),
        ...(testCase.tx.transfers
          ? {
              transfers: testCase.tx.transfers.map((t) =>
                t.account === 'escrow-placeholder'
                  ? { ...t, account: created.escrow.hederaAccount }
                  : t,
              ),
            }
          : {}),
      };
      h.setMirrorTransactions([patchedTx]);

      const result = await h.coordinator.verifyEscrowFunding({
        escrowId: created.escrow.id,
        idempotencyKey: `k-verify-bad-${String(idx)}`,
      });

      expect(result.outcome, testCase.label).toBe('rejected_refunded');
      expect(result.escrow.state, testCase.label).toBe('Created');
      expect(h.submittedTransfers).toHaveLength(1);
      const refundTx = requireFirst(h.submittedTransfers);
      expect(extractSignersHex(refundTx).sort()).toEqual(
        [h.keys.buyerKey.publicKey.toStringRaw(), h.keys.arbiterKey.publicKey.toStringRaw()].sort(),
      );
      expect(
        h.store.outbox.some((o) => o.event === 'escrow_funding_rejected_refunded'),
        testCase.label,
      ).toBe(true);
    }

    // Wrong unlisted token ID also never marks Funded and is rejected by asset whitelist
    const hUnlisted = createFixtureHarness();
    const createdUnlisted = await hUnlisted.coordinator.createOrderEscrowAccount({
      orderId: 'ord-wrong-token',
      asset: 'USDC',
      amountBaseUnits: 500_000n,
      idempotencyKey: 'k-create-unlisted',
    });
    hUnlisted.setMirrorTransactions([
      {
        transaction_id: '0.0.1002@1700000203.1',
        consensus_timestamp: '1700000203.1',
        result: 'SUCCESS',
        name: 'CRYPTOTRANSFER',
        token_transfers: [
          { token_id: '0.0.999999', account: hUnlisted.accounts.buyer, amount: -500_000 },
          {
            token_id: '0.0.999999',
            account: createdUnlisted.escrow.hederaAccount,
            amount: 500_000,
          },
        ],
      },
    ]);
    await expect(
      hUnlisted.coordinator.verifyEscrowFunding({
        escrowId: createdUnlisted.escrow.id,
        idempotencyKey: 'k-verify-unlisted',
      }),
    ).rejects.toThrow(/asset whitelist/i);
    expect(
      (await hUnlisted.store.getEscrowWithDeadline(createdUnlisted.escrow.id))?.escrow.state,
    ).toBe('Created');
  });

  it('closes Created escrow expired without funds cleanly with zero Hedera transfers', async () => {
    const h = createFixtureHarness();
    const deadlineMs = 2_000_000_000_000;
    h.store.seedDeadline('ord-exp-unfunded', deadlineMs);

    const created = await h.coordinator.createOrderEscrowAccount({
      orderId: 'ord-exp-unfunded',
      asset: 'USDC',
      amountBaseUnits: 500_000n,
      idempotencyKey: 'k-create-exp-1',
    });

    // Empty Mirror Node response (no funds received)
    h.setMirrorTransactions([]);

    // Before deadline is blocked
    await expect(
      h.coordinator.executeEscrowRefund({
        escrowId: created.escrow.id,
        idempotencyKey: 'k-exp-early',
        nowMs: deadlineMs - 1000,
      }),
    ).rejects.toThrow(EscrowPolicyViolationError);

    // At deadline closes with NO TransferTransaction
    const closed = await h.coordinator.executeEscrowRefund({
      escrowId: created.escrow.id,
      idempotencyKey: 'k-exp-now',
      nowMs: deadlineMs,
    });
    expect(closed.transferExecuted).toBe(false);
    expect(closed.txId).toBeNull();
    expect(closed.escrow.state).toBe('Refunded');
    expect(h.submittedTransfers).toHaveLength(0);
    expect(h.store.outbox.some((o) => o.event === 'escrow_refunded')).toBe(true);
  });

  it('resolves Disputed escrows for both outcomes (released_to_shop & refunded_to_buyer) and blocks arbiter while Disputed or paused', async () => {
    // 1) released_to_shop outcome
    const hShop = createFixtureHarness();
    const c1 = await hShop.coordinator.createOrderEscrowAccount({
      orderId: 'ord-disp-shop',
      asset: 'USDC',
      amountBaseUnits: 501_000n,
      idempotencyKey: 'k-c1',
    });
    hShop.setMirrorTransactions([
      {
        transaction_id: '0.0.1002@1700000300.1',
        consensus_timestamp: '1700000300.1',
        result: 'SUCCESS',
        name: 'CRYPTOTRANSFER',
        token_transfers: [
          { token_id: TESTNET_USDC_TOKEN_ID, account: hShop.accounts.buyer, amount: -501_000 },
          { token_id: TESTNET_USDC_TOKEN_ID, account: c1.escrow.hederaAccount, amount: 501_000 },
        ],
      },
    ]);
    await hShop.coordinator.verifyEscrowFunding({
      escrowId: c1.escrow.id,
      idempotencyKey: 'k-f1',
    });
    await hShop.coordinator.openDispute({
      escrowId: c1.escrow.id,
      idempotencyKey: 'k-d1',
      reason: 'Late handoff check',
    });

    // Arbiter refuses normal release, normal refund, and direct arbiter auth while Disputed
    await expect(
      hShop.coordinator.executeEscrowRelease({
        escrowId: c1.escrow.id,
        feeBps: 200,
        idempotencyKey: 'k-blocked-rel',
      }),
    ).rejects.toThrow(SignerPolicyError);
    await expect(
      hShop.coordinator.executeEscrowRefund({
        escrowId: c1.escrow.id,
        idempotencyKey: 'k-blocked-ref',
        nowMs: Date.now() + 10_000_000,
      }),
    ).rejects.toThrow(SignerPolicyError);
    expect(hShop.submittedTransfers).toHaveLength(0);

    // Pause flag blocks even dispute resolution
    hShop.signer.setEscrowPaused(true);
    await expect(
      hShop.coordinator.executeDisputeResolution({
        escrowId: c1.escrow.id,
        outcome: 'released_to_shop',
        resolvedBy: 'arbiter-1',
        feeBps: 200,
        idempotencyKey: 'k-res-paused',
      }),
    ).rejects.toThrow(/ESCROW_PAUSED=true/);
    expect(hShop.submittedTransfers).toHaveLength(0);

    hShop.signer.setEscrowPaused(false);
    const resolvedShop = await hShop.coordinator.executeDisputeResolution({
      escrowId: c1.escrow.id,
      outcome: 'released_to_shop',
      resolvedBy: 'arbiter-1',
      feeBps: 200,
      idempotencyKey: 'k-res-shop',
    });
    expect(resolvedShop.escrow.state).toBe('Resolved');
    expect(resolvedShop.escrow.resolutionOutcome).toBe('released_to_shop');
    expect(resolvedShop.feeAmount).toBe(10_020n);
    expect(hShop.submittedTransfers).toHaveLength(1);
    const shopTransferTx = requireFirst(hShop.submittedTransfers);
    expect(
      extractTokenTransferRows(shopTransferTx).map(({ accountId, amount }) => ({
        accountId,
        amount,
      })),
    ).toEqual(
      [
        { accountId: c1.escrow.hederaAccount, amount: -501_000n },
        { accountId: hShop.accounts.shop, amount: 490_980n },
        { accountId: hShop.accounts.market, amount: 10_020n },
      ].sort((a, b) => a.accountId.localeCompare(b.accountId)),
    );
    expect(extractSignersHex(shopTransferTx).sort()).toEqual(
      [
        hShop.keys.shopKey.publicKey.toStringRaw(),
        hShop.keys.arbiterKey.publicKey.toStringRaw(),
      ].sort(),
    );
    const shopOutbox = hShop.store.outbox.find((o) => o.event === 'escrow_dispute_resolved');
    expect(shopOutbox?.payload['outcome']).toBe('released_to_shop');

    // 2) refunded_to_buyer outcome (full refund, 0 fee, buyer + arbiter)
    const hBuyer = createFixtureHarness();
    const c2 = await hBuyer.coordinator.createOrderEscrowAccount({
      orderId: 'ord-disp-buyer',
      asset: 'USDC',
      amountBaseUnits: 501_000n,
      idempotencyKey: 'k-c2',
    });
    hBuyer.setMirrorTransactions([
      {
        transaction_id: '0.0.1002@1700000301.1',
        consensus_timestamp: '1700000301.1',
        result: 'SUCCESS',
        name: 'CRYPTOTRANSFER',
        token_transfers: [
          { token_id: TESTNET_USDC_TOKEN_ID, account: hBuyer.accounts.buyer, amount: -501_000 },
          { token_id: TESTNET_USDC_TOKEN_ID, account: c2.escrow.hederaAccount, amount: 501_000 },
        ],
      },
    ]);
    await hBuyer.coordinator.verifyEscrowFunding({
      escrowId: c2.escrow.id,
      idempotencyKey: 'k-f2',
    });
    await hBuyer.coordinator.openDispute({
      escrowId: c2.escrow.id,
      idempotencyKey: 'k-d2',
      reason: 'Spoiled batch',
    });

    const resolvedBuyer = await hBuyer.coordinator.executeDisputeResolution({
      escrowId: c2.escrow.id,
      outcome: 'refunded_to_buyer',
      resolvedBy: 'arbiter-1',
      feeBps: 200,
      idempotencyKey: 'k-res-buyer',
    });
    expect(resolvedBuyer.escrow.state).toBe('Resolved');
    expect(resolvedBuyer.escrow.resolutionOutcome).toBe('refunded_to_buyer');
    expect(resolvedBuyer.feeAmount).toBe(0n);
    expect(hBuyer.submittedTransfers).toHaveLength(1);
    const buyerTransferTx = requireFirst(hBuyer.submittedTransfers);
    expect(
      extractTokenTransferRows(buyerTransferTx).map(({ accountId, amount }) => ({
        accountId,
        amount,
      })),
    ).toEqual(
      [
        { accountId: c2.escrow.hederaAccount, amount: -501_000n },
        { accountId: hBuyer.accounts.buyer, amount: 501_000n },
      ].sort((a, b) => a.accountId.localeCompare(b.accountId)),
    );
    expect(extractSignersHex(buyerTransferTx).sort()).toEqual(
      [
        hBuyer.keys.buyerKey.publicKey.toStringRaw(),
        hBuyer.keys.arbiterKey.publicKey.toStringRaw(),
      ].sort(),
    );
    const buyerOutbox = hBuyer.store.outbox.find((o) => o.event === 'escrow_dispute_resolved');
    expect(buyerOutbox?.payload['outcome']).toBe('refunded_to_buyer');
  });

  it('rejects feeBps over MAX_FEE_BPS and amounts over per-order max before signing or submitting', async () => {
    const h = createFixtureHarness({ maxFeeBps: 500, perOrderMaxPaise: 50_000 });

    await expect(
      h.coordinator.createOrderEscrowAccount({
        orderId: 'ord-over-max',
        asset: 'USDC',
        amountBaseUnits: 500_000n,
        orderAmountPaise: 50_001,
        idempotencyKey: 'k-over-max',
      }),
    ).rejects.toThrow(/PER_ORDER_MAX_PAISE/);
    expect(h.submittedCreates).toHaveLength(0);

    const c = await h.coordinator.createOrderEscrowAccount({
      orderId: 'ord-fee-cap',
      asset: 'USDC',
      amountBaseUnits: 500_000n,
      orderAmountPaise: 4_250,
      idempotencyKey: 'k-c-fee',
    });
    h.setMirrorTransactions([
      {
        transaction_id: '0.0.1002@1700000400.1',
        consensus_timestamp: '1700000400.1',
        result: 'SUCCESS',
        name: 'CRYPTOTRANSFER',
        token_transfers: [
          { token_id: TESTNET_USDC_TOKEN_ID, account: h.accounts.buyer, amount: -500_000 },
          { token_id: TESTNET_USDC_TOKEN_ID, account: c.escrow.hederaAccount, amount: 500_000 },
        ],
      },
    ]);
    await h.coordinator.verifyEscrowFunding({ escrowId: c.escrow.id, idempotencyKey: 'k-f-fee' });
    await h.store.confirmForTest(c.escrow.id);

    await expect(
      h.coordinator.executeEscrowRelease({
        escrowId: c.escrow.id,
        feeBps: 501,
        idempotencyKey: 'k-rel-over-fee',
      }),
    ).rejects.toThrow(/exceeds MAX_FEE_BPS/);
    expect(h.submittedTransfers).toHaveLength(0);

    // Non-Confirmed transition directly fails as expected
    const h2 = createFixtureHarness();
    const c2 = await h2.coordinator.createOrderEscrowAccount({
      orderId: 'ord-not-conf',
      asset: 'USDC',
      amountBaseUnits: 500_000n,
      idempotencyKey: 'k-nc',
    });
    await expect(
      h2.coordinator.executeEscrowRelease({
        escrowId: c2.escrow.id,
        feeBps: 200,
        idempotencyKey: 'k-nc-rel',
      }),
    ).rejects.toThrow(InvalidEscrowTransitionError);
  });

  it('refunds unlisted third-party HBAR deposit using scoped one-time permit without adding to general allow-list', async () => {
    const h = createFixtureHarness();
    const created = await h.coordinator.createOrderEscrowAccount({
      orderId: 'ord-third-party-hbar',
      asset: 'USDC',
      amountBaseUnits: 500_000n,
      idempotencyKey: 'k-create-3p',
    });

    const unlistedSender = '0.0.888888';
    h.setMirrorTransactions([
      {
        transaction_id: '0.0.888888@1700000500.1',
        consensus_timestamp: '1700000500.1',
        result: 'SUCCESS',
        name: 'CRYPTOTRANSFER',
        transfers: [
          { account: unlistedSender, amount: -850_000 },
          { account: created.escrow.hederaAccount, amount: 750_000 },
          { account: '0.0.98', amount: 100_000 },
        ],
      },
    ]);

    const res = await h.coordinator.verifyEscrowFunding({
      escrowId: created.escrow.id,
      idempotencyKey: 'k-verify-3p',
    });

    expect(res.outcome).toBe('rejected_refunded');
    expect(res.escrow.state).toBe('Created');
    expect(h.submittedTransfers).toHaveLength(1);
    const refundTx = requireFirst(h.submittedTransfers);
    const hbarTransfers: Array<{ accountId: string; tinybars: bigint }> = [];
    for (const [acct, amt] of refundTx.hbarTransfers) {
      hbarTransfers.push({
        accountId: acct.toString(),
        tinybars: BigInt(amt.toTinybars().toString()),
      });
    }
    expect(hbarTransfers.sort((a, b) => a.accountId.localeCompare(b.accountId))).toEqual(
      [
        { accountId: unlistedSender, tinybars: 750_000n },
        { accountId: created.escrow.hederaAccount, tinybars: -750_000n },
      ].sort((a, b) => a.accountId.localeCompare(b.accountId)),
    );
    expect(extractSignersHex(refundTx).sort()).toEqual(
      [h.keys.buyerKey.publicKey.toStringRaw(), h.keys.arbiterKey.publicKey.toStringRaw()].sort(),
    );

    // Unlisted sender was NOT added to the general allow-list afterward
    expect(() =>
      h.signer.authorize({
        requestingService: 'escrow-coordinator',
        reason: 'unauthorized follow-up transfer',
        role: 'market',
        txType: 'crypto_transfer',
        destination: unlistedSender,
        asset: 'HBAR',
        amountBaseUnits: 1000n,
      }),
    ).toThrow(/not on signer allow-list/);
  });

  it('prevents double transfer submission on crash after submit but before DB commit via pending_tx_id + Mirror check', async () => {
    const h = createFixtureHarness();
    const created = await h.coordinator.createOrderEscrowAccount({
      orderId: 'ord-crash-retry',
      asset: 'USDC',
      amountBaseUnits: 500_000n,
      idempotencyKey: 'k-create-crash',
    });
    h.setMirrorTransactions([
      {
        transaction_id: '0.0.1002@1700000600.1',
        consensus_timestamp: '1700000600.1',
        result: 'SUCCESS',
        name: 'CRYPTOTRANSFER',
        token_transfers: [
          { token_id: TESTNET_USDC_TOKEN_ID, account: h.accounts.buyer, amount: -500_000 },
          {
            token_id: TESTNET_USDC_TOKEN_ID,
            account: created.escrow.hederaAccount,
            amount: 500_000,
          },
        ],
      },
    ]);
    await h.coordinator.verifyEscrowFunding({
      escrowId: created.escrow.id,
      idempotencyKey: 'k-fund-crash',
    });
    await h.store.confirmForTest(created.escrow.id);

    // Simulate process crash after Hedera submit succeeds, right before DB commits Released
    h.store.simulateCrashOnNextReleaseCommit();
    await expect(
      h.coordinator.executeEscrowRelease({
        escrowId: created.escrow.id,
        feeBps: 200,
        idempotencyKey: 'k-rel-crash-1',
      }),
    ).rejects.toThrow(/Simulated DB crash/);

    const midFlight = await h.store.getEscrowWithDeadline(created.escrow.id);
    expect(midFlight?.escrow.state).toBe('Confirmed');
    expect(midFlight?.escrow.pendingTxId).toBeTruthy();
    expect(midFlight?.escrow.pendingTxOp).toBe('release');
    expect(h.submittedTransfers).toHaveLength(1);

    // Retry finds saved pendingTxId on Mirror Node with result=SUCCESS -> commits Released WITHOUT resubmitting
    const retried = await h.coordinator.executeEscrowRelease({
      escrowId: created.escrow.id,
      feeBps: 200,
      idempotencyKey: 'k-rel-crash-retry',
    });
    expect(retried.escrow.state).toBe('Released');
    expect(retried.escrow.pendingTxId).toBeNull();
    expect(retried.txId).toBe(midFlight?.escrow.pendingTxId);
    expect(h.submittedTransfers).toHaveLength(1);
  });

  it('enforces PER_ORDER_MAX_PAISE in USDC base units converted with the order INR_PER_USD at cap boundary', async () => {
    const h = createFixtureHarness({
      perOrderMaxPaise: 85_000, // Rs 850.00
      perTxMaxUsdcUnits: 100_000_000n,
    });

    // Order with recorded INR_PER_USD = 100.000000 -> cap = 8,500,000 USDC units (8.500000 USDC)
    expect(computePerOrderMaxUsdcUnits(85_000, '100.000000')).toBe(8_500_000n);
    h.store.seedInrPerUsd('ord-cap-ok', '100.000000');
    const atCap = await h.coordinator.createOrderEscrowAccount({
      orderId: 'ord-cap-ok',
      asset: 'USDC',
      amountBaseUnits: 8_500_000n,
      idempotencyKey: 'k-cap-ok',
    });
    expect(atCap.escrow.amount).toBe('8500000');

    // 1 USDC base unit over converted cap (8,500,001n) is rejected by signer
    h.store.seedInrPerUsd('ord-cap-over', '100.000000');
    await expect(
      h.coordinator.createOrderEscrowAccount({
        orderId: 'ord-cap-over',
        asset: 'USDC',
        amountBaseUnits: 8_500_001n,
        idempotencyKey: 'k-cap-over',
      }),
    ).rejects.toThrow(/PER_ORDER_MAX_PAISE/);
  });

  it('polls Mirror Node through bounded lag before settling without resubmit', async () => {
    const h = createFixtureHarness();
    const created = await h.coordinator.createOrderEscrowAccount({
      orderId: 'ord-lag-poll',
      asset: 'USDC',
      amountBaseUnits: 500_000n,
      idempotencyKey: 'k-create-lag',
    });
    h.setMirrorTransactions([
      {
        transaction_id: '0.0.1002@1700000700.1',
        consensus_timestamp: '1700000700.1',
        result: 'SUCCESS',
        name: 'CRYPTOTRANSFER',
        token_transfers: [
          { token_id: TESTNET_USDC_TOKEN_ID, account: h.accounts.buyer, amount: -500_000 },
          {
            token_id: TESTNET_USDC_TOKEN_ID,
            account: created.escrow.hederaAccount,
            amount: 500_000,
          },
        ],
      },
    ]);
    await h.coordinator.verifyEscrowFunding({
      escrowId: created.escrow.id,
      idempotencyKey: 'k-fund-lag',
    });
    await h.store.confirmForTest(created.escrow.id);

    h.store.simulateCrashOnNextReleaseCommit();
    await expect(
      h.coordinator.executeEscrowRelease({
        escrowId: created.escrow.id,
        feeBps: 200,
        idempotencyKey: 'k-lag-1',
      }),
    ).rejects.toThrow(/Simulated DB crash/);

    const savedId =
      (await h.store.getEscrowWithDeadline(created.escrow.id))?.escrow.pendingTxId ?? '';
    expect(savedId).toBeTruthy();

    // First 2 Mirror Node polls return empty (lag); 3rd returns SUCCESS
    h.setMirrorLagPolls(2);
    const retried = await h.coordinator.executeEscrowRelease({
      escrowId: created.escrow.id,
      feeBps: 200,
      idempotencyKey: 'k-lag-retry',
    });
    expect(retried.escrow.state).toBe('Released');
    expect(h.txLookupCounts.get(toMirrorTransactionId(savedId))).toBe(3);
    expect(h.submittedTransfers).toHaveLength(1);
  });

  it('reuses the exact saved frozen tx on retry when absent on Mirror Node and recovers DUPLICATE_TRANSACTION via receipt', async () => {
    const h = createFixtureHarness();
    const created = await h.coordinator.createOrderEscrowAccount({
      orderId: 'ord-dup-recovery',
      asset: 'USDC',
      amountBaseUnits: 500_000n,
      idempotencyKey: 'k-create-dup',
    });
    h.setMirrorTransactions([
      {
        transaction_id: '0.0.1002@1700000800.1',
        consensus_timestamp: '1700000800.1',
        result: 'SUCCESS',
        name: 'CRYPTOTRANSFER',
        token_transfers: [
          { token_id: TESTNET_USDC_TOKEN_ID, account: h.accounts.buyer, amount: -500_000 },
          {
            token_id: TESTNET_USDC_TOKEN_ID,
            account: created.escrow.hederaAccount,
            amount: 500_000,
          },
        ],
      },
    ]);
    await h.coordinator.verifyEscrowFunding({
      escrowId: created.escrow.id,
      idempotencyKey: 'k-fund-dup',
    });
    await h.store.confirmForTest(created.escrow.id);

    // First attempt crashes during network transport after pendingTxBytes saved (not yet in Mirror Node)
    h.setNextSubmitError(new Error('ETIMEDOUT before response'));
    await expect(
      h.coordinator.executeEscrowRelease({
        escrowId: created.escrow.id,
        feeBps: 200,
        idempotencyKey: 'k-dup-1',
      }),
    ).rejects.toThrow(/ETIMEDOUT/);

    const pending = (await h.store.getEscrowWithDeadline(created.escrow.id))?.escrow;
    const savedTxId = pending?.pendingTxId ?? '';
    expect(savedTxId).toBeTruthy();
    expect(pending?.pendingTxBytes).toBeTruthy();
    expect(h.submittedTransfers).toHaveLength(1);

    // Meanwhile the first tx actually reached node/consensus without appearing on Mirror Node yet:
    // Retry polls Mirror Node (4 empty polls), then reuses the EXACT saved frozen tx (same txId!),
    // receives DUPLICATE_TRANSACTION, fetches receipt SUCCESS, and finishes committing Released.
    h.consensusReceipts.set(toMirrorTransactionId(savedTxId), { status: 'SUCCESS' });
    h.setNextSubmitError(
      Object.assign(new Error('precheck failed: DUPLICATE_TRANSACTION'), {
        status: Status.DuplicateTransaction,
      }),
    );

    const recovered = await h.coordinator.executeEscrowRelease({
      escrowId: created.escrow.id,
      feeBps: 200,
      idempotencyKey: 'k-dup-retry',
    });

    expect(recovered.escrow.state).toBe('Released');
    expect(recovered.txId).toBe(savedTxId);
    expect(h.txLookupCounts.get(toMirrorTransactionId(savedTxId))).toBe(4);
    expect(h.receiptLookupCounts.get(toMirrorTransactionId(savedTxId))).toBe(1);
    expect(h.submittedTransfers).toHaveLength(2);
    expect(h.submittedTransfers[0]?.transactionId?.toString()).toBe(savedTxId);
    expect(h.submittedTransfers[1]?.transactionId?.toString()).toBe(savedTxId);
  });
});
