import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountId, Client, TransactionId, TransferTransaction } from '@hiero-ledger/sdk';
import {
  DEFAULT_TESTNET_MIRROR_NODE_URL,
  HcsPublisher,
  MirrorNodeClient,
  TESTNET_USDC_TOKEN_ID,
  createHederaSignerFromEnv,
  createSdkHcsTransport,
  parseEnvContent,
  parseHederaPrivateKey,
  toMirrorTransactionId,
} from '@shelflife/hedera';
import {
  HederaEscrowCoordinator,
  createSdkEscrowTransport,
  type EscrowStore,
} from './hedera-escrow.js';
import type { EscrowRecord, PendingEscrowTxOp } from './service.js';
import type { EscrowResolutionOutcome, EscrowState } from './state-machine.js';

function hashscanTxUrl(txId: string): string {
  return `https://hashscan.io/testnet/transaction/${toMirrorTransactionId(txId)}`;
}

function hashscanAccountUrl(accountId: string): string {
  return `https://hashscan.io/testnet/account/${accountId}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveFn) => {
    setTimeout(resolveFn, ms);
  });
}

class EphemeralVerificationStore implements EscrowStore {
  private readonly escrows = new Map<
    string,
    { record: EscrowRecord; deadlineMs: number; inrPerUsd: string }
  >();
  private readonly deadlines = new Map<string, number>();
  private readonly rates = new Map<string, string>();
  private seq = 0;

  seedOrder(orderId: string, deadlineMs: number, inrPerUsd = '85.000000'): void {
    this.deadlines.set(orderId, deadlineMs);
    this.rates.set(orderId, inrPerUsd);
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
      id: `verify-esc-${String(this.seq)}`,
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
    this.escrows.set(record.id, {
      record,
      deadlineMs: this.deadlines.get(input.orderId) ?? Date.now() + 300_000,
      inrPerUsd: this.rates.get(input.orderId) ?? '85.000000',
    });
    return Promise.resolve({ escrow: { ...record }, replayed: false });
  }

  private setState(escrowId: string, state: EscrowState, outcome?: EscrowResolutionOutcome) {
    const entry = this.escrows.get(escrowId);
    if (!entry) throw new Error(`Missing escrow ${escrowId}`);
    const clearPending = state === 'Released' || state === 'Refunded' || state === 'Resolved';
    entry.record = {
      ...entry.record,
      state,
      resolutionOutcome: outcome ?? entry.record.resolutionOutcome,
      pendingTxId: clearPending ? null : entry.record.pendingTxId,
      pendingTxOp: clearPending ? null : entry.record.pendingTxOp,
      pendingTxBytes: clearPending ? null : entry.record.pendingTxBytes,
      updatedAt: new Date().toISOString(),
    };
    return { escrow: { ...entry.record }, replayed: false };
  }

  markFunded(input: { escrowId: string }) {
    return Promise.resolve(this.setState(input.escrowId, 'Funded'));
  }

  advanceToConfirmed(escrowId: string): void {
    this.setState(escrowId, 'Claimed');
    this.setState(escrowId, 'Confirmed');
  }

  releaseEscrow(input: { escrowId: string }) {
    return Promise.resolve(this.setState(input.escrowId, 'Released'));
  }

  expireEscrow(input: { escrowId: string }) {
    return Promise.resolve(this.setState(input.escrowId, 'Expired'));
  }

  refundEscrow(input: { escrowId: string }) {
    return Promise.resolve(this.setState(input.escrowId, 'Refunded'));
  }

  openDispute(input: { escrowId: string }) {
    return Promise.resolve(this.setState(input.escrowId, 'Disputed'));
  }

  resolveDispute(input: { escrowId: string; outcome: EscrowResolutionOutcome }) {
    return Promise.resolve(this.setState(input.escrowId, 'Resolved', input.outcome));
  }

  logFundingRejectedRefund(input: { escrowId: string }) {
    const entry = this.escrows.get(input.escrowId);
    if (!entry) throw new Error(`Missing escrow ${input.escrowId}`);
    return Promise.resolve({ escrow: { ...entry.record }, replayed: false });
  }

  recordEscrowCreationCost(input: { escrowId: string }) {
    const entry = this.escrows.get(input.escrowId);
    if (!entry) throw new Error(`Missing escrow ${input.escrowId}`);
    return Promise.resolve({ escrow: { ...entry.record }, replayed: false });
  }

  savePendingTransferTx(input: {
    escrowId: string;
    op: PendingEscrowTxOp;
    txId: string;
    txBytesBase64: string;
  }) {
    const entry = this.escrows.get(input.escrowId);
    if (!entry) return Promise.reject(new Error(`Missing escrow ${input.escrowId}`));
    entry.record = {
      ...entry.record,
      pendingTxId: input.txId,
      pendingTxOp: input.op,
      pendingTxBytes: input.txBytesBase64,
    };
    return Promise.resolve({ ...entry.record });
  }

  getOrderContext(orderId: string) {
    return Promise.resolve({
      inrPerUsd: this.rates.get(orderId) ?? '85.000000',
      deadlineMs: this.deadlines.get(orderId) ?? Date.now() + 300_000,
    });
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

async function pollUntilFundedOnMirror(
  mirrorNode: MirrorNodeClient,
  escrowAccountId: string,
  fundingTxId: string,
): Promise<void> {
  for (let i = 0; i < 15; i += 1) {
    const txs = await mirrorNode.fetchAccountTransactions(escrowAccountId, { order: 'desc' });
    if (txs.some((t) => t.transaction_id === toMirrorTransactionId(fundingTxId))) {
      return;
    }
    await sleep(1500);
  }
  throw new Error(
    `Timed out waiting for funding tx ${fundingTxId} on Mirror Node for ${escrowAccountId}`,
  );
}

async function summarizeEscrowUsdcFlow(
  mirrorNode: MirrorNodeClient,
  escrowAccountId: string,
  expectedTxCountAtEnd: number,
): Promise<{
  moneyIn: bigint;
  moneyOut: bigint;
  moneyHeld: bigint;
}> {
  for (let i = 0; i < 15; i += 1) {
    const txs = await mirrorNode.fetchAccountTransactions(escrowAccountId, { order: 'desc' });
    const bal = await mirrorNode.fetchAccountBalance(escrowAccountId);
    const tokenEntry = bal?.tokens.find((t) => t.token_id === TESTNET_USDC_TOKEN_ID);
    const moneyHeld = BigInt(tokenEntry?.balance ?? 0);

    let moneyIn = 0n;
    let moneyOut = 0n;
    let usdcTxSeen = 0;
    for (const tx of txs) {
      if (tx.result !== 'SUCCESS') continue;
      for (const tt of tx.token_transfers ?? []) {
        if (tt.token_id !== TESTNET_USDC_TOKEN_ID || tt.account !== escrowAccountId) continue;
        usdcTxSeen += 1;
        const amt = BigInt(tt.amount);
        if (amt > 0n) moneyIn += amt;
        if (amt < 0n) moneyOut += -amt;
      }
    }

    if (
      usdcTxSeen >= expectedTxCountAtEnd &&
      moneyHeld === 0n &&
      moneyIn === moneyOut + moneyHeld
    ) {
      return { moneyIn, moneyOut, moneyHeld };
    }
    await sleep(1500);
  }
  throw new Error(`Mirror Node balance reconciliation did not converge for ${escrowAccountId}`);
}

export async function runLiveEscrowTestnetVerification(
  envPath = resolve(process.cwd(), '.env'),
): Promise<void> {
  const envMap = parseEnvContent(readFileSync(envPath, 'utf8'));
  const network = (envMap['HEDERA_NETWORK'] ?? '').trim();
  if (network !== 'testnet') {
    throw new Error(
      `Refusing to run: HEDERA_NETWORK must be "testnet" (got "${network || 'unset'}")`,
    );
  }

  const mirrorUrl = envMap['MIRROR_NODE_URL']?.trim() || DEFAULT_TESTNET_MIRROR_NODE_URL;
  const buyerAccountId = (envMap['BUYER_AGENT_ACCOUNT_ID'] ?? '').trim();
  const marketAccountId = (envMap['MARKET_AGENT_ACCOUNT_ID'] ?? '').trim();
  const marketKey = (envMap['MARKET_AGENT_PRIVATE_KEY'] ?? '').trim();
  const ordersTopicId = (envMap['HCS_TOPIC_ORDERS'] ?? '').trim();

  if (!buyerAccountId || !marketAccountId || !marketKey) {
    throw new Error(
      'BUYER_AGENT_ACCOUNT_ID, MARKET_AGENT_ACCOUNT_ID, and MARKET_AGENT_PRIVATE_KEY must be set in .env',
    );
  }

  const mirrorNode = new MirrorNodeClient(mirrorUrl);
  const buyerBal = await mirrorNode.fetchAccountBalance(buyerAccountId);
  const buyerUsdc = BigInt(
    buyerBal?.tokens.find((t) => t.token_id === TESTNET_USDC_TOKEN_ID)?.balance ?? 0,
  );
  const orderAmount = 50_000n; // 0.050000 USDC per test order (2 orders = 0.100000 USDC total)
  const requiredTotal = orderAmount * 2n;

  if (buyerUsdc < requiredTotal) {
    throw new Error(
      `Buyer ${buyerAccountId} has ${buyerUsdc.toString()} USDC base units (${TESTNET_USDC_TOKEN_ID}); need at least ${requiredTotal.toString()} (0.10 USDC). Drip testnet USDC via https://faucet.circle.com to ${buyerAccountId} first.`,
    );
  }

  const signer = createHederaSignerFromEnv(envMap);
  const client = Client.forTestnet();
  client.setOperator(AccountId.fromString(marketAccountId), parseHederaPrivateKey(marketKey));

  const store = new EphemeralVerificationStore();
  const coordinator = new HederaEscrowCoordinator({
    escrowService: store,
    signer,
    transport: createSdkEscrowTransport(client, mirrorNode),
    mirrorPollAttempts: 8,
    mirrorPollIntervalMs: 1500,
  });

  async function fundFromBuyer(escrowAccountId: string, orderId: string, amount: bigint) {
    signer.allowDestination(escrowAccountId);
    const tx = new TransferTransaction()
      .addTokenTransfer(TESTNET_USDC_TOKEN_ID, buyerAccountId, -amount)
      .addTokenTransfer(TESTNET_USDC_TOKEN_ID, escrowAccountId, amount)
      .setTransactionId(TransactionId.generate(AccountId.fromString(buyerAccountId)))
      .freezeWith(client);

    const signed = await signer.authorizeAndSignTransaction(
      {
        requestingService: 'live-escrow-verify',
        reason: `fund_test_order:${orderId}`,
        role: 'buyer',
        txType: 'token_transfer',
        destination: escrowAccountId,
        asset: 'USDC',
        tokenId: TESTNET_USDC_TOKEN_ID,
        amountBaseUnits: amount,
        inrPerUsd: '85.000000',
        orderId,
        isEscrowOperation: true,
      },
      tx,
    );
    const response = await signed.execute(client);
    await response.getReceipt(client);
    return response.transactionId.toString();
  }

  try {
    // Order 1: Created -> Funded -> Claimed -> Confirmed -> Released (feeBps = 200 -> 1000 units fee)
    const ord1Id = `testnet-verify-release-${String(Date.now())}`;
    store.seedOrder(ord1Id, Date.now() + 600_000, '85.000000');
    const c1 = await coordinator.createOrderEscrowAccount({
      orderId: ord1Id,
      asset: 'USDC',
      amountBaseUnits: orderAmount,
      idempotencyKey: `k-${ord1Id}-create`,
      inrPerUsd: '85.000000',
    });
    const fund1TxId = await fundFromBuyer(c1.escrow.hederaAccount, ord1Id, orderAmount);
    await pollUntilFundedOnMirror(mirrorNode, c1.escrow.hederaAccount, fund1TxId);
    await coordinator.verifyEscrowFunding({
      escrowId: c1.escrow.id,
      idempotencyKey: `k-${ord1Id}-fund`,
    });
    store.advanceToConfirmed(c1.escrow.id);
    const rel1 = await coordinator.executeEscrowRelease({
      escrowId: c1.escrow.id,
      feeBps: 200,
      idempotencyKey: `k-${ord1Id}-release`,
    });
    const recon1 = await summarizeEscrowUsdcFlow(mirrorNode, c1.escrow.hederaAccount, 2);

    // Order 2: Created -> Funded -> short deadline passes -> Expired -> Refunded
    const ord2Id = `testnet-verify-refund-${String(Date.now())}`;
    const shortDeadlineMs = Date.now() + 12_000;
    store.seedOrder(ord2Id, shortDeadlineMs, '85.000000');
    const c2 = await coordinator.createOrderEscrowAccount({
      orderId: ord2Id,
      asset: 'USDC',
      amountBaseUnits: orderAmount,
      idempotencyKey: `k-${ord2Id}-create`,
      inrPerUsd: '85.000000',
    });
    const fund2TxId = await fundFromBuyer(c2.escrow.hederaAccount, ord2Id, orderAmount);
    await pollUntilFundedOnMirror(mirrorNode, c2.escrow.hederaAccount, fund2TxId);
    await coordinator.verifyEscrowFunding({
      escrowId: c2.escrow.id,
      idempotencyKey: `k-${ord2Id}-fund`,
    });

    const waitMs = shortDeadlineMs + 1500 - Date.now();
    if (waitMs > 0) {
      await sleep(waitMs);
    }
    const ref2 = await coordinator.executeEscrowRefund({
      escrowId: c2.escrow.id,
      idempotencyKey: `k-${ord2Id}-refund`,
      nowMs: Date.now(),
    });
    const recon2 = await summarizeEscrowUsdcFlow(mirrorNode, c2.escrow.hederaAccount, 2);

    let hcsCheck: { topicId: string; sequenceNumber: number; transactionId: string } | null = null;
    if (ordersTopicId && !signer.isEscrowPaused()) {
      const publisher = new HcsPublisher({
        transport: createSdkHcsTransport(client, signer),
        storeOversizedPayload: () => Promise.reject(new Error('Unexpected oversized payload')),
      });
      const published = await publisher.publish({
        topicId: ordersTopicId,
        reason: 'phase-7c live escrow testnet verification',
        requestingService: 'live-escrow-verify',
        record: {
          v: 1,
          type: 'system_check',
          event: 'escrow_testnet_verification',
          releaseEscrowAccount: c1.escrow.hederaAccount,
          refundEscrowAccount: c2.escrow.hederaAccount,
          ts: new Date().toISOString(),
        },
      });
      hcsCheck = {
        topicId: ordersTopicId,
        sequenceNumber: published.sequenceNumber,
        transactionId: published.transactionId,
      };
    }

    const summary = {
      order1Release: {
        escrowAccount: c1.escrow.hederaAccount,
        escrowAccountHashScan: hashscanAccountUrl(c1.escrow.hederaAccount),
        createTxId: c1.createTxId,
        createHashScan: hashscanTxUrl(c1.createTxId),
        associateTxId: c1.associateTxId,
        associateHashScan: hashscanTxUrl(c1.associateTxId),
        fundTxId: fund1TxId,
        fundHashScan: hashscanTxUrl(fund1TxId),
        releaseTxId: rel1.txId,
        releaseHashScan: hashscanTxUrl(rel1.txId),
        shopAmountUsdcUnits: rel1.shopAmount.toString(),
        feeAmountUsdcUnits: rel1.feeAmount.toString(),
        mirrorCheck: {
          moneyIn: recon1.moneyIn.toString(),
          moneyOut: recon1.moneyOut.toString(),
          moneyHeld: recon1.moneyHeld.toString(),
        },
      },
      order2Refund: {
        escrowAccount: c2.escrow.hederaAccount,
        escrowAccountHashScan: hashscanAccountUrl(c2.escrow.hederaAccount),
        createTxId: c2.createTxId,
        createHashScan: hashscanTxUrl(c2.createTxId),
        associateTxId: c2.associateTxId,
        associateHashScan: hashscanTxUrl(c2.associateTxId),
        fundTxId: fund2TxId,
        fundHashScan: hashscanTxUrl(fund2TxId),
        refundTxId: ref2.txId,
        refundHashScan: ref2.txId ? hashscanTxUrl(ref2.txId) : null,
        mirrorCheck: {
          moneyIn: recon2.moneyIn.toString(),
          moneyOut: recon2.moneyOut.toString(),
          moneyHeld: recon2.moneyHeld.toString(),
        },
      },
      hcsSystemCheck: hcsCheck,
    };

    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } finally {
    client.close();
  }
}

const isEntrypoint =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  runLiveEscrowTestnetVerification().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Error: ${message}\n`);
    process.exit(1);
  });
}
