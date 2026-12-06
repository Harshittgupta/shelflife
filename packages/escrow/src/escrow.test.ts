import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ESCROW_STATES,
  ESCROW_TRANSITION_MAP,
  EscrowPolicyViolationError,
  EscrowService,
  InvalidEscrowTransitionError,
  assertValidEscrowTransition,
  canTransitionEscrowState,
} from './index.js';

function resolveTestDatabaseUrl(): string | undefined {
  const fromEnv = process.env['TEST_DATABASE_URL']?.trim();
  if (fromEnv) return fromEnv;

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
  throw new Error('TEST_DATABASE_URL must be configured in CI for escrow integration tests');
}

describe('escrow state machine (§4.6, §4.14) — exhaustive transition matrix', () => {
  it('accepts every valid transition and rejects every invalid transition across all 81 pairs', () => {
    for (const from of ESCROW_STATES) {
      const allowed = new Set(ESCROW_TRANSITION_MAP[from]);
      for (const to of ESCROW_STATES) {
        if (allowed.has(to)) {
          expect(canTransitionEscrowState(from, to)).toBe(true);
          expect(() => {
            assertValidEscrowTransition(from, to);
          }).not.toThrow();
        } else {
          expect(canTransitionEscrowState(from, to)).toBe(false);
          expect(() => {
            assertValidEscrowTransition(from, to);
          }).toThrow(InvalidEscrowTransitionError);
        }
      }
    }
  });

  it('rejects Disputed -> Released and blocks Expired/Refunded before order deadline', () => {
    expect(() => {
      assertValidEscrowTransition('Disputed', 'Released');
    }).toThrow(/disputed orders cannot be released/i);

    const deadlineMs = 2_000_000_000_000;
    expect(() => {
      assertValidEscrowTransition('Funded', 'Expired', {
        nowMs: deadlineMs - 1,
        deadlineMs,
      });
    }).toThrow(EscrowPolicyViolationError);

    expect(() => {
      assertValidEscrowTransition('Expired', 'Refunded', {
        nowMs: deadlineMs - 1,
        deadlineMs,
      });
    }).toThrow(EscrowPolicyViolationError);

    expect(() => {
      assertValidEscrowTransition('Expired', 'Refunded', {
        nowMs: deadlineMs,
        deadlineMs,
      });
    }).not.toThrow();
  });
});

describe.skipIf(!TEST_DATABASE_URL)(
  'EscrowService Postgres + transactional outbox (§4.6, §4.14)',
  () => {
    let pool: Pool | undefined;
    let service: EscrowService;
    let listingId = '';
    let buyerId = '';
    let orderCounter = 0;

    beforeAll(async () => {
      if (!TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL required');

      const adminPool = new Pool({ connectionString: TEST_DATABASE_URL });
      try {
        await adminPool.query('DROP SCHEMA IF EXISTS test_escrow CASCADE');
        await adminPool.query('CREATE SCHEMA test_escrow');
      } finally {
        await adminPool.end();
      }

      pool = new Pool({
        connectionString: TEST_DATABASE_URL,
        options: '-c search_path=test_escrow,public',
      });

      const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
      const migrationsDir = resolve(repoRoot, 'apps/api/src/db/migrations');
      const migrationFiles = readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.up.sql'))
        .sort();
      const lockClient = await pool.connect();
      try {
        await lockClient.query('SELECT pg_advisory_lock(73819204)');
        for (const file of migrationFiles) {
          const upSql = readFileSync(resolve(migrationsDir, file), 'utf8');
          await lockClient.query(upSql);
        }
      } finally {
        await lockClient.query('SELECT pg_advisory_unlock(73819204)').catch(() => undefined);
        lockClient.release();
      }

      const shopRes = await pool.query<{ id: string }>(
        `INSERT INTO shops (ens_label, upi_vpa, fssai_licence, status, approved_by, approved_at)
       VALUES ('escrow-test-shop', 'escrow@upi', 'FSSAI-ESC', 'active', 'lead', now())
       RETURNING id`,
      );
      const shopId = shopRes.rows[0]?.id ?? '';

      const prodRes = await pool.query<{ id: string }>(
        `INSERT INTO products (name, category) VALUES ('Test Biscuits', 'bakery') RETURNING id`,
      );
      const productId = prodRes.rows[0]?.id ?? '';

      const batchRes = await pool.query<{ id: string }>(
        `INSERT INTO batches (shop_id, product_id, expiry_date, date_type, qty, photo_ref, captured_by)
       VALUES ($1, $2, '2026-12-20', 'best_before', 50, 'pg:test', 'owner')
       RETURNING id`,
        [shopId, productId],
      );
      const batchId = batchRes.rows[0]?.id ?? '';

      const listingRes = await pool.query<{ id: string }>(
        `INSERT INTO listings (batch_id, list_price_paise, params, current_price_paise, status)
       VALUES ($1, 5000, '{"startDiscountBps":1000,"steepness":100,"floorPaise":2500}'::jsonb, 4250, 'active')
       RETURNING id`,
        [batchId],
      );
      listingId = listingRes.rows[0]?.id ?? '';

      const buyerRes = await pool.query<{ id: string }>(
        `INSERT INTO buyers (type, hedera_account, daily_limit_paise, verified)
       VALUES ('outside_agent', '0.0.99001', 500000, true)
       RETURNING id`,
      );
      buyerId = buyerRes.rows[0]?.id ?? '';

      service = new EscrowService(pool);
    });

    afterAll(async () => {
      if (pool) {
        await pool.query('DROP SCHEMA IF EXISTS test_escrow CASCADE').catch(() => undefined);
        await pool.end();
      }
    });

    async function createOrder(deadlineIso = '2026-12-10T12:00:00.000Z'): Promise<{
      orderId: string;
      hederaAccount: string;
    }> {
      if (!pool) throw new Error('pool not initialized');
      orderCounter += 1;
      const res = await pool.query<{ id: string }>(
        `INSERT INTO orders (listing_id, buyer_id, qty, price_paise, inr_per_usd, asset, amount_base_units, rail, status, deadline)
       VALUES ($1, $2, 1, 4250, 85.000000, 'USDC', 500000, 'hedera_escrow', 'Created', $3::timestamptz)
       RETURNING id`,
        [listingId, buyerId, deadlineIso],
      );
      return {
        orderId: res.rows[0]?.id ?? '',
        hederaAccount: `0.0.7000${String(orderCounter)}`,
      };
    }

    it('executes Created -> Funded -> Claimed -> Confirmed -> Released with atomic outbox events and makes double release impossible', async () => {
      if (!pool) throw new Error('pool not initialized');
      const { orderId, hederaAccount } = await createOrder();

      const created = await service.createEscrow({
        orderId,
        hederaAccount,
        asset: 'USDC',
        amountBaseUnits: 500_000n,
        idempotencyKey: `k-create-${orderId}`,
      });
      expect(created.escrow.state).toBe('Created');
      expect(created.replayed).toBe(false);

      // Invalid early transitions rejected
      await expect(
        service.issueHandoffClaimed({
          escrowId: created.escrow.id,
          idempotencyKey: `k-early-claim-${orderId}`,
          codeHash: '0xcode',
        }),
      ).rejects.toThrow(InvalidEscrowTransitionError);

      await expect(
        service.releaseEscrow({
          escrowId: created.escrow.id,
          idempotencyKey: `k-early-release-${orderId}`,
        }),
      ).rejects.toThrow(InvalidEscrowTransitionError);

      const funded = await service.markFunded({
        escrowId: created.escrow.id,
        idempotencyKey: `k-fund-${orderId}`,
        fundingTxHash: '0xfundtx',
      });
      expect(funded.escrow.state).toBe('Funded');

      const claimed = await service.issueHandoffClaimed({
        escrowId: created.escrow.id,
        idempotencyKey: `k-claim-${orderId}`,
        codeHash: '0xcodehash',
      });
      expect(claimed.escrow.state).toBe('Claimed');

      const confirmed = await service.confirmHandoff({
        escrowId: created.escrow.id,
        idempotencyKey: `k-confirm-${orderId}`,
      });
      expect(confirmed.escrow.state).toBe('Confirmed');

      const released = await service.releaseEscrow({
        escrowId: created.escrow.id,
        idempotencyKey: `k-release-${orderId}`,
        feeBaseUnits: 10_000n,
        releaseTxHash: '0xreltx',
      });
      expect(released.escrow.state).toBe('Released');
      expect(released.replayed).toBe(false);

      // Replay with SAME idempotencyKey returns cached Released state without duplicate outbox
      const replay = await service.releaseEscrow({
        escrowId: created.escrow.id,
        idempotencyKey: `k-release-${orderId}`,
      });
      expect(replay.replayed).toBe(true);
      expect(replay.escrow.state).toBe('Released');

      // Second release attempt with a DIFFERENT idempotencyKey is rejected
      await expect(
        service.releaseEscrow({
          escrowId: created.escrow.id,
          idempotencyKey: `k-release-second-${orderId}`,
        }),
      ).rejects.toThrow(InvalidEscrowTransitionError);

      // Exactly 6 outbox events written (5 lifecycle transitions + atomic fee record), synced with orders.status
      const outboxRes = await pool.query<{ event: string }>(
        `SELECT event FROM ledger_outbox WHERE payload->>'escrowId' = $1 ORDER BY id ASC`,
        [created.escrow.id],
      );
      expect(outboxRes.rows.map((r) => r.event)).toEqual([
        'escrow_created',
        'escrow_funded',
        'escrow_claimed',
        'escrow_confirmed',
        'escrow_fee_collected',
        'escrow_released',
      ]);

      const orderRes = await pool.query<{ status: string }>(
        'SELECT status FROM orders WHERE id = $1',
        [orderId],
      );
      expect(orderRes.rows[0]?.status).toBe('Released');
    });

    it('prevents a disputed order from moving to Released and supports Disputed -> Resolved', async () => {
      if (!pool) throw new Error('pool not initialized');
      const { orderId, hederaAccount } = await createOrder();

      const created = await service.createEscrow({
        orderId,
        hederaAccount,
        asset: 'USDC',
        amountBaseUnits: 500_000n,
        idempotencyKey: `k-create-${orderId}`,
      });
      await service.markFunded({
        escrowId: created.escrow.id,
        idempotencyKey: `k-fund-${orderId}`,
      });
      await service.issueHandoffClaimed({
        escrowId: created.escrow.id,
        idempotencyKey: `k-claim-${orderId}`,
        codeHash: '0xcode2',
      });

      const disputed = await service.openDispute({
        escrowId: created.escrow.id,
        idempotencyKey: `k-dispute-${orderId}`,
        reason: 'Damaged packet',
        evidenceRef: 'pg:photo:1',
      });
      expect(disputed.escrow.state).toBe('Disputed');

      // Disputed order cannot move to Released or Confirmed
      await expect(
        service.releaseEscrow({
          escrowId: created.escrow.id,
          idempotencyKey: `k-rel-disputed-${orderId}`,
        }),
      ).rejects.toThrow(/disputed orders cannot be released/i);

      await expect(
        service.confirmHandoff({
          escrowId: created.escrow.id,
          idempotencyKey: `k-conf-disputed-${orderId}`,
        }),
      ).rejects.toThrow(InvalidEscrowTransitionError);

      const resolved = await service.resolveDispute({
        escrowId: created.escrow.id,
        idempotencyKey: `k-resolve-${orderId}`,
        outcome: 'refunded_to_buyer',
        resolvedBy: 'arbiter-lead',
      });
      expect(resolved.escrow.state).toBe('Resolved');
      expect(resolved.escrow.resolutionOutcome).toBe('refunded_to_buyer');
    });

    it('allows refund only after the order deadline via Expired -> Refunded', async () => {
      const deadlineIso = '2026-12-10T12:00:00.000Z';
      const deadlineMs = Date.parse(deadlineIso);
      const { orderId, hederaAccount } = await createOrder(deadlineIso);

      const created = await service.createEscrow({
        orderId,
        hederaAccount,
        asset: 'HBAR',
        amountBaseUnits: 5_000_000n,
        idempotencyKey: `k-create-${orderId}`,
      });
      await service.markFunded({
        escrowId: created.escrow.id,
        idempotencyKey: `k-fund-${orderId}`,
      });

      // Cannot expire or refund before deadline
      await expect(
        service.expireEscrow({
          escrowId: created.escrow.id,
          idempotencyKey: `k-exp-early-${orderId}`,
          nowMs: deadlineMs - 1000,
        }),
      ).rejects.toThrow(EscrowPolicyViolationError);

      await expect(
        service.refundEscrow({
          escrowId: created.escrow.id,
          idempotencyKey: `k-ref-early-${orderId}`,
          nowMs: deadlineMs - 1000,
        }),
      ).rejects.toThrow(InvalidEscrowTransitionError);

      // At/after deadline: Funded -> Expired -> Refunded succeeds
      const expired = await service.expireEscrow({
        escrowId: created.escrow.id,
        idempotencyKey: `k-exp-${orderId}`,
        nowMs: deadlineMs,
      });
      expect(expired.escrow.state).toBe('Expired');

      const refunded = await service.refundEscrow({
        escrowId: created.escrow.id,
        idempotencyKey: `k-ref-${orderId}`,
        nowMs: deadlineMs + 1000,
        refundTxHash: '0xrefund',
      });
      expect(refunded.escrow.state).toBe('Refunded');
    });
  },
);
