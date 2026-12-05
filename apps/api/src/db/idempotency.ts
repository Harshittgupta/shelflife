import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

export interface IdempotencyRequest {
  key: string | undefined;
  endpoint: string;
}

export interface IdempotentResponse<T = unknown> {
  statusCode: number;
  body: T;
  replayed: boolean;
}

export class MissingIdempotencyKeyError extends Error {
  constructor() {
    super('Idempotency-Key header is required for money-affecting endpoints');
    this.name = 'MissingIdempotencyKeyError';
  }
}

export function hashJsonResponse(body: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(body === undefined ? null : body))
    .digest('hex');
}

/** Extract and validate `Idempotency-Key` header from HTTP headers. */
export function readIdempotencyKey(
  headers: Record<string, string | string[] | undefined>,
): string | undefined {
  const raw = headers['idempotency-key'] ?? headers['Idempotency-Key'];
  const val = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = val?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Execute a money-affecting operation idempotently against Postgres `idempotency_keys` (§4.2, §7).
 * Uses a transaction-scoped advisory lock per `(key, endpoint)` to serialize concurrent retries.
 */
export async function executeIdempotent<T>(
  pool: Pool,
  req: IdempotencyRequest,
  handler: (client: PoolClient) => Promise<{ statusCode: number; body: T }>,
): Promise<IdempotentResponse<T>> {
  const key = req.key?.trim();
  if (!key) {
    throw new MissingIdempotencyKeyError();
  }

  const client = await pool.connect();
  let committed = false;

  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [
      key,
      req.endpoint,
    ]);

    const existing = await client.query<{ status_code: number; response_body: T }>(
      'SELECT status_code, response_body FROM idempotency_keys WHERE key = $1 AND endpoint = $2',
      [key, req.endpoint],
    );

    const row = existing.rows[0];
    if (row) {
      await client.query('COMMIT');
      committed = true;
      return {
        statusCode: row.status_code,
        body: row.response_body,
        replayed: true,
      };
    }

    const fresh = await handler(client);
    const responseHash = hashJsonResponse(fresh.body);

    await client.query(
      `INSERT INTO idempotency_keys (key, endpoint, status_code, response_hash, response_body)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [key, req.endpoint, fresh.statusCode, responseHash, JSON.stringify(fresh.body)],
    );

    await client.query('COMMIT');
    committed = true;
    return {
      statusCode: fresh.statusCode,
      body: fresh.body,
      replayed: false,
    };
  } catch (err) {
    if (!committed) {
      await client.query('ROLLBACK');
    }
    throw err;
  } finally {
    client.release();
  }
}

export interface HttpIdempotencyContext {
  headers: Record<string, string | string[] | undefined>;
  endpoint: string;
}

/** Middleware wrapper for money-affecting HTTP handlers requiring `Idempotency-Key`. */
export async function withIdempotency<T>(
  pool: Pool,
  ctx: HttpIdempotencyContext,
  handler: (client: PoolClient) => Promise<{ statusCode: number; body: T }>,
): Promise<IdempotentResponse<T | { error: string }>> {
  const key = readIdempotencyKey(ctx.headers);
  if (!key) {
    return {
      statusCode: 400,
      body: { error: 'Missing required Idempotency-Key header' },
      replayed: false,
    };
  }
  return executeIdempotent(pool, { key, endpoint: ctx.endpoint }, handler);
}
