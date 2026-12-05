import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import {
  EscrowPolicyViolationError,
  assertValidEscrowTransition,
  type EscrowAsset,
  type EscrowState,
} from './state-machine.js';

export interface EscrowRecord {
  id: string;
  orderId: string;
  hederaAccount: string;
  asset: EscrowAsset;
  amount: string;
  state: EscrowState;
  createdAt: string;
  updatedAt: string;
}

export interface EscrowTransitionResult {
  escrow: EscrowRecord;
  replayed: boolean;
}

export class EscrowNotFoundError extends Error {
  constructor(escrowId: string) {
    super(`Escrow account ${escrowId} not found`);
    this.name = 'EscrowNotFoundError';
  }
}

export class MissingEscrowIdempotencyKeyError extends Error {
  constructor() {
    super('idempotencyKey is required for every escrow operation');
    this.name = 'MissingEscrowIdempotencyKeyError';
  }
}

interface EscrowDbRow {
  id: string;
  order_id: string;
  hedera_account: string;
  asset: EscrowAsset;
  amount: string;
  state: EscrowState;
  created_at: Date;
  updated_at: Date;
  order_deadline: Date;
}

function toEscrowRecord(row: Omit<EscrowDbRow, 'order_deadline'>): EscrowRecord {
  return {
    id: row.id,
    orderId: row.order_id,
    hederaAccount: row.hedera_account,
    asset: row.asset,
    amount: row.amount,
    state: row.state,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function hashJson(body: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(body === undefined ? null : body))
    .digest('hex');
}

function requireIdempotencyKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) {
    throw new MissingEscrowIdempotencyKeyError();
  }
  return trimmed;
}

/**
 * Pure Postgres-backed escrow state machine & transactional outbox service (§4.6, §4.14).
 * Performs zero Hedera network calls; Hedera signing/transfers plug around these transitions in Part b.
 */
export class EscrowService {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  /** Create an escrow record in `Created` state + `escrow_created` outbox event atomically. */
  async createEscrow(input: {
    orderId: string;
    hederaAccount: string;
    asset: EscrowAsset;
    amountBaseUnits: bigint;
    idempotencyKey: string;
  }): Promise<EscrowTransitionResult> {
    const key = requireIdempotencyKey(input.idempotencyKey);
    if (input.amountBaseUnits <= 0n) {
      throw new EscrowPolicyViolationError('Escrow amountBaseUnits must be positive');
    }
    const endpoint = `escrow:create:${input.orderId}`;

    return this.runIdempotentTx(key, endpoint, async (client) => {
      const orderRes = await client.query<{ id: string }>(
        'SELECT id FROM orders WHERE id = $1 FOR UPDATE',
        [input.orderId],
      );
      if (!orderRes.rows[0]) {
        throw new EscrowPolicyViolationError(`Order ${input.orderId} does not exist`);
      }

      const inserted = await client.query<Omit<EscrowDbRow, 'order_deadline'>>(
        `INSERT INTO escrow_accounts (order_id, hedera_account, asset, amount, state)
         VALUES ($1, $2, $3, $4, 'Created')
         RETURNING id, order_id, hedera_account, asset, amount::text AS amount, state, created_at, updated_at`,
        [input.orderId, input.hederaAccount, input.asset, input.amountBaseUnits.toString()],
      );
      const row = inserted.rows[0];
      if (!row) {
        throw new Error('Failed to insert escrow_accounts row');
      }

      const escrow = toEscrowRecord(row);
      await this.insertOutboxEvent(client, 'escrow_created', 'orders', {
        v: 1,
        type: 'order',
        event: 'escrow_created',
        orderId: escrow.orderId,
        escrowId: escrow.id,
        escrowAccount: escrow.hederaAccount,
        asset: escrow.asset,
        amount: escrow.amount,
        state: escrow.state,
        ts: escrow.createdAt,
      });

      return escrow;
    });
  }

  /** `Created -> Funded`: confirmed after Mirror Node funding check. */
  async markFunded(input: {
    escrowId: string;
    idempotencyKey: string;
    fundingTxHash?: string | undefined;
  }): Promise<EscrowTransitionResult> {
    return this.transitionEscrow({
      escrowId: input.escrowId,
      toState: 'Funded',
      idempotencyKey: input.idempotencyKey,
      eventName: 'escrow_funded',
      extraPayload: input.fundingTxHash ? { txRef: input.fundingTxHash } : undefined,
    });
  }

  /** `Funded -> Claimed`: triggered when the one-time handoff code is issued (§4.14). */
  async issueHandoffClaimed(input: {
    escrowId: string;
    idempotencyKey: string;
    codeHash: string;
  }): Promise<EscrowTransitionResult> {
    if (!input.codeHash.trim()) {
      throw new EscrowPolicyViolationError('codeHash is required to claim escrow');
    }
    return this.transitionEscrow({
      escrowId: input.escrowId,
      toState: 'Claimed',
      idempotencyKey: input.idempotencyKey,
      eventName: 'escrow_claimed',
      extraPayload: { codeHash: input.codeHash },
      onLockedRow: async (client, row) => {
        await client.query(
          `INSERT INTO handoffs (order_id, code_hash)
           VALUES ($1, $2)
           ON CONFLICT (order_id) DO UPDATE SET code_hash = EXCLUDED.code_hash`,
          [row.order_id, input.codeHash],
        );
      },
    });
  }

  /** `Claimed -> Confirmed`: triggered when the shop scans a valid handoff code (§4.14). */
  async confirmHandoff(input: {
    escrowId: string;
    idempotencyKey: string;
    buyerConfirmed?: boolean | undefined;
  }): Promise<EscrowTransitionResult> {
    return this.transitionEscrow({
      escrowId: input.escrowId,
      toState: 'Confirmed',
      idempotencyKey: input.idempotencyKey,
      eventName: 'escrow_confirmed',
      onLockedRow: async (client, row) => {
        await client.query(
          `UPDATE handoffs
              SET shop_confirmed_at = COALESCE(shop_confirmed_at, now()),
                  buyer_confirmed_at = CASE WHEN $2 THEN COALESCE(buyer_confirmed_at, now()) ELSE buyer_confirmed_at END
            WHERE order_id = $1`,
          [row.order_id, input.buyerConfirmed === true],
        );
      },
    });
  }

  /** `Confirmed -> Released`: executes only from `Confirmed`; double release is impossible. */
  async releaseEscrow(input: {
    escrowId: string;
    idempotencyKey: string;
    feeBaseUnits?: bigint | undefined;
    releaseTxHash?: string | undefined;
  }): Promise<EscrowTransitionResult> {
    return this.transitionEscrow({
      escrowId: input.escrowId,
      toState: 'Released',
      idempotencyKey: input.idempotencyKey,
      eventName: 'escrow_released',
      extraPayload: {
        ...(input.feeBaseUnits !== undefined ? { feeAmount: input.feeBaseUnits.toString() } : {}),
        ...(input.releaseTxHash ? { txRef: input.releaseTxHash } : {}),
      },
    });
  }

  /** `Created | Funded | Claimed -> Expired`: permitted only once `nowMs >= order.deadline`. */
  async expireEscrow(input: {
    escrowId: string;
    idempotencyKey: string;
    nowMs?: number | undefined;
  }): Promise<EscrowTransitionResult> {
    return this.transitionEscrow({
      escrowId: input.escrowId,
      toState: 'Expired',
      idempotencyKey: input.idempotencyKey,
      eventName: 'escrow_expired',
      nowMs: input.nowMs ?? Date.now(),
    });
  }

  /** `Expired -> Refunded`: permitted only once `nowMs >= order.deadline`. */
  async refundEscrow(input: {
    escrowId: string;
    idempotencyKey: string;
    nowMs?: number | undefined;
    refundTxHash?: string | undefined;
  }): Promise<EscrowTransitionResult> {
    return this.transitionEscrow({
      escrowId: input.escrowId,
      toState: 'Refunded',
      idempotencyKey: input.idempotencyKey,
      eventName: 'escrow_refunded',
      nowMs: input.nowMs ?? Date.now(),
      extraPayload: input.refundTxHash ? { txRef: input.refundTxHash } : undefined,
    });
  }

  /** `Created | Funded | Claimed | Confirmed -> Disputed`: locks order against release until resolved. */
  async openDispute(input: {
    escrowId: string;
    idempotencyKey: string;
    reason: string;
    evidenceRef?: string | undefined;
  }): Promise<EscrowTransitionResult> {
    if (!input.reason.trim()) {
      throw new EscrowPolicyViolationError('Dispute reason is required');
    }
    return this.transitionEscrow({
      escrowId: input.escrowId,
      toState: 'Disputed',
      idempotencyKey: input.idempotencyKey,
      eventName: 'escrow_disputed',
      onLockedRow: async (client, row) => {
        await client.query(
          `INSERT INTO disputes (order_id, reason, evidence_ref, status)
           VALUES ($1, $2, $3, 'open')
           ON CONFLICT (order_id) DO UPDATE
             SET reason = EXCLUDED.reason,
                 evidence_ref = COALESCE(EXCLUDED.evidence_ref, disputes.evidence_ref)`,
          [row.order_id, input.reason.trim(), input.evidenceRef?.trim() ?? null],
        );
      },
    });
  }

  /** `Disputed -> Resolved`: records human arbiter resolution. */
  async resolveDispute(input: {
    escrowId: string;
    idempotencyKey: string;
    resolution: 'resolved_refund' | 'resolved_release' | 'dismissed';
    resolvedBy: string;
  }): Promise<EscrowTransitionResult> {
    if (!input.resolvedBy.trim()) {
      throw new EscrowPolicyViolationError('resolvedBy is required to resolve a dispute');
    }
    return this.transitionEscrow({
      escrowId: input.escrowId,
      toState: 'Resolved',
      idempotencyKey: input.idempotencyKey,
      eventName: 'escrow_dispute_resolved',
      extraPayload: { resolution: input.resolution },
      onLockedRow: async (client, row) => {
        await client.query(
          `UPDATE disputes
              SET status = $2,
                  resolved_by = $3,
                  resolved_at = now()
            WHERE order_id = $1`,
          [row.order_id, input.resolution, input.resolvedBy.trim()],
        );
      },
    });
  }

  async getEscrow(escrowId: string): Promise<EscrowRecord | null> {
    const res = await this.pool.query<Omit<EscrowDbRow, 'order_deadline'>>(
      `SELECT id, order_id, hedera_account, asset, amount::text AS amount, state, created_at, updated_at
         FROM escrow_accounts
        WHERE id = $1`,
      [escrowId],
    );
    const row = res.rows[0];
    return row ? toEscrowRecord(row) : null;
  }

  private async transitionEscrow(params: {
    escrowId: string;
    toState: EscrowState;
    idempotencyKey: string;
    eventName: string;
    nowMs?: number | undefined;
    extraPayload?: Record<string, unknown> | undefined;
    onLockedRow?: ((client: PoolClient, row: EscrowDbRow) => Promise<void>) | undefined;
  }): Promise<EscrowTransitionResult> {
    const key = requireIdempotencyKey(params.idempotencyKey);
    const endpoint = `escrow:${params.toState.toLowerCase()}:${params.escrowId}`;

    return this.runIdempotentTx(key, endpoint, async (client) => {
      const existingRes = await client.query<EscrowDbRow>(
        `SELECT e.id, e.order_id, e.hedera_account, e.asset, e.amount::text AS amount,
                e.state, e.created_at, e.updated_at, o.deadline AS order_deadline
           FROM escrow_accounts e
           JOIN orders o ON o.id = e.order_id
          WHERE e.id = $1
            FOR UPDATE OF e`,
        [params.escrowId],
      );
      const current = existingRes.rows[0];
      if (!current) {
        throw new EscrowNotFoundError(params.escrowId);
      }

      assertValidEscrowTransition(current.state, params.toState, {
        nowMs: params.nowMs,
        deadlineMs: current.order_deadline.getTime(),
      });

      if (params.onLockedRow) {
        await params.onLockedRow(client, current);
      }

      const updatedEscrowRes = await client.query<Omit<EscrowDbRow, 'order_deadline'>>(
        `UPDATE escrow_accounts
            SET state = $2
          WHERE id = $1
          RETURNING id, order_id, hedera_account, asset, amount::text AS amount, state, created_at, updated_at`,
        [params.escrowId, params.toState],
      );
      const updatedRow = updatedEscrowRes.rows[0];
      if (!updatedRow) {
        throw new EscrowNotFoundError(params.escrowId);
      }

      await client.query(`UPDATE orders SET status = $2 WHERE id = $1`, [
        current.order_id,
        params.toState,
      ]);

      const escrow = toEscrowRecord(updatedRow);
      await this.insertOutboxEvent(client, params.eventName, 'orders', {
        v: 1,
        type: 'order',
        event: params.eventName,
        orderId: escrow.orderId,
        escrowId: escrow.id,
        fromState: current.state,
        toState: escrow.state,
        asset: escrow.asset,
        amount: escrow.amount,
        ...(params.extraPayload ?? {}),
        ts: escrow.updatedAt,
      });

      return escrow;
    });
  }

  private async insertOutboxEvent(
    client: PoolClient,
    event: string,
    hcsTopic: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await client.query(
      'INSERT INTO ledger_outbox (event, payload, hcs_topic) VALUES ($1, $2::jsonb, $3)',
      [event, JSON.stringify(payload), hcsTopic],
    );
  }

  private async runIdempotentTx(
    key: string,
    endpoint: string,
    work: (client: PoolClient) => Promise<EscrowRecord>,
  ): Promise<EscrowTransitionResult> {
    const client = await this.pool.connect();
    let committed = false;

    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [
        key,
        endpoint,
      ]);

      const cached = await client.query<{ response_body: EscrowRecord }>(
        'SELECT response_body FROM idempotency_keys WHERE key = $1 AND endpoint = $2',
        [key, endpoint],
      );
      const cachedRow = cached.rows[0];
      if (cachedRow) {
        await client.query('COMMIT');
        committed = true;
        return { escrow: cachedRow.response_body, replayed: true };
      }

      const escrow = await work(client);
      const responseHash = hashJson(escrow);
      await client.query(
        `INSERT INTO idempotency_keys (key, endpoint, status_code, response_hash, response_body)
         VALUES ($1, $2, 200, $3, $4::jsonb)`,
        [key, endpoint, responseHash, JSON.stringify(escrow)],
      );

      await client.query('COMMIT');
      committed = true;
      return { escrow, replayed: false };
    } catch (err) {
      if (!committed) {
        await client.query('ROLLBACK');
      }
      throw err;
    } finally {
      client.release();
    }
  }
}
