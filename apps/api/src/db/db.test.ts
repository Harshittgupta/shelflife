import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assertEscrowTransition,
  assertOrderTransition,
  canTransitionEscrow,
  canTransitionOrder,
  createDbPools,
  listMigrationVersions,
  migrateDown,
  migrateUp,
  readIdempotencyKey,
  withIdempotency,
  withOutboxTransaction,
  type DbPools,
  type EscrowState,
  type OrderStatus,
} from '../index.js';

function resolveTestDatabaseUrl(): string | undefined {
  const fromEnv = process.env['TEST_DATABASE_URL']?.trim();
  if (fromEnv) return fromEnv;

  // Locally, read TEST_DATABASE_URL only (never DATABASE_URL) from repo root .env if present.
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
  throw new Error('TEST_DATABASE_URL must be configured in CI for Postgres integration tests');
}

describe('database transitions & idempotency helpers (unit)', () => {
  it('discovers 0001_initial migration', async () => {
    const versions = await listMigrationVersions();
    expect(versions).toContain('0001_initial');
  });

  it('validates §4.6 order state machine transitions', () => {
    const valid: ReadonlyArray<[OrderStatus, OrderStatus]> = [
      ['Created', 'Funded'],
      ['Created', 'Claimed'],
      ['Funded', 'Claimed'],
      ['Claimed', 'Confirmed'],
      ['Confirmed', 'Released'],
      ['Expired', 'Refunded'],
      ['Disputed', 'Resolved'],
    ];
    for (const [from, to] of valid) {
      expect(canTransitionOrder(from, to)).toBe(true);
      expect(() => {
        assertOrderTransition(from, to);
      }).not.toThrow();
    }

    const invalid: ReadonlyArray<[OrderStatus, OrderStatus]> = [
      ['Created', 'Released'],
      ['Funded', 'Released'],
      ['Released', 'Refunded'],
      ['Disputed', 'Released'],
      ['Refunded', 'Created'],
    ];
    for (const [from, to] of invalid) {
      expect(canTransitionOrder(from, to)).toBe(false);
      expect(() => {
        assertOrderTransition(from, to);
      }).toThrow();
    }
  });

  it('validates §4.6 escrow state machine transitions', () => {
    const valid: ReadonlyArray<[EscrowState, EscrowState]> = [
      ['Created', 'Funded'],
      ['Funded', 'Claimed'],
      ['Claimed', 'Confirmed'],
      ['Confirmed', 'Released'],
      ['Created', 'Expired'],
      ['Expired', 'Refunded'],
      ['Claimed', 'Disputed'],
      ['Disputed', 'Resolved'],
    ];
    for (const [from, to] of valid) {
      expect(canTransitionEscrow(from, to)).toBe(true);
      expect(() => {
        assertEscrowTransition(from, to);
      }).not.toThrow();
    }

    const invalid: ReadonlyArray<[EscrowState, EscrowState]> = [
      ['Created', 'Claimed'],
      ['Created', 'Released'],
      ['Funded', 'Released'],
      ['Disputed', 'Released'],
      ['Released', 'Refunded'],
    ];
    for (const [from, to] of invalid) {
      expect(canTransitionEscrow(from, to)).toBe(false);
      expect(() => {
        assertEscrowTransition(from, to);
      }).toThrow();
    }
  });

  it('reads Idempotency-Key case-insensitively and rejects missing key with 400', async () => {
    expect(readIdempotencyKey({ 'Idempotency-Key': ' abc-123 ' })).toBe('abc-123');
    expect(readIdempotencyKey({ 'idempotency-key': 'xyz' })).toBe('xyz');
    expect(readIdempotencyKey({})).toBeUndefined();

    const unusedPool = new Pool();
    const res = await withIdempotency(
      unusedPool,
      { headers: {}, endpoint: 'POST /orders/claim' },
      () => Promise.resolve({ statusCode: 201, body: { ok: true } }),
    );
    await unusedPool.end();
    expect(res.statusCode).toBe(400);
    expect(res.replayed).toBe(false);
  });
});

describe.skipIf(!TEST_DATABASE_URL)('postgres schema, outbox & idempotency (integration)', () => {
  let pools: DbPools;

  beforeAll(async () => {
    if (!TEST_DATABASE_URL) {
      throw new Error('TEST_DATABASE_URL required');
    }
    pools = createDbPools({
      writeUrl: TEST_DATABASE_URL,
      readUrl: TEST_DATABASE_URL,
    });
    // Ensure a clean migration cycle
    await migrateDown(pools.writePool, 100);
    await migrateUp(pools.writePool);
  });

  afterAll(async () => {
    await pools.close();
  });

  it('migrates up and down cleanly across all 16 §5 tables', async () => {
    const expectedTables = [
      'shops',
      'products',
      'batches',
      'listings',
      'buyers',
      'orders',
      'payments',
      'escrow_accounts',
      'handoffs',
      'disputes',
      'shop_trades',
      'agent_decisions',
      'ledger_outbox',
      'ledger_payloads',
      'reconciliation_runs',
      'idempotency_keys',
    ];

    const upTables = await pools.readPool.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
    );
    const namesAfterUp = new Set(upTables.rows.map((r) => r.tablename));
    for (const table of expectedTables) {
      expect(namesAfterUp.has(table)).toBe(true);
    }

    // Re-running migrateUp is a no-op
    expect(await migrateUp(pools.writePool)).toEqual([]);

    // Down reverts 0011..0001 and removes all tables
    const reverted = await migrateDown(pools.writePool, 11);
    expect(reverted).toEqual([
      '0011_test_entry_status',
      '0010_buyers_claims_handoff',
      '0009_x402_idempotent_replay',
      '0008_shop_onboarding',
      '0007_market_snapshot_ts',
      '0006_market_agent_state',
      '0005_x402_endpoints',
      '0004_escrow_pending_tx_bytes',
      '0003_escrow_pending_tx',
      '0002_escrow_resolution_outcome',
      '0001_initial',
    ]);

    const downTables = await pools.readPool.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
    );
    const namesAfterDown = new Set(downTables.rows.map((r) => r.tablename));
    for (const table of expectedTables) {
      expect(namesAfterDown.has(table)).toBe(false);
    }

    // Re-apply up for remaining tests
    expect(await migrateUp(pools.writePool)).toEqual([
      '0001_initial',
      '0002_escrow_resolution_outcome',
      '0003_escrow_pending_tx',
      '0004_escrow_pending_tx_bytes',
      '0005_x402_endpoints',
      '0006_market_agent_state',
      '0007_market_snapshot_ts',
      '0008_shop_onboarding',
      '0009_x402_idempotent_replay',
      '0010_buyers_claims_handoff',
      '0011_test_entry_status',
    ]);
  });

  it('aborts outbox event atomically when business transaction fails (no orphan events)', async () => {
    const beforeOutbox = await pools.readPool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM ledger_outbox',
    );
    const initialCount = Number(beforeOutbox.rows[0]?.count ?? '0');

    await expect(
      withOutboxTransaction(pools.writePool, async ({ client, enqueueOutbox }) => {
        await client.query(`INSERT INTO products (gtin, name, category) VALUES ($1, $2, $3)`, [
          '8901234567890',
          'Whole Wheat Bread',
          'bakery',
        ]);
        enqueueOutbox({
          event: 'product_created',
          payload: { gtin: '8901234567890' },
          hcsTopic: 'orders',
        });
        throw new Error('simulated failure before commit');
      }),
    ).rejects.toThrow('simulated failure before commit');

    const afterProducts = await pools.readPool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM products WHERE gtin = '8901234567890'",
    );
    const afterOutbox = await pools.readPool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM ledger_outbox',
    );
    expect(Number(afterProducts.rows[0]?.count ?? '0')).toBe(0);
    expect(Number(afterOutbox.rows[0]?.count ?? '0')).toBe(initialCount);

    // Now succeed atomically
    await withOutboxTransaction(pools.writePool, async ({ client, enqueueOutbox }) => {
      await client.query(`INSERT INTO products (gtin, name, category) VALUES ($1, $2, $3)`, [
        '8901234567891',
        'Oat Biscuits',
        'bakery',
      ]);
      enqueueOutbox({
        event: 'product_created',
        payload: { gtin: '8901234567891' },
        hcsTopic: 'orders',
      });
    });

    const committedOutbox = await pools.readPool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM ledger_outbox',
    );
    expect(Number(committedOutbox.rows[0]?.count ?? '0')).toBe(initialCount + 1);
  });

  it('enforces shop approval, batch constraints, stock capacity, and §4.6 state machines in SQL', async () => {
    // Active shop without approved_by must fail
    await expect(
      pools.writePool.query(
        `INSERT INTO shops (upi_vpa, fssai_licence, status) VALUES ('shop@upi', 'FSSAI123', 'active')`,
      ),
    ).rejects.toThrow();

    const shopRes = await pools.writePool.query<{ id: string }>(
      `INSERT INTO shops (upi_vpa, fssai_licence, status, approved_by, approved_at)
       VALUES ('kirana@upi', 'FSSAI999', 'active', 'team-lead', now())
       RETURNING id`,
    );
    const shopId = shopRes.rows[0]?.id;
    expect(shopId).toBeDefined();

    const prodRes = await pools.writePool.query<{ id: string }>(
      `INSERT INTO products (name, category) VALUES ('Curd Cup', 'dairy') RETURNING id`,
    );
    const productId = prodRes.rows[0]?.id;

    // Invalid date_type rejected
    await expect(
      pools.writePool.query(
        `INSERT INTO batches (shop_id, product_id, expiry_date, date_type, qty, photo_ref, captured_by)
         VALUES ($1, $2, '2026-12-10', 'sell_by', 5, 'photo://1', 'owner')`,
        [shopId, productId],
      ),
    ).rejects.toThrow();

    // Negative qty rejected
    await expect(
      pools.writePool.query(
        `INSERT INTO batches (shop_id, product_id, expiry_date, date_type, qty, photo_ref, captured_by)
         VALUES ($1, $2, '2026-12-10', 'use_by', -1, 'photo://1', 'owner')`,
        [shopId, productId],
      ),
    ).rejects.toThrow();

    const batchRes = await pools.writePool.query<{ id: string }>(
      `INSERT INTO batches (shop_id, product_id, expiry_date, date_type, qty, photo_ref, captured_by)
       VALUES ($1, $2, '2026-12-10', 'use_by', 5, 'photo://batch-1', 'owner')
       RETURNING id`,
      [shopId, productId],
    );
    const batchId = batchRes.rows[0]?.id;

    const listingRes = await pools.writePool.query<{ id: string }>(
      `INSERT INTO listings (batch_id, list_price_paise, params, current_price_paise, status)
       VALUES ($1, 5000, '{"startDiscountBps":1000,"steepness":100,"floorPaise":3000}'::jsonb, 4500, 'active')
       RETURNING id`,
      [batchId],
    );
    const listingId = listingRes.rows[0]?.id;

    const buyerRes = await pools.writePool.query<{ id: string }>(
      `INSERT INTO buyers (type, hedera_account, daily_limit_paise, verified)
       VALUES ('outside_agent', '0.0.1001', 50000, true)
       RETURNING id`,
    );
    const buyerId = buyerRes.rows[0]?.id;

    // Order 3 units of 5
    const order1Res = await pools.writePool.query<{ id: string }>(
      `INSERT INTO orders (listing_id, buyer_id, qty, price_paise, inr_per_usd, asset, amount_base_units, rail, status, deadline)
       VALUES ($1, $2, 3, 4500, 85.000000, 'USDC', 1588235, 'hedera_escrow', 'Created', now() + interval '2 hours')
       RETURNING id`,
      [listingId, buyerId],
    );
    const order1Id = order1Res.rows[0]?.id;

    // Ordering 3 more (3 + 3 = 6 > 5) must fail at DB trigger
    await expect(
      pools.writePool.query(
        `INSERT INTO orders (listing_id, buyer_id, qty, price_paise, inr_per_usd, asset, amount_base_units, rail, status, deadline)
         VALUES ($1, $2, 3, 4500, 85.000000, 'USDC', 1588235, 'hedera_escrow', 'Created', now() + interval '2 hours')`,
        [listingId, buyerId],
      ),
    ).rejects.toThrow(/ORDER_EXCEEDS_AVAILABLE_STOCK/);

    // Ordering remaining 2 succeeds
    await pools.writePool.query(
      `INSERT INTO orders (listing_id, buyer_id, qty, price_paise, inr_per_usd, asset, amount_base_units, rail, status, deadline)
       VALUES ($1, $2, 2, 4500, 85.000000, 'USDC', 1058824, 'hedera_escrow', 'Created', now() + interval '2 hours')`,
      [listingId, buyerId],
    );

    // Order state transition rules in Postgres
    await expect(
      pools.writePool.query(`UPDATE orders SET status = 'Released' WHERE id = $1`, [order1Id]),
    ).rejects.toThrow(/INVALID_ORDER_TRANSITION/);

    await pools.writePool.query(`UPDATE orders SET status = 'Funded' WHERE id = $1`, [order1Id]);
    await pools.writePool.query(`UPDATE orders SET status = 'Claimed' WHERE id = $1`, [order1Id]);
    await pools.writePool.query(`UPDATE orders SET status = 'Confirmed' WHERE id = $1`, [order1Id]);
    await pools.writePool.query(`UPDATE orders SET status = 'Released' WHERE id = $1`, [order1Id]);

    // Escrow state machine rules in Postgres
    const escrowRes = await pools.writePool.query<{ id: string }>(
      `INSERT INTO escrow_accounts (order_id, hedera_account, asset, amount, state)
       VALUES ($1, '0.0.77777', 'USDC', 1588235, 'Created')
       RETURNING id`,
      [order1Id],
    );
    const escrowId = escrowRes.rows[0]?.id;

    await expect(
      pools.writePool.query(`UPDATE escrow_accounts SET state = 'Claimed' WHERE id = $1`, [
        escrowId,
      ]),
    ).rejects.toThrow(/INVALID_ESCROW_TRANSITION/);

    await pools.writePool.query(`UPDATE escrow_accounts SET state = 'Funded' WHERE id = $1`, [
      escrowId,
    ]);
    await pools.writePool.query(`UPDATE escrow_accounts SET state = 'Claimed' WHERE id = $1`, [
      escrowId,
    ]);
    await pools.writePool.query(`UPDATE escrow_accounts SET state = 'Confirmed' WHERE id = $1`, [
      escrowId,
    ]);
    await pools.writePool.query(`UPDATE escrow_accounts SET state = 'Released' WHERE id = $1`, [
      escrowId,
    ]);
    await expect(
      pools.writePool.query(`UPDATE escrow_accounts SET state = 'Refunded' WHERE id = $1`, [
        escrowId,
      ]),
    ).rejects.toThrow(/INVALID_ESCROW_TRANSITION/);
  });

  it('enforces idempotency on money-affecting endpoints across retries', async () => {
    let execCount = 0;
    const headers = { 'Idempotency-Key': 'claim-key-1' };

    const first = await withIdempotency(
      pools.writePool,
      { headers, endpoint: 'POST /orders/claim' },
      async (client) => {
        execCount += 1;
        await client.query('SELECT 1');
        return { statusCode: 201, body: { orderId: 'ord-1', attempt: execCount } };
      },
    );

    const replay = await withIdempotency(
      pools.writePool,
      { headers, endpoint: 'POST /orders/claim' },
      () => {
        execCount += 1;
        return Promise.resolve({ statusCode: 201, body: { orderId: 'ord-1', attempt: execCount } });
      },
    );

    expect(execCount).toBe(1);
    expect(first.replayed).toBe(false);
    expect(first.body).toEqual({ orderId: 'ord-1', attempt: 1 });
    expect(replay.replayed).toBe(true);
    expect(replay.statusCode).toBe(201);
    expect(replay.body).toEqual({ orderId: 'ord-1', attempt: 1 });
  });
});
