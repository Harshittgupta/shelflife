import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrivateKey } from '@hiero-ledger/sdk';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HCS_MAX_MESSAGE_BYTES,
  HcsPublisher,
  HederaSigner,
  MirrorNodeClient,
  OutboxRelay,
  PiiLeakError,
  SHOPPER_SERVICE_ACCOUNT_ID,
  SHOPPER_SERVICE_MAX_TINYBARS,
  SignerPolicyError,
  assertNoPiiPayload,
  buildSaleHcsRecord,
  checkAgentBalances,
  computeLedgerUsdEstimate,
  computePerOrderMaxUsdcUnits,
  createHederaSignerFromEnv,
  findOutboxSequenceInMessages,
  formatMicroUsd,
  isCountedLedgerRecord,
  paiseToTinybars,
  provisionHcsTopicsInEnvFile,
  provisionTreasuryAccountInEnvFile,
  summarizeRevenueAndCosts,
  tinybarsToMicroUsd,
  toMirrorTransactionId,
  usdCentsToTinybars,
  type OutboxRow,
  type SignerAuditEntry,
} from './index.js';

const tempDirs: string[] = [];

function createTempEnv(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'shelflife-hedera-'));
  tempDirs.push(dir);
  const envPath = join(dir, '.env');
  writeFileSync(envPath, content, 'utf8');
  return envPath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function buildTestSigner(overrides?: {
  escrowPaused?: boolean;
  maxFeeBps?: number;
  perOrderMaxPaise?: number;
  perTxMaxTinybars?: bigint;
}) {
  const logs: SignerAuditEntry[] = [];
  const shopKey = PrivateKey.generateECDSA().toStringDer();
  const buyerKey = PrivateKey.generateECDSA().toStringDer();
  const arbiterKey = PrivateKey.generateECDSA().toStringDer();
  const marketKey = PrivateKey.generateECDSA().toStringDer();
  const submitKey = PrivateKey.generateECDSA().toStringDer();

  const signer = new HederaSigner({
    accounts: {
      shop: { accountId: '0.0.1001', privateKey: shopKey },
      buyer: { accountId: '0.0.1002', privateKey: buyerKey },
      market: { accountId: '0.0.1003', privateKey: marketKey },
      arbiter: { accountId: '0.0.1004', privateKey: arbiterKey },
    },
    treasuryAccountId: '0.0.2000',
    hcsSubmitKey: submitKey,
    hcsTopicIds: ['0.0.3001'],
    perTxMaxTinybars: overrides?.perTxMaxTinybars ?? 100_000_000n, // 1 HBAR default
    perTxMaxUsdcUnits: 10_000_000n, // 10 USDC
    perOrderMaxPaise: overrides?.perOrderMaxPaise ?? 50_000,
    maxFeeBps: overrides?.maxFeeBps ?? 500,
    escrowPaused: overrides?.escrowPaused ?? false,
    onAuditLog: (entry) => logs.push(entry),
  });

  return { signer, logs, keys: [shopKey, buyerKey, arbiterKey, marketKey, submitKey] };
}

describe('HederaSigner guardrails (§4.4 layer 2, §4.7)', () => {
  it('rejects destination not on allow-list, amount over cap, disallowed txType, and MAX_FEE_BPS breach', () => {
    const { signer, logs, keys } = buildTestSigner();

    // Unknown destination rejected
    expect(() =>
      signer.authorize({
        requestingService: 'escrow-service',
        reason: 'payout',
        role: 'buyer',
        txType: 'crypto_transfer',
        destination: '0.0.999999',
        asset: 'HBAR',
        amountBaseUnits: 1000n,
      }),
    ).toThrow(SignerPolicyError);

    // Amount over tinybars cap rejected
    expect(() =>
      signer.authorize({
        requestingService: 'escrow-service',
        reason: 'over-cap hbar',
        role: 'buyer',
        txType: 'crypto_transfer',
        destination: '0.0.1001',
        asset: 'HBAR',
        amountBaseUnits: 100_000_001n,
      }),
    ).toThrow(/PER_TX_MAX_TINYBARS/);

    // Amount over USDC cap rejected
    expect(() =>
      signer.authorize({
        requestingService: 'escrow-service',
        reason: 'over-cap usdc',
        role: 'buyer',
        txType: 'token_transfer',
        destination: '0.0.1001',
        asset: 'USDC',
        amountBaseUnits: 10_000_001n,
      }),
    ).toThrow(/PER_TX_MAX_USDC_UNITS/);

    // Disallowed txType rejected
    expect(() =>
      signer.authorize({
        requestingService: 'escrow-service',
        reason: 'bad tx',
        role: 'market',
        txType: 'contract_call',
        destination: '0.0.1001',
      }),
    ).toThrow(/not on signer allow-list/);

    // Fee above MAX_FEE_BPS rejected
    expect(() =>
      signer.authorize({
        requestingService: 'escrow-service',
        reason: 'high fee',
        role: 'arbiter',
        txType: 'token_transfer',
        destination: '0.0.1001',
        asset: 'USDC',
        amountBaseUnits: 1_000_000n,
        feeBps: 501,
      }),
    ).toThrow(/MAX_FEE_BPS/);

    // Valid allow-listed request succeeds
    expect(() =>
      signer.authorize({
        requestingService: 'escrow-service',
        reason: 'valid settlement',
        role: 'shop',
        txType: 'token_transfer',
        destination: '0.0.1003',
        asset: 'USDC',
        amountBaseUnits: 50_000n,
        feeBps: 200,
      }),
    ).not.toThrow();

    // Every request logged with reason and requestingService, and zero key material leaked
    expect(logs).toHaveLength(6);
    const serializedLogs = JSON.stringify(logs);
    for (const k of keys) {
      expect(serializedLogs).not.toContain(k);
    }
  });

  it('refuses arbiter and escrow signing when ESCROW_PAUSED=true', () => {
    const { signer } = buildTestSigner({ escrowPaused: true });

    expect(() =>
      signer.authorize({
        requestingService: 'escrow-service',
        reason: 'release escrow',
        role: 'arbiter',
        txType: 'token_transfer',
        destination: '0.0.1001',
        asset: 'USDC',
        amountBaseUnits: 100_000n,
        isEscrowOperation: true,
      }),
    ).toThrow(/ESCROW_PAUSED=true/);

    // Non-escrow HCS submit still works while escrow is paused
    expect(() =>
      signer.authorize({
        requestingService: 'outbox-relay',
        reason: 'publish sale',
        role: 'hcs_submit',
        txType: 'hcs_submit',
        destination: '0.0.3001',
        asset: 'HCS',
      }),
    ).not.toThrow();
  });

  it('rejects unwhitelisted assets/tokens, per-order max breaches, and arbiter signatures while Disputed', () => {
    const { signer } = buildTestSigner({ perOrderMaxPaise: 25_000 });

    expect(() =>
      signer.authorize({
        requestingService: 'escrow-service',
        reason: 'unsupported asset',
        role: 'buyer',
        txType: 'token_transfer',
        destination: '0.0.1001',
        asset: 'ETH' as unknown as 'USDC',
        amountBaseUnits: 100_000n,
      }),
    ).toThrow(/asset whitelist/i);

    expect(() =>
      signer.authorize({
        requestingService: 'escrow-service',
        reason: 'wrong token ID',
        role: 'buyer',
        txType: 'token_transfer',
        destination: '0.0.1001',
        asset: 'USDC',
        tokenId: '0.0.999999',
        amountBaseUnits: 100_000n,
      }),
    ).toThrow(/asset whitelist|whitelisted USDC/i);

    expect(() =>
      signer.authorize({
        requestingService: 'escrow-service',
        reason: 'order too large',
        role: 'shop',
        txType: 'token_transfer',
        destination: '0.0.1001',
        asset: 'USDC',
        tokenId: '0.0.429274',
        amountBaseUnits: 500_000n,
        orderAmountPaise: 25_001,
      }),
    ).toThrow(/PER_ORDER_MAX_PAISE/);

    signer.setOrderDisputed('ord-disputed-1', true);
    expect(() =>
      signer.authorize({
        requestingService: 'escrow-service',
        reason: 'normal release blocked while disputed',
        role: 'arbiter',
        txType: 'token_transfer',
        destination: '0.0.1001',
        asset: 'USDC',
        tokenId: '0.0.429274',
        amountBaseUnits: 500_000n,
        inrPerUsd: '85.000000',
        orderId: 'ord-disputed-1',
      }),
    ).toThrow(/Disputed/);
  });

  it('enforces PER_ORDER_MAX_PAISE in USDC base units converted with order INR_PER_USD and scopes refunds strictly', () => {
    // 85,000 paise / (85 INR/USD * 100 paise/INR) * 1e6 = 10,000,000 USDC base units (10.000000 USDC)
    expect(computePerOrderMaxUsdcUnits(85_000, '85.000000')).toBe(10_000_000n);
    // At INR_PER_USD = 100.000000, 85,000 paise = 8,500,000 USDC base units
    expect(computePerOrderMaxUsdcUnits(85_000, '100.000000')).toBe(8_500_000n);

    const { signer } = buildTestSigner({ perOrderMaxPaise: 85_000 });

    expect(() =>
      signer.authorize({
        requestingService: 'escrow-service',
        reason: 'at cap boundary',
        role: 'market',
        txType: 'escrow_create',
        destination: '0.0.1003',
        asset: 'USDC',
        tokenId: '0.0.429274',
        amountBaseUnits: 8_500_000n,
        inrPerUsd: '100.000000',
        isEscrowOperation: true,
      }),
    ).not.toThrow();

    expect(() =>
      signer.authorize({
        requestingService: 'escrow-service',
        reason: '1 base unit over converted cap',
        role: 'market',
        txType: 'escrow_create',
        destination: '0.0.1003',
        asset: 'USDC',
        tokenId: '0.0.429274',
        amountBaseUnits: 8_500_001n,
        inrPerUsd: '100.000000',
        isEscrowOperation: true,
      }),
    ).toThrow(/PER_ORDER_MAX_PAISE/);

    // Scoped refund permits ONLY the exact (escrow -> sender, amount, asset) once for buyer+arbiter
    signer.authorizeScopedRefund({
      orderId: 'ord-r1',
      escrowAccountId: '0.0.9500',
      senderAccountId: '0.0.888888',
      asset: 'HBAR',
      amountBaseUnits: 750_000n,
      mirrorTxId: '0.0.888888@1700000001.1',
    });

    // Wrong amount is rejected
    expect(() =>
      signer.authorize({
        requestingService: 'escrow-coordinator',
        reason: 'wrong refund amount',
        role: 'buyer',
        txType: 'crypto_transfer',
        destination: '0.0.888888',
        escrowAccountId: '0.0.9500',
        asset: 'HBAR',
        amountBaseUnits: 750_001n,
        orderId: 'ord-r1',
        feeBps: 0,
      }),
    ).toThrow(/not on signer allow-list/);

    // Buyer + arbiter consume the exact scoped refund once
    expect(() =>
      signer.authorize({
        requestingService: 'escrow-coordinator',
        reason: 'exact refund buyer',
        role: 'buyer',
        txType: 'crypto_transfer',
        destination: '0.0.888888',
        escrowAccountId: '0.0.9500',
        asset: 'HBAR',
        amountBaseUnits: 750_000n,
        orderId: 'ord-r1',
        feeBps: 0,
      }),
    ).not.toThrow();
    expect(() =>
      signer.authorize({
        requestingService: 'escrow-coordinator',
        reason: 'exact refund arbiter',
        role: 'arbiter',
        txType: 'crypto_transfer',
        destination: '0.0.888888',
        escrowAccountId: '0.0.9500',
        asset: 'HBAR',
        amountBaseUnits: 750_000n,
        orderId: 'ord-r1',
        feeBps: 0,
      }),
    ).not.toThrow();

    // Unlisted destination remains blocked for replay or any general transfer
    expect(() =>
      signer.authorize({
        requestingService: 'escrow-coordinator',
        reason: 'replay or general transfer',
        role: 'buyer',
        txType: 'crypto_transfer',
        destination: '0.0.888888',
        escrowAccountId: '0.0.9500',
        asset: 'HBAR',
        amountBaseUnits: 750_000n,
        orderId: 'ord-r1',
        feeBps: 0,
      }),
    ).toThrow(/not on signer allow-list/);

    expect(toMirrorTransactionId('0.0.1003@1700000001.000000123')).toBe(
      '0.0.1003-1700000001-000000123',
    );
  });

  it('enforces 1 HBAR HBAR-only per-call cap for shopper account 0.0.11727234 and excludes internal forecast calls from revenue totals', () => {
    const { signer } = buildTestSigner({ perTxMaxTinybars: 500_000_000n });
    signer.allowDestinationWithHbarCap(SHOPPER_SERVICE_ACCOUNT_ID, SHOPPER_SERVICE_MAX_TINYBARS);

    // 1 HBAR (100,000,000 tinybars) HBAR transfer succeeds
    expect(() =>
      signer.authorize({
        requestingService: 'x402-client',
        reason: 'shopper audit',
        role: 'market',
        txType: 'crypto_transfer',
        destination: SHOPPER_SERVICE_ACCOUNT_ID,
        asset: 'HBAR',
        amountBaseUnits: SHOPPER_SERVICE_MAX_TINYBARS,
      }),
    ).not.toThrow();

    // > 1 HBAR fails
    expect(() =>
      signer.authorize({
        requestingService: 'x402-client',
        reason: 'over cap shopper audit',
        role: 'market',
        txType: 'crypto_transfer',
        destination: SHOPPER_SERVICE_ACCOUNT_ID,
        asset: 'HBAR',
        amountBaseUnits: SHOPPER_SERVICE_MAX_TINYBARS + 1n,
      }),
    ).toThrow(/per-call cap/);

    // Non-HBAR (USDC) fails against HBAR-only allow-list
    expect(() =>
      signer.authorize({
        requestingService: 'x402-client',
        reason: 'wrong asset to shopper',
        role: 'market',
        txType: 'token_transfer',
        destination: SHOPPER_SERVICE_ACCOUNT_ID,
        asset: 'USDC',
        tokenId: '0.0.429274',
        amountBaseUnits: 50_000n,
      }),
    ).toThrow(/only for HBAR/);

    // summarizeRevenueAndCosts excludes internal OUR_ACCOUNTS forecast calls while counting outside callers
    const totals = summarizeRevenueAndCosts([
      { type: 'forecast_call', asset: 'USDC', amount: '50000', isInternal: true },
      { type: 'forecast_call', asset: 'USDC', amount: '50000', isInternal: false },
      { type: 'fee', asset: 'USDC', amount: '1000' },
    ]);
    expect(totals.revenueByAsset['USDC']).toBe(51_000n);
  });

  it('converts USD cents to integer tinybars via Mirror Node exchange rate', () => {
    const rate = {
      current_rate: {
        cent_equivalent: 159707,
        hbar_equivalent: 30000,
        expiration_time: 1796526000,
      },
      next_rate: {
        cent_equivalent: 153979,
        hbar_equivalent: 30000,
        expiration_time: 1796529600,
      },
      timestamp: '1796522462.163844104',
    };
    expect(usdCentsToTinybars(5, rate)).toBe(93_921_995n);
    expect(() => usdCentsToTinybars(0, rate)).toThrow(/Invalid USD cents/);
  });
});

describe('HCS records PII schema scan & publisher (§4.7, §8)', () => {
  it('accepts valid §4.7 sale record and rejects any personal fields or VPA/phone leaks', () => {
    const valid = buildSaleHcsRecord({
      orderId: 'ord-1',
      shopEns: 'ram-kirana.shelflife.eth',
      batchHash: '0xabc123',
      amount: '5000',
      asset: 'INR',
      rail: 'upi_direct',
      feeAmount: '0',
      paymentRef: '0xdeadbeef',
      ts: '2026-12-05T15:00:00.000Z',
    });
    expect(valid.v).toBe(1);

    const badPayloads: Array<Record<string, unknown>> = [
      { v: 1, type: 'sale', shopName: 'Ram Kirana', ts: '2026-12-05T00:00:00Z' },
      { v: 1, type: 'sale', upiVpa: 'ram@okicici', ts: '2026-12-05T00:00:00Z' },
      { v: 1, type: 'sale', paymentRef: 'ram@okicici', ts: '2026-12-05T00:00:00Z' },
      { v: 1, type: 'sale', nested: { phone: '9876543210' }, ts: '2026-12-05T00:00:00Z' },
      { v: 1, type: 'sale', note: 'call +91 9876543210', ts: '2026-12-05T00:00:00Z' },
      { v: 1, type: 'sale', fssaiLicence: '123456', ts: '2026-12-05T00:00:00Z' },
    ];

    for (const bad of badPayloads) {
      expect(() => {
        assertNoPiiPayload(bad);
      }).toThrow(PiiLeakError);
    }
  });

  it('excludes system_check and hcs_relay_smoke_check records from revenue and cost totals', () => {
    const records: Array<Record<string, unknown>> = [
      { v: 1, type: 'system_check', event: 'hcs_system_check', amount: '9999', asset: 'USDC' },
      { v: 1, type: 'cost', event: 'hcs_relay_smoke_check', amount: '9999', asset: 'USDC' },
      { v: 1, type: 'fee', amount: '50000', asset: 'USDC' },
      { v: 1, type: 'cost', amount: '10000', asset: 'USDC' },
    ];

    expect(isCountedLedgerRecord(records[0] ?? {})).toBe(false);
    expect(isCountedLedgerRecord(records[1] ?? {})).toBe(false);
    expect(isCountedLedgerRecord(records[2] ?? {})).toBe(true);

    const summary = summarizeRevenueAndCosts(records);
    expect(summary.excludedVerificationRecords).toBe(2);
    expect(summary.countedRecords).toBe(2);
    expect(summary.revenueByAsset['USDC']).toBe(50_000n);
    expect(summary.costsByAsset['USDC']).toBe(10_000n);
  });

  it('stores oversized payloads (>1024 bytes) off-chain by hash and submits compact envelope', async () => {
    const stored: Array<{ hash: string; payload: Record<string, unknown> }> = [];
    const submitted: string[] = [];

    const publisher = new HcsPublisher({
      transport: {
        submitMessage: (_topicId, msg) => {
          submitted.push(msg);
          return Promise.resolve({ sequenceNumber: 42, transactionId: '0.0.100@1.2' });
        },
      },
      storeOversizedPayload: (hash, payload) => {
        stored.push({ hash, payload });
        return Promise.resolve();
      },
    });

    const largeRecord = {
      v: 1,
      type: 'agent_decision',
      outboxId: 7,
      detail: 'x'.repeat(1200),
      ts: '2026-12-05T15:00:00.000Z',
    };

    const result = await publisher.publish({
      topicId: '0.0.3006',
      record: largeRecord,
      reason: 'oversized decision',
      requestingService: 'outbox-relay',
    });

    expect(result.offchain).toBe(true);
    expect(result.sequenceNumber).toBe(42);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.hash).toBe(result.payloadHash);
    expect(Buffer.byteLength(submitted[0] ?? '', 'utf8')).toBeLessThanOrEqual(
      HCS_MAX_MESSAGE_BYTES,
    );
    expect(JSON.parse(submitted[0] ?? '{}')).toMatchObject({
      v: 1,
      type: 'agent_decision',
      outboxId: 7,
      payloadHash: result.payloadHash,
      offchain: true,
    });
  });
});

describe('OutboxRelay reliability (§4.2, §4.7)', () => {
  it('publishes exactly once under transient failure and exponential backoff retry', async () => {
    const rows: Array<OutboxRow & { hcs_seq: number | null }> = [
      {
        id: 1,
        event: 'sale_settled',
        payload: { orderId: 'ord-1', amount: '5000', ts: '2026-12-05T15:00:00.000Z' },
        hcs_topic: 'sales',
        hcs_seq: null,
      },
    ];
    let currentTime = 10_000;
    let attempts = 0;

    const publisher = new HcsPublisher({
      transport: {
        submitMessage: () => {
          attempts += 1;
          if (attempts === 1) {
            return Promise.reject(new Error('transient network error'));
          }
          return Promise.resolve({ sequenceNumber: 99, transactionId: '0.0.100@1.2' });
        },
      },
      storeOversizedPayload: () => Promise.resolve(),
    });

    const relay = new OutboxRelay({
      store: {
        fetchUnpublished: () => Promise.resolve(rows.filter((r) => r.hcs_seq === null)),
        markPublished: (id, seq) => {
          const row = rows.find((r) => r.id === id);
          if (row) row.hcs_seq = seq;
          return Promise.resolve();
        },
      },
      publisher,
      topicMap: { sales: '0.0.5001' },
      baseBackoffMs: 5000,
      nowMs: () => currentTime,
    });

    // Attempt 1 fails -> row stays unpublished
    const run1 = await relay.runOnce();
    expect(run1).toMatchObject({ published: 0, failed: 1 });
    expect(rows[0]?.hcs_seq).toBeNull();

    // Immediately re-running inside backoff window skips without calling transport
    currentTime += 1000;
    const run2 = await relay.runOnce();
    expect(run2).toMatchObject({ published: 0, skippedBackoff: 1 });
    expect(attempts).toBe(1);

    // After backoff expires, retry succeeds once and marks row published
    currentTime += 5000;
    const run3 = await relay.runOnce();
    expect(run3).toMatchObject({ published: 1, failed: 0 });
    expect(rows[0]?.hcs_seq).toBe(99);
    expect(attempts).toBe(2);

    // Running again after confirmation does nothing
    const run4 = await relay.runOnce();
    expect(run4).toMatchObject({ published: 0, recovered: 0 });
    expect(attempts).toBe(2);
  });

  it('survives a crash mid-publish by recovering sequence from Mirror Node without re-submitting', async () => {
    const rows: Array<OutboxRow & { hcs_seq: number | null }> = [
      {
        id: 11,
        event: 'fee_charged',
        payload: { feeAmount: '100', ts: '2026-12-05T15:00:00.000Z' },
        hcs_topic: 'fees',
        hcs_seq: null,
      },
    ];
    let submitCount = 0;

    const publisher = new HcsPublisher({
      transport: {
        submitMessage: () => {
          submitCount += 1;
          return Promise.resolve({ sequenceNumber: 77, transactionId: '0.0.100@1.3' });
        },
      },
      storeOversizedPayload: () => Promise.resolve(),
    });

    // Simulate Mirror Node already has outboxId 11 at sequence 55 from pre-crash publish
    const mirrorMessages = [
      {
        consensus_timestamp: '1796480000.000000000',
        message: Buffer.from(JSON.stringify({ v: 1, type: 'fee', outboxId: 11 })).toString(
          'base64',
        ),
        sequence_number: 55,
        topic_id: '0.0.5003',
        text: JSON.stringify({ v: 1, type: 'fee', outboxId: 11 }),
        json: { v: 1, type: 'fee', outboxId: 11 },
      },
    ];

    const relay = new OutboxRelay({
      store: {
        fetchUnpublished: () => Promise.resolve(rows.filter((r) => r.hcs_seq === null)),
        markPublished: (id, seq) => {
          const row = rows.find((r) => r.id === id);
          if (row) row.hcs_seq = seq;
          return Promise.resolve();
        },
      },
      publisher,
      topicMap: { fees: '0.0.5003' },
      findPublishedByOutboxId: (_topicId, outboxId) =>
        Promise.resolve(findOutboxSequenceInMessages(mirrorMessages, outboxId)),
    });

    const res = await relay.runOnce();
    expect(res).toMatchObject({ recovered: 1, published: 0 });
    expect(submitCount).toBe(0);
    expect(rows[0]?.hcs_seq).toBe(55);
  });
});

describe('MirrorNodeClient pagination & low-balance alerts (§4.7)', () => {
  it('follows links.next across topic message and transaction pages and flags low balances', async () => {
    const responses: Record<string, unknown> = {
      'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.3001/messages?limit=1': {
        messages: [
          {
            consensus_timestamp: '100.1',
            message: Buffer.from(JSON.stringify({ v: 1, outboxId: 1 })).toString('base64'),
            sequence_number: 1,
            topic_id: '0.0.3001',
          },
        ],
        links: { next: '/api/v1/topics/0.0.3001/messages?sequencenumber=gt:1' },
      },
      'https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.3001/messages?sequencenumber=gt:1': {
        messages: [
          {
            consensus_timestamp: '100.2',
            message: Buffer.from(JSON.stringify({ v: 1, outboxId: 2 })).toString('base64'),
            sequence_number: 2,
            topic_id: '0.0.3001',
          },
        ],
        links: { next: null },
      },
      'https://testnet.mirrornode.hedera.com/api/v1/balances?account.id=0.0.1001': {
        balances: [{ account: '0.0.1001', balance: 50_000_000, tokens: [] }],
      },
      'https://testnet.mirrornode.hedera.com/api/v1/balances?account.id=0.0.1002': {
        balances: [{ account: '0.0.1002', balance: 500_000_000, tokens: [] }],
      },
    };

    const client = new MirrorNodeClient('https://testnet.mirrornode.hedera.com', (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const body = responses[url];
      if (!body) {
        return Promise.resolve(new Response('Not found', { status: 404 }));
      }
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    });

    const emptyBaseClient = new MirrorNodeClient('');
    expect(emptyBaseClient.baseUrl).toBe('https://testnet.mirrornode.hedera.com');

    const msgs = await client.fetchTopicMessages('0.0.3001', { limit: 1 });
    expect(msgs).toHaveLength(2);
    expect(msgs[1]?.json).toEqual({ v: 1, outboxId: 2 });

    const triggered: string[] = [];
    const alerts = await checkAgentBalances(
      client,
      [
        { role: 'shop', accountId: '0.0.1001' },
        { role: 'buyer', accountId: '0.0.1002' },
      ],
      100_000_000n,
      (a) => triggered.push(a.role),
    );
    expect(alerts[0]?.isLow).toBe(true);
    expect(alerts[1]?.isLow).toBe(false);
    expect(triggered).toEqual(['shop']);
  });
});

describe('treasury & HCS topic setup scripts (§4.7)', () => {
  it('creates 2-of-3 treasury account on testnet, skips if set, and never prints keys', async () => {
    const k1 = PrivateKey.generateECDSA().toStringDer();
    const k2 = PrivateKey.generateECDSA().toStringDer();
    const k3 = PrivateKey.generateECDSA().toStringDer();
    const envPath = createTempEnv(
      [
        'HEDERA_NETWORK=testnet',
        `TREASURY_KEY_1=${k1}`,
        `TREASURY_KEY_2=${k2}`,
        `TREASURY_KEY_3=${k3}`,
        'TREASURY_ACCOUNT_ID=',
        '',
      ].join('\n'),
    );

    const logs: string[] = [];
    const res1 = await provisionTreasuryAccountInEnvFile(envPath, {
      createThresholdAccount: (pubKeys, threshold) => {
        expect(pubKeys).toHaveLength(3);
        expect(threshold).toBe(2);
        return Promise.resolve('0.0.88888');
      },
      log: (l) => logs.push(l),
    });
    expect(res1).toEqual({ accountId: '0.0.88888', skipped: false });
    expect(readFileSync(envPath, 'utf8')).toContain('TREASURY_ACCOUNT_ID=0.0.88888');
    const joined = logs.join('\n');
    expect(joined).not.toContain(k1);
    expect(joined).not.toContain(k2);
    expect(joined).not.toContain(k3);

    const res2 = await provisionTreasuryAccountInEnvFile(envPath, {
      createThresholdAccount: () => Promise.reject(new Error('should not be called')),
      log: (l) => logs.push(l),
    });
    expect(res2).toEqual({ accountId: '0.0.88888', skipped: true });
  });

  it('creates 6 HCS topics with shared submit key and never prints submit key', async () => {
    const submitKey = PrivateKey.generateECDSA().toStringDer();
    const envPath = createTempEnv(
      [
        'HEDERA_NETWORK=testnet',
        'HCS_TOPIC_SALES=0.0.7001',
        'HCS_TOPIC_ORDERS=',
        'HCS_TOPIC_FEES=',
        'HCS_TOPIC_COSTS=',
        'HCS_TOPIC_FORECAST_CALLS=',
        'HCS_TOPIC_AGENT_DECISIONS=',
        'HCS_SUBMIT_KEY=',
        '',
      ].join('\n'),
    );

    const logs: string[] = [];
    let topicSeq = 7001;
    const res = await provisionHcsTopicsInEnvFile(envPath, {
      generateSubmitKeyDer: () => submitKey,
      createTopic: () => {
        topicSeq += 1;
        return Promise.resolve(`0.0.${String(topicSeq)}`);
      },
      log: (l) => logs.push(l),
    });

    expect(res.generatedSubmitKey).toBe(true);
    expect(res.skipped).toEqual(['sales']);
    expect(res.created).toEqual(['orders', 'fees', 'costs', 'forecast-calls', 'agent-decisions']);
    const written = readFileSync(envPath, 'utf8');
    expect(written).toContain(`HCS_SUBMIT_KEY=${submitKey}`);
    expect(written).toContain('HCS_TOPIC_AGENT_DECISIONS=0.0.7006');
    expect(logs.join('\n')).not.toContain(submitKey);
  });

  it('excludes OUR_ACCOUNTS self-test payments (e.g. 0.0.11747967) even without isInternal flag while counting external payers', () => {
    const ourAccounts = new Set(['0.0.11747967', '0.0.11747969']);
    const summary = summarizeRevenueAndCosts(
      [
        {
          type: 'forecast_call',
          txId: '0.0.7162784-1796533847-680819947',
          payerAccount: '0.0.11747967',
          asset: 'HBAR',
          amount: '94000000',
        },
        {
          type: 'forecast_call',
          txId: '0.0.7162784-1796534319-704760694',
          payerAccount: '0.0.11727234',
          asset: 'USDC',
          amount: '50000',
          isInternal: false,
        },
        {
          type: 'forecast_call',
          txId: '0.0.7162784-1796534328-293482587',
          payerAccount: '0.0.11727234',
          asset: 'USDC',
          amount: '50000',
          isInternal: false,
        },
        {
          type: 'forecast_call',
          txId: '0.0.7162784-1796538786-176476998',
          payerAccount: '0.0.11644776',
          asset: 'HBAR',
          amount: '104000000',
          isInternal: false,
        },
      ],
      ourAccounts,
    );

    expect(summary.excludedInternalRecords).toBe(1);
    expect(summary.countedRecords).toBe(3);
    expect(summary.revenueByAsset).toEqual({
      HBAR: 104_000_000n,
      USDC: 100_000n,
    });
  });

  it('computes USD-equivalent ledger estimates with USDC=$1 and Mirror Node HBAR exchange rate', () => {
    const rate = {
      current_rate: {
        cent_equivalent: 150_000,
        hbar_equivalent: 30_000,
        expiration_time: 1800000000,
      },
      next_rate: { cent_equivalent: 150_000, hbar_equivalent: 30_000, expiration_time: 1800003600 },
      timestamp: '1796540000.000000000',
    };
    // 150,000 / 30,000 = 5.00 cents/HBAR = $0.05/HBAR
    expect(tinybarsToMicroUsd(100_000_000n, rate)).toBe(50_000n);
    expect(tinybarsToMicroUsd(-200_000_000n, rate)).toBe(-100_000n);
    expect(formatMicroUsd(-500_000n)).toBe('-$0.50');
    expect(formatMicroUsd(152_000n)).toBe('$0.15');

    const est = computeLedgerUsdEstimate({
      revenueByAsset: { HBAR: 100_000_000n, USDC: 100_000n }, // $0.05 + $0.10 = $0.15
      costsByAsset: { HBAR: 1_200_000_000n }, // 12 HBAR * $0.05 = $0.60
      rate,
    });
    expect(est.isEstimate).toBe(true);
    expect(est.hbarPriceUsd).toBe('0.0500');
    expect(est.outsideRevenueUsd).toBe('$0.15');
    expect(est.costsUsd).toBe('$0.60');
    expect(est.netUsd).toBe('-$0.45');
  });

  it('enforces per-role HBAR cap (300 HBAR buyer, 2 HBAR market) and converts INR paise to tinybars', () => {
    const buyerKey = PrivateKey.generateECDSA().toStringDer();
    const marketKey = PrivateKey.generateECDSA().toStringDer();
    const signer = createHederaSignerFromEnv({
      BUYER_AGENT_ACCOUNT_ID: '0.0.1001',
      BUYER_AGENT_PRIVATE_KEY: buyerKey,
      MARKET_AGENT_ACCOUNT_ID: '0.0.1002',
      MARKET_AGENT_PRIVATE_KEY: marketKey,
      TREASURY_ACCOUNT_ID: '0.0.1003',
      PER_TX_MAX_TINYBARS: '30000000000',
      MARKET_PER_TX_MAX_TINYBARS: '200000000',
    });
    signer.allowDestination('0.0.9999');

    // Buyer can authorize 250 HBAR transfer
    expect(() =>
      signer.authorize({
        requestingService: 'test',
        reason: 'fund escrow',
        role: 'buyer',
        txType: 'crypto_transfer',
        destination: '0.0.9999',
        asset: 'HBAR',
        amountBaseUnits: 25_000_000_000n,
      }),
    ).not.toThrow();

    // Market remains capped at 2 HBAR (200,000,000 tinybars) for outgoing transfers
    expect(() =>
      signer.authorize({
        requestingService: 'test',
        reason: 'market sweep over cap',
        role: 'market',
        txType: 'treasury_sweep',
        destination: '0.0.1003',
        asset: 'HBAR',
        amountBaseUnits: 300_000_000n,
      }),
    ).toThrow(/PER_TX_MAX_TINYBARS/);

    // Escrow create metadata uses the global PER_TX_MAX_TINYBARS ceiling
    expect(() =>
      signer.authorize({
        requestingService: 'test',
        reason: 'create escrow',
        role: 'market',
        txType: 'escrow_create',
        destination: '0.0.1002',
        asset: 'HBAR',
        amountBaseUnits: 25_000_000_000n,
        isEscrowOperation: true,
      }),
    ).not.toThrow();

    // paiseToTinybars at INR_PER_USD=85 and $0.05/HBAR -> Rs 1,000 (100,000 paise) ≈ 235.294 HBAR
    const rate = {
      current_rate: {
        cent_equivalent: 150_000,
        hbar_equivalent: 30_000,
        expiration_time: 1800000000,
      },
      next_rate: { cent_equivalent: 150_000, hbar_equivalent: 30_000, expiration_time: 1800003600 },
      timestamp: '1796540000.000000000',
    };
    const tinybars = paiseToTinybars(100_000, '85', rate);
    // 1000 INR / 85 = 11.76470588 USD = 1176.470588 cents / 5 cents/HBAR = 235.29411765 HBAR
    expect(tinybars).toBe(23_529_411_765n);
  });
});
