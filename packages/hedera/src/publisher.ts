import { createHash } from 'node:crypto';
import type { Client } from '@hiero-ledger/sdk';
import { assertNoPiiPayload } from './records.js';
import type { HederaSigner } from './signer.js';

export const HCS_MAX_MESSAGE_BYTES = 1024;

export interface HcsSubmitResult {
  topicId: string;
  sequenceNumber: number;
  transactionId: string;
  payloadHash: string;
  offchain: boolean;
}

export interface HcsTransport {
  submitMessage: (
    topicId: string,
    messageJson: string,
    reason: string,
    requestingService: string,
  ) => Promise<{ sequenceNumber: number; transactionId: string }>;
}

export interface PublisherConfig {
  transport: HcsTransport;
  storeOversizedPayload: (hash: string, payload: Record<string, unknown>) => Promise<void>;
}

export function sha256Hex(text: string): string {
  return `0x${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

/** Create a live Hedera testnet/mainnet HCS transport backed strictly by `HederaSigner`. */
export function createSdkHcsTransport(client: Client, signer: HederaSigner): HcsTransport {
  return {
    submitMessage: async (topicId, messageJson, reason, requestingService) => {
      const { tx, submitKey } = signer.buildSignedHcsSubmitTransaction(
        { requestingService, reason },
        topicId,
        messageJson,
      );
      tx.freezeWith(client);
      await tx.sign(submitKey);
      const response = await tx.execute(client);
      const receipt = await response.getReceipt(client);
      if (receipt.topicSequenceNumber === null) {
        throw new Error(`HCS receipt missing topicSequenceNumber for topic ${topicId}`);
      }
      return {
        sequenceNumber: receipt.topicSequenceNumber.toNumber(),
        transactionId: response.transactionId.toString(),
      };
    },
  };
}

/**
 * Publishes §4.7 HCS records without PII.
 * Payloads exceeding `HCS_MAX_MESSAGE_BYTES` (1024 bytes) are persisted via `storeOversizedPayload`
 * (`ledger_payloads`) and referenced on HCS by SHA-256 hash.
 */
export class HcsPublisher {
  private readonly transport: HcsTransport;
  private readonly storeOversizedPayload: (
    hash: string,
    payload: Record<string, unknown>,
  ) => Promise<void>;

  constructor(config: PublisherConfig) {
    this.transport = config.transport;
    this.storeOversizedPayload = config.storeOversizedPayload;
  }

  async publish(params: {
    topicId: string;
    record: Record<string, unknown>;
    reason: string;
    requestingService: string;
  }): Promise<HcsSubmitResult> {
    assertNoPiiPayload(params.record);

    const fullJson = JSON.stringify(params.record);
    const payloadHash = sha256Hex(fullJson);
    const byteLen = Buffer.byteLength(fullJson, 'utf8');

    let wireMessage = fullJson;
    let offchain = false;

    if (byteLen > HCS_MAX_MESSAGE_BYTES) {
      await this.storeOversizedPayload(payloadHash, params.record);
      const compactEnvelope: Record<string, unknown> = {
        v: 1,
        type: typeof params.record['type'] === 'string' ? params.record['type'] : 'event',
        ...(typeof params.record['outboxId'] === 'number'
          ? { outboxId: params.record['outboxId'] }
          : {}),
        payloadHash,
        offchain: true,
        ts:
          typeof params.record['ts'] === 'string' ? params.record['ts'] : new Date().toISOString(),
      };
      wireMessage = JSON.stringify(compactEnvelope);
      if (Buffer.byteLength(wireMessage, 'utf8') > HCS_MAX_MESSAGE_BYTES) {
        throw new Error('Compact off-chain HCS envelope still exceeds 1024 bytes');
      }
      offchain = true;
    }

    const res = await this.transport.submitMessage(
      params.topicId,
      wireMessage,
      params.reason,
      params.requestingService,
    );

    return {
      topicId: params.topicId,
      sequenceNumber: res.sequenceNumber,
      transactionId: res.transactionId,
      payloadHash,
      offchain,
    };
  }
}
