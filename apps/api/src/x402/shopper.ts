import { createHash } from 'node:crypto';
import type { Client } from '@hiero-ledger/sdk';
import { decodePaymentResponseHeader } from '@x402/core/http';
import { HBAR_ASSET_ID, HEDERA_TESTNET_CAIP2 } from '@x402/hedera';
import {
  HederaSigner,
  SHOPPER_SERVICE_ACCOUNT_ID,
  SHOPPER_SERVICE_MAX_TINYBARS,
  createStandardHederaX402Fetch,
  toMirrorTransactionId,
  type PaidAgentRole,
} from '@shelflife/hedera';
import type { Pool } from 'pg';
import { withOutboxTransaction } from '../db/outbox.js';

export const DEFAULT_SHOPPER_TEST_URL = 'https://shopper-service-xi.vercel.app/test';

export interface ShopperAuditResult {
  shopperEndpoint: string;
  targetQuoteUrl: string;
  doubleChargeDetected: boolean;
  salesPaused: boolean;
  reason: string;
  paymentTxId: string | null;
  rawReport: Record<string, unknown>;
}

function detectDoubleCharge(report: Record<string, unknown>): boolean {
  if (report['doubleCharge'] === true) return true;
  if (report['doubleCharged'] === true) return true;
  if (report['double_charge'] === true) return true;
  if (report['chargedTwice'] === true) return true;
  if (report['passed'] === false) return true;
  if (typeof report['status'] === 'string' && report['status'].toLowerCase() === 'double_charge') {
    return true;
  }
  return false;
}

/**
 * Market-agent external x402 input (§4.8, Fix D):
 * Calls the third-party shopper double-charge verifier (`1 HBAR` paid to `0.0.11727234` via
 * standard `@x402/fetch` + `@x402/hedera` wrapped by `HederaSigner`), logs to `agent_decisions` + HCS,
 * and pauses `/quote` and `/forecast` paid sales if a double charge is reported.
 */
export async function runShopperDoubleChargeAudit(input: {
  quoteUrl: string;
  signer: HederaSigner;
  hederaClient: Client;
  writePool: Pool;
  shopperBaseUrl?: string | undefined;
  payerRole?: PaidAgentRole | undefined;
  payToAccountId?: string | undefined;
  fetchImpl?: typeof fetch | undefined;
}): Promise<ShopperAuditResult> {
  const quoteUrl = input.quoteUrl.trim();
  if (!quoteUrl) {
    throw new Error('quoteUrl is required to run shopper audit');
  }

  const payTo = input.payToAccountId?.trim() || SHOPPER_SERVICE_ACCOUNT_ID;
  input.signer.allowDestinationWithHbarCap(payTo, SHOPPER_SERVICE_MAX_TINYBARS);

  const shopperBaseUrl = (input.shopperBaseUrl ?? DEFAULT_SHOPPER_TEST_URL).trim();
  const fullUrl = `${shopperBaseUrl}${shopperBaseUrl.includes('?') ? '&' : '?'}url=${encodeURIComponent(quoteUrl)}`;
  const x402Fetch = createStandardHederaX402Fetch({
    signer: input.signer,
    role: input.payerRole ?? 'market',
    client: input.hederaClient,
    fetchImpl: input.fetchImpl,
    requireAsset: HBAR_ASSET_ID,
    spendControls: {
      allowedAssets: [
        {
          network: HEDERA_TESTNET_CAIP2,
          asset: HBAR_ASSET_ID,
          maxAmountPerPayment: SHOPPER_SERVICE_MAX_TINYBARS.toString(),
        },
      ],
    },
  });

  const response = await x402Fetch(fullUrl);
  if (!response.ok) {
    throw new Error(`Shopper service returned HTTP ${String(response.status)}`);
  }

  const parsed: unknown = await response.json();
  const report =
    typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { raw: parsed };

  const paymentResponseHdr =
    response.headers.get('PAYMENT-RESPONSE') ?? response.headers.get('X-PAYMENT-RESPONSE');
  let paymentTxId: string | null = null;
  if (paymentResponseHdr) {
    try {
      const settled = decodePaymentResponseHeader(paymentResponseHdr);
      paymentTxId = settled.transaction ? toMirrorTransactionId(settled.transaction) : null;
    } catch {
      paymentTxId = null;
    }
  }

  const doubleChargeDetected = detectDoubleCharge(report);
  const reportReason =
    typeof report['reason'] === 'string' && report['reason'].trim()
      ? report['reason'].trim()
      : doubleChargeDetected
        ? 'External shopper test reported a double charge on retry; /quote and /forecast sales paused'
        : 'External shopper test passed with no double charge detected';

  const inputsHash = createHash('sha256')
    .update(JSON.stringify({ shopperBaseUrl, quoteUrl, paymentTxId }))
    .digest('hex');
  const outcome = doubleChargeDetected ? 'pause_x402_sales' : 'keep_x402_sales_open';
  const ts = new Date().toISOString();

  await withOutboxTransaction(input.writePool, async ({ client, enqueueOutbox }) => {
    if (doubleChargeDetected) {
      await client.query(
        `INSERT INTO x402_sales_state (id, paused, pause_reason, updated_at)
         VALUES ('default', TRUE, $1, now())
         ON CONFLICT (id) DO UPDATE
           SET paused = TRUE,
               pause_reason = EXCLUDED.pause_reason,
               updated_at = now()`,
        [reportReason],
      );
    }

    await client.query(
      `INSERT INTO agent_decisions (agent, prompt_version, inputs_hash, tool_call, outcome)
       VALUES ($1, $2, $3, $4, $5)`,
      ['market', 'deterministic-x402-audit-v1', inputsHash, 'shopper_double_charge_audit', outcome],
    );

    enqueueOutbox({
      event: 'agent_decision',
      hcsTopic: 'agent-decisions',
      payload: {
        v: 1,
        type: 'agent_decision',
        event: 'shopper_double_charge_audit',
        agent: 'market',
        promptVersion: 'deterministic-x402-audit-v1',
        inputsHash,
        outcome,
        doubleChargeDetected,
        salesPaused: doubleChargeDetected,
        reason: reportReason,
        txRef: paymentTxId,
        ts,
      },
    });
  });

  return {
    shopperEndpoint: shopperBaseUrl,
    targetQuoteUrl: quoteUrl,
    doubleChargeDetected,
    salesPaused: doubleChargeDetected,
    reason: reportReason,
    paymentTxId,
    rawReport: report,
  };
}
