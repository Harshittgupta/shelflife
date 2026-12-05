import type { Pool, PoolClient } from 'pg';

export interface OutboxEventInput {
  event: string;
  payload: Record<string, unknown>;
  hcsTopic: string;
}

export interface OutboxTxContext {
  client: PoolClient;
  enqueueOutbox: (entry: OutboxEventInput) => void;
}

/**
 * Execute business mutations and insert outbox events inside a single atomic Postgres transaction (§4.2).
 * If the callback throws, the entire transaction rolls back so no orphan outbox row can exist.
 */
export async function withOutboxTransaction<T>(
  pool: Pool,
  fn: (ctx: OutboxTxContext) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  const pendingEvents: OutboxEventInput[] = [];
  let committed = false;

  try {
    await client.query('BEGIN');
    const result = await fn({
      client,
      enqueueOutbox: (entry) => {
        pendingEvents.push(entry);
      },
    });

    for (const entry of pendingEvents) {
      await client.query(
        'INSERT INTO ledger_outbox (event, payload, hcs_topic) VALUES ($1, $2::jsonb, $3)',
        [entry.event, JSON.stringify(entry.payload), entry.hcsTopic],
      );
    }

    await client.query('COMMIT');
    committed = true;
    return result;
  } catch (err) {
    if (!committed) {
      await client.query('ROLLBACK');
    }
    throw err;
  } finally {
    client.release();
  }
}
