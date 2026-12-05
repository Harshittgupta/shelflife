import type { DecodedTopicMessage } from './mirror.js';
import type { HcsPublisher } from './publisher.js';

export interface OutboxRow {
  id: number;
  event: string;
  payload: Record<string, unknown>;
  hcs_topic: string;
}

export interface OutboxStore {
  fetchUnpublished: (limit: number) => Promise<OutboxRow[]>;
  markPublished: (id: number, hcsSeq: number) => Promise<void>;
}

export interface RelayResult {
  published: number;
  recovered: number;
  failed: number;
  skippedBackoff: number;
  concurrentSkip: boolean;
}

export interface OutboxRelayConfig {
  store: OutboxStore;
  publisher: HcsPublisher;
  topicMap: Record<string, string>;
  findPublishedByOutboxId?: (topicId: string, outboxId: number) => Promise<number | null>;
  batchSize?: number | undefined;
  baseBackoffMs?: number | undefined;
  maxBackoffMs?: number | undefined;
  nowMs?: (() => number) | undefined;
}

interface RetryState {
  attempts: number;
  nextRetryAtMs: number;
}

/** Helper to detect an already-published outbox entry from decoded Mirror Node topic messages. */
export function findOutboxSequenceInMessages(
  messages: readonly DecodedTopicMessage[],
  outboxId: number,
): number | null {
  for (const msg of messages) {
    if (msg.json && msg.json['outboxId'] === outboxId) {
      return msg.sequence_number;
    }
  }
  return null;
}

/**
 * Crash- and restart-safe outbox relay (§4.2, §4.7, §16).
 * - Single-flight guarded inside the API process so overlapping ticks never double-publish.
 * - Writes `hcs_seq` and `published_at` only after HCS confirmation.
 * - Checks optional Mirror Node lookup to recover cleanly if a crash happened after HCS submit
 *   but before marking the DB row published.
 */
export class OutboxRelay {
  private readonly store: OutboxStore;
  private readonly publisher: HcsPublisher;
  private readonly topicMap: Record<string, string>;
  private readonly findPublishedByOutboxId?:
    ((topicId: string, outboxId: number) => Promise<number | null>) | undefined;
  private readonly batchSize: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly nowMs: () => number;
  private readonly retryState = new Map<number, RetryState>();
  private inFlight = false;

  constructor(config: OutboxRelayConfig) {
    this.store = config.store;
    this.publisher = config.publisher;
    this.topicMap = config.topicMap;
    this.findPublishedByOutboxId = config.findPublishedByOutboxId;
    this.batchSize = config.batchSize ?? 25;
    this.baseBackoffMs = config.baseBackoffMs ?? 1000;
    this.maxBackoffMs = config.maxBackoffMs ?? 60_000;
    this.nowMs = config.nowMs ?? (() => Date.now());
  }

  async runOnce(): Promise<RelayResult> {
    if (this.inFlight) {
      return { published: 0, recovered: 0, failed: 0, skippedBackoff: 0, concurrentSkip: true };
    }
    this.inFlight = true;

    const summary: RelayResult = {
      published: 0,
      recovered: 0,
      failed: 0,
      skippedBackoff: 0,
      concurrentSkip: false,
    };

    try {
      const rows = await this.store.fetchUnpublished(this.batchSize);
      const now = this.nowMs();

      for (const row of rows) {
        const retry = this.retryState.get(row.id);
        if (retry && now < retry.nextRetryAtMs) {
          summary.skippedBackoff += 1;
          continue;
        }

        const topicId = this.topicMap[row.hcs_topic] ?? row.hcs_topic;
        if (!topicId) {
          summary.failed += 1;
          this.scheduleFailure(row.id, now);
          continue;
        }

        try {
          if (this.findPublishedByOutboxId) {
            const existingSeq = await this.findPublishedByOutboxId(topicId, row.id);
            if (existingSeq !== null) {
              await this.store.markPublished(row.id, existingSeq);
              this.retryState.delete(row.id);
              summary.recovered += 1;
              continue;
            }
          }

          const record: Record<string, unknown> = {
            v: 1,
            type: typeof row.payload['type'] === 'string' ? row.payload['type'] : row.event,
            outboxId: row.id,
            ts:
              typeof row.payload['ts'] === 'string'
                ? row.payload['ts']
                : new Date(now).toISOString(),
            ...row.payload,
          };

          const result = await this.publisher.publish({
            topicId,
            record,
            reason: `outbox:${row.event}:${String(row.id)}`,
            requestingService: 'outbox-relay',
          });

          await this.store.markPublished(row.id, result.sequenceNumber);
          this.retryState.delete(row.id);
          summary.published += 1;
        } catch {
          summary.failed += 1;
          this.scheduleFailure(row.id, now);
        }
      }

      return summary;
    } finally {
      this.inFlight = false;
    }
  }

  private scheduleFailure(outboxId: number, now: number): void {
    const prev = this.retryState.get(outboxId);
    const attempts = (prev?.attempts ?? 0) + 1;
    const delay = Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** (attempts - 1));
    this.retryState.set(outboxId, { attempts, nextRetryAtMs: now + delay });
  }
}
