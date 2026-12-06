import { Transaction, TransferTransaction } from '@hiero-ledger/sdk';
import { HTTPFacilitatorClient, type FacilitatorClient } from '@x402/core/http';
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from '@x402/core/http';
import type { PaymentPayload, PaymentRequired, PaymentRequirements } from '@x402/core/types';
import { HBAR_ASSET_ID } from '@x402/hedera';
import {
  DEFAULT_POLICY_CONFIG,
  evaluateListingPolicy,
  formatIstIso,
  getShelfMargins,
  parseIstExpiryDateMs,
  type DateType,
  type PolicyConfig,
  type PolicyDecision,
} from '@shelflife/policy';
import { adjustSteepnessFromSales, computePricePaise } from '@shelflife/pricing';
import {
  TESTNET_USDC_TOKEN_ID,
  toMirrorTransactionId,
  type MirrorNodeClient,
  type MirrorTransaction,
} from '@shelflife/hedera';
import type { Pool } from 'pg';
import { withOutboxTransaction } from '../db/outbox.js';

export const DEFAULT_FORECAST_PRICE_USDC_UNITS = 50_000n;
export const DEFAULT_QUOTE_PRICE_TINYBARS = 94_000_000n; // ~$0.05 USD at current Hedera rate
export const DEFAULT_BLOCKY402_FACILITATOR_URL = 'https://api.testnet.blocky402.com';
export const DEFAULT_BLOCKY402_FEE_PAYER = '0.0.7162784';
export const HEDERA_TESTNET_CAIP2 = 'hedera:testnet';
export const MIN_FORECAST_HISTORY_SAMPLES = 5;

export interface X402EndpointResult {
  statusCode: number;
  headers?: Record<string, string> | undefined;
  body: Record<string, unknown>;
}

export interface X402ServiceConfig {
  writePool: Pool;
  readPool: Pool;
  mirrorNode: Pick<MirrorNodeClient, 'fetchTransactionById'>;
  marketAccountId: string;
  priceUsdcUnits?: bigint | undefined;
  priceTinybars?: bigint | undefined;
  usdcTokenId?: string | undefined;
  facilitator?: Pick<FacilitatorClient, 'verify' | 'settle'> | undefined;
  facilitatorUrl?: string | undefined;
  blockyFeePayer?: string | undefined;
  ourAccounts?: ReadonlySet<string> | undefined;
  policyConfig?: PolicyConfig | undefined;
  minForecastSamples?: number | undefined;
  mirrorPollAttempts?: number | undefined;
  mirrorPollIntervalMs?: number | undefined;
  nowMs?: (() => number) | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
}

export function parseOurAccountsSet(
  env: Record<string, string | undefined> = process.env,
): Set<string> {
  const set = new Set<string>();
  const rawList = env['OUR_ACCOUNTS']?.trim();
  if (rawList) {
    for (const part of rawList.split(/[,\s]+/)) {
      const cleaned = part.trim();
      if (cleaned) set.add(cleaned);
    }
  }
  for (const key of [
    'SHOP_AGENT_ACCOUNT_ID',
    'BUYER_AGENT_ACCOUNT_ID',
    'FORECAST_AGENT_ACCOUNT_ID',
    'MARKET_AGENT_ACCOUNT_ID',
    'ARBITER_ACCOUNT_ID',
    'TREASURY_ACCOUNT_ID',
    'HEDERA_OPERATOR_ACCOUNT_ID',
  ]) {
    const val = env[key]?.trim();
    if (val) set.add(val);
  }
  return set;
}

function isValidCalendarDateYmd(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  try {
    parseIstExpiryDateMs(value);
    return true;
  } catch {
    return false;
  }
}

const PAYMENT_IDENTIFIER_RE = /^[a-zA-Z0-9_-]{16,128}$/;

interface StoredProofRow {
  tx_id: string;
  endpoint: string;
  request_key: string;
  response_status: number | null;
  response_body: Record<string, unknown> | null;
  response_headers: Record<string, string> | null;
  settlement_tx_id: string | null;
  idempotency_key: string | null;
}

function extractPaymentIdentifierId(
  payload: PaymentPayload | null,
): { ok: true; id?: string | undefined } | { ok: false; error: string } {
  if (!payload?.extensions) return { ok: true };
  const ext = payload.extensions['payment-identifier'];
  if (ext === undefined || ext === null) return { ok: true };
  if (typeof ext !== 'object' || Array.isArray(ext)) {
    return { ok: false, error: 'Invalid payment-identifier extension object' };
  }
  const info = (ext as Record<string, unknown>)['info'];
  if (info === undefined || info === null) return { ok: true };
  if (typeof info !== 'object' || Array.isArray(info)) {
    return { ok: false, error: 'Invalid payment-identifier.info object' };
  }
  const rawId = (info as Record<string, unknown>)['id'];
  if (rawId === undefined || rawId === null) return { ok: true };
  if (typeof rawId !== 'string' || !PAYMENT_IDENTIFIER_RE.test(rawId)) {
    return {
      ok: false,
      error: 'Invalid payment-identifier id (must be 16-128 chars of [a-zA-Z0-9_-])',
    };
  }
  return { ok: true, id: rawId };
}

function headerLookup(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() !== lower) continue;
    if (typeof v === 'string') return v.trim() || undefined;
    if (Array.isArray(v) && v[0]) return v[0].trim() || undefined;
  }
  return undefined;
}

/** Build standard x402 v2 PaymentRequired response object + base64 `PAYMENT-REQUIRED` header. */
export function buildX402PaymentRequired(params: {
  resourceUrl: string;
  description: string;
  priceUsdcUnits: bigint;
  priceTinybars?: bigint | undefined;
  payToAccountId: string;
  usdcTokenId: string;
  feePayerAccountId: string;
  facilitatorUrl: string;
}): { paymentRequired: PaymentRequired; encodedHeader: string } {
  const sharedExtra = {
    feePayer: params.feePayerAccountId,
    assetTransferMethod: 'cryptoTransfer',
    facilitatorUrl: params.facilitatorUrl,
  };

  const usdcAccept: PaymentRequirements = {
    scheme: 'exact',
    network: HEDERA_TESTNET_CAIP2,
    asset: params.usdcTokenId,
    amount: params.priceUsdcUnits.toString(),
    payTo: params.payToAccountId,
    maxTimeoutSeconds: 120,
    extra: sharedExtra,
  };

  const priceTinybars = params.priceTinybars ?? DEFAULT_QUOTE_PRICE_TINYBARS;
  const hbarAccept: PaymentRequirements = {
    scheme: 'exact',
    network: HEDERA_TESTNET_CAIP2,
    asset: HBAR_ASSET_ID,
    amount: priceTinybars.toString(),
    payTo: params.payToAccountId,
    maxTimeoutSeconds: 120,
    extra: sharedExtra,
  };

  const paymentRequired: PaymentRequired = {
    x402Version: 2,
    resource: {
      url: params.resourceUrl,
      description: params.description,
      mimeType: 'application/json',
    },
    accepts: [usdcAccept, hbarAccept],
    extensions: {
      'payment-identifier': {
        info: { required: false },
        schema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          properties: {
            required: { type: 'boolean' },
            id: { type: 'string', minLength: 16, maxLength: 128 },
          },
          required: ['required'],
        },
      },
    },
  };

  return {
    paymentRequired,
    encodedHeader: encodePaymentRequiredHeader(paymentRequired),
  };
}

function verifyMirrorUsdcTransfer(
  successTx: MirrorTransaction,
  payToAccountId: string,
  usdcTokenId: string,
  requiredAmount: bigint,
):
  | { ok: true; asset: 'USDC'; paidAmount: bigint; payerAccount: string }
  | { ok: false; reason: string } {
  const transfers = successTx.token_transfers ?? [];
  const credit = transfers.find(
    (t) => t.token_id === usdcTokenId && t.account === payToAccountId && t.amount > 0,
  );
  if (!credit) {
    return {
      ok: false,
      reason: `No USDC (${usdcTokenId}) transfer credit to ${payToAccountId} found on Mirror Node`,
    };
  }
  const paidAmount = BigInt(credit.amount);
  if (paidAmount < requiredAmount) {
    return {
      ok: false,
      reason: `Underpaid proof: received ${paidAmount.toString()} USDC units, require ${requiredAmount.toString()}`,
    };
  }
  const debit = transfers
    .filter((t) => t.token_id === usdcTokenId && t.account !== payToAccountId && t.amount < 0)
    .sort((a, b) => a.amount - b.amount)[0];
  return {
    ok: true,
    asset: 'USDC',
    paidAmount,
    payerAccount: debit?.account ?? 'unknown',
  };
}

function verifyMirrorHbarTransfer(
  successTx: MirrorTransaction,
  payToAccountId: string,
  feePayerAccountId: string,
  requiredTinybars: bigint,
):
  | { ok: true; asset: 'HBAR'; paidAmount: bigint; payerAccount: string }
  | { ok: false; reason: string } {
  const transfers = successTx.transfers ?? [];
  const credit = transfers.find((t) => t.account === payToAccountId && t.amount > 0);
  if (!credit) {
    return {
      ok: false,
      reason: `No HBAR transfer credit to ${payToAccountId} found on Mirror Node`,
    };
  }
  const paidAmount = BigInt(credit.amount);
  if (paidAmount < requiredTinybars) {
    return {
      ok: false,
      reason: `Underpaid proof: received ${paidAmount.toString()} tinybars, require ${requiredTinybars.toString()}`,
    };
  }
  const debit = transfers
    .filter((t) => t.account !== payToAccountId && t.account !== feePayerAccountId && t.amount < 0)
    .sort((a, b) => a.amount - b.amount)[0];
  return {
    ok: true,
    asset: 'HBAR',
    paidAmount,
    payerAccount: debit?.account ?? 'unknown',
  };
}

function verifyMirrorPaymentTransfer(
  txs: readonly MirrorTransaction[],
  params: {
    payToAccountId: string;
    feePayerAccountId: string;
    usdcTokenId: string;
    priceUsdcUnits: bigint;
    priceTinybars: bigint;
    expectedAsset?: 'USDC' | 'HBAR' | undefined;
  },
):
  | { ok: true; asset: 'USDC' | 'HBAR'; paidAmount: bigint; payerAccount: string }
  | { ok: false; reason: string } {
  const successTx = txs.find((t) => t.result === 'SUCCESS');
  if (!successTx) {
    return { ok: false, reason: 'Transaction not settled with result=SUCCESS on Mirror Node' };
  }
  if (params.expectedAsset === 'HBAR') {
    return verifyMirrorHbarTransfer(
      successTx,
      params.payToAccountId,
      params.feePayerAccountId,
      params.priceTinybars,
    );
  }
  if (params.expectedAsset === 'USDC') {
    return verifyMirrorUsdcTransfer(
      successTx,
      params.payToAccountId,
      params.usdcTokenId,
      params.priceUsdcUnits,
    );
  }
  const hasUsdcCredit = (successTx.token_transfers ?? []).some(
    (t) => t.token_id === params.usdcTokenId && t.account === params.payToAccountId && t.amount > 0,
  );
  if (hasUsdcCredit) {
    return verifyMirrorUsdcTransfer(
      successTx,
      params.payToAccountId,
      params.usdcTokenId,
      params.priceUsdcUnits,
    );
  }
  return verifyMirrorHbarTransfer(
    successTx,
    params.payToAccountId,
    params.feePayerAccountId,
    params.priceTinybars,
  );
}

export interface QuoteOutput {
  listPricePaise: number;
  floorPaise: number;
  category: string;
  dateType: DateType;
  expiryDate: string;
  expiryAtIst: string;
  delistAtIst: string;
  pickupDeadlineIst: string;
  policyVerdict: PolicyDecision;
  markdownSchedule: Array<{
    progressPct: number;
    atIst: string;
    pricePaise: number;
  }>;
}

export class X402Service {
  private readonly writePool: Pool;
  private readonly readPool: Pool;
  private readonly mirrorNode: Pick<MirrorNodeClient, 'fetchTransactionById'>;
  private readonly marketAccountId: string;
  private readonly priceUsdcUnits: bigint;
  private readonly priceTinybars: bigint;
  private readonly usdcTokenId: string;
  private readonly facilitator: Pick<FacilitatorClient, 'verify' | 'settle'>;
  private readonly facilitatorUrl: string;
  private readonly blockyFeePayer: string;
  private readonly ourAccounts: ReadonlySet<string>;
  private readonly policyConfig: PolicyConfig;
  private readonly minForecastSamples: number;
  private readonly mirrorPollAttempts: number;
  private readonly mirrorPollIntervalMs: number;
  private readonly nowFn: () => number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly proofLocks = new Map<string, Promise<void>>();

  constructor(config: X402ServiceConfig) {
    this.writePool = config.writePool;
    this.readPool = config.readPool;
    this.mirrorNode = config.mirrorNode;
    this.marketAccountId = config.marketAccountId;
    this.priceUsdcUnits = config.priceUsdcUnits ?? DEFAULT_FORECAST_PRICE_USDC_UNITS;
    this.priceTinybars = config.priceTinybars ?? DEFAULT_QUOTE_PRICE_TINYBARS;
    if (this.priceUsdcUnits <= 0n || this.priceTinybars <= 0n) {
      throw new Error('x402 prices must be positive');
    }
    this.usdcTokenId = config.usdcTokenId ?? TESTNET_USDC_TOKEN_ID;
    this.facilitatorUrl = config.facilitatorUrl ?? DEFAULT_BLOCKY402_FACILITATOR_URL;
    this.blockyFeePayer = config.blockyFeePayer ?? DEFAULT_BLOCKY402_FEE_PAYER;
    this.facilitator =
      config.facilitator ?? new HTTPFacilitatorClient({ url: this.facilitatorUrl });
    this.ourAccounts = config.ourAccounts ?? new Set();
    this.policyConfig = config.policyConfig ?? DEFAULT_POLICY_CONFIG;
    this.minForecastSamples = config.minForecastSamples ?? MIN_FORECAST_HISTORY_SAMPLES;
    this.mirrorPollAttempts = config.mirrorPollAttempts ?? 12;
    this.mirrorPollIntervalMs = config.mirrorPollIntervalMs ?? 1000;
    this.nowFn = config.nowMs ?? (() => Date.now());
    this.sleepFn =
      config.sleep ??
      ((ms: number) =>
        new Promise<void>((resolveFn) => {
          setTimeout(resolveFn, ms);
        }));
  }

  async getSalesPausedState(): Promise<{ paused: boolean; reason: string | null }> {
    const res = await this.readPool.query<{ paused: boolean; pause_reason: string | null }>(
      `SELECT paused, pause_reason FROM x402_sales_state WHERE id = 'default'`,
    );
    const row = res.rows[0];
    return row ? { paused: row.paused, reason: row.pause_reason } : { paused: false, reason: null };
  }

  async setSalesPaused(paused: boolean, reason: string | null): Promise<void> {
    await this.writePool.query(
      `INSERT INTO x402_sales_state (id, paused, pause_reason, updated_at)
       VALUES ('default', $1, $2, now())
       ON CONFLICT (id) DO UPDATE
         SET paused = EXCLUDED.paused,
             pause_reason = EXCLUDED.pause_reason,
             updated_at = now()`,
      [paused, reason],
    );
  }

  /**
   * `GET /forecast?shop=...&date=...` (§4.8 + Fix A):
   * Validates inputs and checks real sales history BEFORE answering 402 so insufficient history
   * returns a free non-fabricated response and is never charged.
   */
  async handleForecastRequest(input: {
    searchParams: URLSearchParams;
    headers: Record<string, string | string[] | undefined>;
    requestUrl: string;
  }): Promise<X402EndpointResult> {
    const salesState = await this.getSalesPausedState();
    if (salesState.paused) {
      return {
        statusCode: 503,
        body: {
          error: 'x402 paid sales paused due to double-charge safety lock',
          reason: salesState.reason ?? 'paused',
        },
      };
    }

    const shopParam = input.searchParams.get('shop')?.trim() ?? '';
    const dateParam = input.searchParams.get('date')?.trim() ?? '';
    if (!shopParam || !isValidCalendarDateYmd(dateParam)) {
      return {
        statusCode: 400,
        body: {
          error: 'Query parameters "shop" and valid "date" (YYYY-MM-DD) are required',
        },
      };
    }

    const shopRes = await this.readPool.query<{
      id: string;
      ens_label: string;
      status: string;
    }>(
      `SELECT id, ens_label, status
         FROM shops
        WHERE ens_label = $1 OR id::text = $1
        LIMIT 1`,
      [shopParam],
    );
    const shop = shopRes.rows[0];
    if (!shop) {
      return { statusCode: 404, body: { error: `Shop "${shopParam}" not found` } };
    }
    if (shop.status !== 'active') {
      return { statusCode: 400, body: { error: `Shop "${shop.ens_label}" is not active` } };
    }

    // Real historical batches + confirmed/released orders strictly before charging 402
    const historyRes = await this.readPool.query<{
      listed_qty: number;
      sold_qty: string;
    }>(
      `SELECT b.qty AS listed_qty,
              COALESCE(
                SUM(
                  CASE
                    WHEN o.status IN ('Confirmed', 'Released') THEN o.qty
                    ELSE 0
                  END
                ),
                0
              )::text AS sold_qty
         FROM batches b
         JOIN listings l ON l.batch_id = b.id
         LEFT JOIN orders o ON o.listing_id = l.id
        WHERE b.shop_id = $1
        GROUP BY b.id, b.qty
        ORDER BY b.captured_at DESC`,
      [shop.id],
    );

    const samples = historyRes.rows.map((r) => ({
      listedQty: r.listed_qty,
      soldQty: Math.min(r.listed_qty, Number(r.sold_qty)),
    }));

    if (samples.length < this.minForecastSamples) {
      return {
        statusCode: 200,
        body: {
          shop: shop.ens_label,
          date: dateParam,
          charged: false,
          sufficientHistory: false,
          status: 'insufficient_history',
          sampleCount: samples.length,
          minRequiredSamples: this.minForecastSamples,
          reason: `Insufficient real sales history (${String(samples.length)} < ${String(this.minForecastSamples)}); response returned free without charging`,
        },
      };
    }

    return this.redeemPaymentAndExecute({
      endpoint: '/forecast',
      requestKey: `shop=${shop.ens_label}&date=${dateParam}`,
      requestUrl: input.requestUrl,
      description: `ShelfLife real-history demand forecast for ${shop.ens_label} on ${dateParam}`,
      headers: input.headers,
      computeResponse: () => {
        const feedback = adjustSteepnessFromSales(
          samples,
          100,
          { minSteepness: 50, maxSteepness: 250 },
          this.minForecastSamples,
        );
        const totalSold = samples.reduce((acc, s) => acc + s.soldQty, 0);
        const totalListed = samples.reduce((acc, s) => acc + s.listedQty, 0);
        return {
          shop: shop.ens_label,
          date: dateParam,
          charged: true,
          sufficientHistory: true,
          sampleCount: feedback.sampleCount,
          sellThroughBps: feedback.sellThroughBps,
          recommendedSteepness: feedback.steepness,
          historicalTotalListedQty: totalListed,
          historicalTotalSoldQty: totalSold,
          reason: feedback.reason,
        };
      },
    });
  }

  /**
   * `GET /quote?listPricePaise=...&category=...&dateType=...&expiryDate=...` (Fix B):
   * Pure computation over `/packages/policy` and `/packages/pricing` behind x402 v2 (`0.05 USDC`).
   * Validates inputs BEFORE returning 402 or charging.
   */
  async handleQuoteRequest(input: {
    searchParams: URLSearchParams;
    headers: Record<string, string | string[] | undefined>;
    requestUrl: string;
  }): Promise<X402EndpointResult> {
    const salesState = await this.getSalesPausedState();
    if (salesState.paused) {
      return {
        statusCode: 503,
        body: {
          error: 'x402 paid sales paused due to double-charge safety lock',
          reason: salesState.reason ?? 'paused',
        },
      };
    }

    const rawListPrice = input.searchParams.get('listPricePaise')?.trim() ?? '';
    const category = input.searchParams.get('category')?.trim() ?? '';
    const rawDateType = input.searchParams.get('dateType')?.trim() ?? '';
    const expiryDate = input.searchParams.get('expiryDate')?.trim() ?? '';
    const rawFloor = input.searchParams.get('floorPaise')?.trim();
    const rawColdChain = input.searchParams.get('shopColdChainApproved')?.trim();

    const listPricePaise = Number(rawListPrice);
    if (!rawListPrice || !Number.isSafeInteger(listPricePaise) || listPricePaise <= 0) {
      return {
        statusCode: 400,
        body: { error: 'listPricePaise must be a positive integer in paise' },
      };
    }
    if (!category) {
      return { statusCode: 400, body: { error: 'category is required' } };
    }
    if (rawDateType !== 'use_by' && rawDateType !== 'best_before') {
      return {
        statusCode: 400,
        body: { error: 'dateType must be "use_by" or "best_before"' },
      };
    }
    if (!isValidCalendarDateYmd(expiryDate)) {
      return {
        statusCode: 400,
        body: { error: 'expiryDate must be a valid YYYY-MM-DD calendar date' },
      };
    }

    const floorPaise =
      rawFloor !== undefined && rawFloor !== ''
        ? Number(rawFloor)
        : Math.max(1, Math.floor((listPricePaise * 5000) / 10_000));
    if (!Number.isSafeInteger(floorPaise) || floorPaise <= 0 || floorPaise > listPricePaise) {
      return {
        statusCode: 400,
        body: { error: 'floorPaise must be a positive integer <= listPricePaise' },
      };
    }

    const shopColdChainApproved = rawColdChain === 'true';
    const requestKey = `listPricePaise=${String(listPricePaise)}&category=${category}&dateType=${rawDateType}&expiryDate=${expiryDate}&floorPaise=${String(floorPaise)}&coldChain=${String(shopColdChainApproved)}`;

    return this.redeemPaymentAndExecute({
      endpoint: '/quote',
      requestKey,
      requestUrl: input.requestUrl,
      description: `ShelfLife deterministic pricing schedule and safety quote (${category}, ${rawDateType})`,
      headers: input.headers,
      computeResponse: () => {
        const nowMs = this.nowFn();
        const expiryAtMs = parseIstExpiryDateMs(expiryDate);
        const margins = getShelfMargins(rawDateType, this.policyConfig);
        const delistAtMs = expiryAtMs - margins.delistBeforeExpiryMs;
        const pickupDeadlineMs = expiryAtMs - margins.minHandoffWindowMs;

        const policyVerdict = evaluateListingPolicy(
          {
            shopStatus: 'active',
            shopColdChainApproved,
            category,
            dateType: rawDateType,
            expiryDate,
            nowMs,
            listPricePaise,
            pricePaise: listPricePaise,
            floorPaise,
            availableQty: 1,
          },
          this.policyConfig,
        );

        const clearanceWindowMs = Math.max(1, delistAtMs - nowMs);
        const markdownSchedule = [0, 25, 50, 75, 100].map((progressPct) => {
          const sampleNowMs = nowMs + Math.floor((clearanceWindowMs * progressPct) / 100);
          return {
            progressPct,
            atIst: formatIstIso(sampleNowMs),
            pricePaise: computePricePaise(
              { startDiscountBps: 1000, steepness: 100, floorPaise },
              {
                listPricePaise,
                clearanceWindowMs,
                delistAtMs,
                nowMs: sampleNowMs,
              },
            ),
          };
        });

        const result: QuoteOutput = {
          listPricePaise,
          floorPaise,
          category,
          dateType: rawDateType,
          expiryDate,
          expiryAtIst: formatIstIso(expiryAtMs),
          delistAtIst: formatIstIso(delistAtMs),
          pickupDeadlineIst: formatIstIso(pickupDeadlineMs),
          policyVerdict,
          markdownSchedule,
        };
        return { ...result };
      },
    });
  }

  private async pollMirrorTransaction(transactionId: string): Promise<MirrorTransaction[]> {
    const mirrorId = toMirrorTransactionId(transactionId);
    for (let attempt = 1; attempt <= this.mirrorPollAttempts; attempt += 1) {
      const txs = await this.mirrorNode.fetchTransactionById(mirrorId);
      if (txs.some((t) => t.result === 'SUCCESS')) {
        return txs;
      }
      if (attempt < this.mirrorPollAttempts && this.mirrorPollIntervalMs > 0) {
        await this.sleepFn(this.mirrorPollIntervalMs);
      }
    }
    return [];
  }

  async getActivePriceTinybars(): Promise<bigint> {
    const res = await this.readPool.query<{ quote_price_tinybars: string | null }>(
      `SELECT quote_price_tinybars::text FROM market_agent_state WHERE id = 'default'`,
    );
    const raw = res.rows[0]?.quote_price_tinybars;
    if (raw) {
      const parsed = BigInt(raw);
      if (parsed > 0n) return parsed;
    }
    return this.priceTinybars;
  }

  private build402Result(
    params: {
      requestUrl: string;
      description: string;
    },
    errorMessage: string,
    reason?: string,
    activePriceTinybars = this.priceTinybars,
  ): X402EndpointResult {
    const { paymentRequired, encodedHeader } = buildX402PaymentRequired({
      resourceUrl: params.requestUrl,
      description: params.description,
      priceUsdcUnits: this.priceUsdcUnits,
      priceTinybars: activePriceTinybars,
      payToAccountId: this.marketAccountId,
      usdcTokenId: this.usdcTokenId,
      feePayerAccountId: this.blockyFeePayer,
      facilitatorUrl: this.facilitatorUrl,
    });
    return {
      statusCode: 402,
      headers: {
        'PAYMENT-REQUIRED': encodedHeader,
        'Cache-Control': 'no-store',
      },
      body: {
        error: errorMessage,
        ...(reason ? { reason } : {}),
        x402Version: 2,
        paymentRequired,
      },
    };
  }

  private async withProofLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.proofLocks.get(lockKey) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(
      () => gate,
      () => gate,
    );
    this.proofLocks.set(lockKey, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.proofLocks.get(lockKey) === tail) {
        this.proofLocks.delete(lockKey);
      }
    }
  }

  private async withProofLocks<T>(lockKeys: string[], fn: () => Promise<T>): Promise<T> {
    const runAt = (index: number): Promise<T> => {
      const key = lockKeys[index];
      if (!key) return fn();
      return this.withProofLock(key, () => runAt(index + 1));
    };
    return runAt(0);
  }

  private async lookupStoredProof(
    txId: string | undefined,
    endpoint: string,
    idempotencyKey: string | undefined,
  ): Promise<{ byTx: StoredProofRow | null; byIdemp: StoredProofRow | null }> {
    let byTx: StoredProofRow | null = null;
    if (txId) {
      const res = await this.readPool.query<StoredProofRow>(
        `SELECT tx_id, endpoint, request_key, response_status, response_body, response_headers,
                settlement_tx_id, idempotency_key
           FROM x402_payment_proofs
          WHERE tx_id = $1`,
        [txId],
      );
      byTx = res.rows[0] ?? null;
    }

    let byIdemp: StoredProofRow | null = null;
    if (idempotencyKey) {
      const res = await this.readPool.query<StoredProofRow>(
        `SELECT tx_id, endpoint, request_key, response_status, response_body, response_headers,
                settlement_tx_id, idempotency_key
           FROM x402_payment_proofs
          WHERE endpoint = $1 AND idempotency_key = $2`,
        [endpoint, idempotencyKey],
      );
      byIdemp = res.rows[0] ?? null;
    }

    return { byTx, byIdemp };
  }

  private resolveStoredReplay(
    found: { byTx: StoredProofRow | null; byIdemp: StoredProofRow | null },
    params: {
      endpoint: '/forecast' | '/quote';
      requestKey: string;
      requestUrl: string;
      description: string;
    },
  ): X402EndpointResult | null {
    const { byTx, byIdemp } = found;
    if (byTx) {
      if (byTx.endpoint !== params.endpoint || byTx.request_key !== params.requestKey) {
        return {
          statusCode: 409,
          body: {
            error: 'Payment proof has already been redeemed for different request parameters',
            reason: 'reused_proof',
            endpoint: byTx.endpoint,
            transaction: byTx.settlement_tx_id ?? byTx.tx_id,
          },
        };
      }
      if (byTx.response_status === 200 && byTx.response_body !== null) {
        return {
          statusCode: 200,
          headers: byTx.response_headers ?? undefined,
          body: byTx.response_body,
        };
      }
      return this.build402Result(params, 'Payment proof has already been redeemed', 'reused_proof');
    }

    if (byIdemp) {
      if (byIdemp.request_key !== params.requestKey) {
        return {
          statusCode: 409,
          body: {
            error: 'Idempotency key has already been used for different request parameters',
            reason: 'idempotency_key_conflict',
            endpoint: byIdemp.endpoint,
            transaction: byIdemp.settlement_tx_id ?? byIdemp.tx_id,
          },
        };
      }
      if (byIdemp.response_status === 200 && byIdemp.response_body !== null) {
        return {
          statusCode: 200,
          headers: byIdemp.response_headers ?? undefined,
          body: byIdemp.response_body,
        };
      }
      return this.build402Result(params, 'Payment proof has already been redeemed', 'reused_proof');
    }

    return null;
  }

  private async redeemPaymentAndExecute(params: {
    endpoint: '/forecast' | '/quote';
    requestKey: string;
    requestUrl: string;
    description: string;
    headers: Record<string, string | string[] | undefined>;
    computeResponse: () => Record<string, unknown>;
  }): Promise<X402EndpointResult> {
    const activePriceTinybars = await this.getActivePriceTinybars();
    const headerIdempKey = headerLookup(params.headers, 'idempotency-key');
    const paymentSigHeader =
      headerLookup(params.headers, 'payment-signature') ??
      headerLookup(params.headers, 'x-payment');
    const directTxIdHeader = headerLookup(params.headers, 'x-hedera-txid');

    if (!paymentSigHeader && !directTxIdHeader) {
      if (headerIdempKey) {
        const replay = await this.withProofLock(
          `idemp:${params.endpoint}:${headerIdempKey}`,
          async () =>
            this.resolveStoredReplay(
              await this.lookupStoredProof(undefined, params.endpoint, headerIdempKey),
              params,
            ),
        );
        if (replay) return replay;
      }
      return this.build402Result(params, 'Payment Required', undefined, activePriceTinybars);
    }

    let decodedPayload: PaymentPayload | null = null;
    let candidateTxId: string | undefined = directTxIdHeader;
    let expectedAsset: 'USDC' | 'HBAR' | undefined;
    let clientIdempotencyKey = headerIdempKey;

    if (paymentSigHeader) {
      try {
        decodedPayload = decodePaymentSignatureHeader(paymentSigHeader);
      } catch {
        return this.build402Result(
          params,
          'Invalid PAYMENT-SIGNATURE header',
          'invalid_payment_header',
        );
      }

      const paymentIdCheck = extractPaymentIdentifierId(decodedPayload);
      if (!paymentIdCheck.ok) {
        return {
          statusCode: 400,
          body: { error: paymentIdCheck.error, reason: 'invalid_payment_identifier' },
        };
      }
      if (headerIdempKey && paymentIdCheck.id && headerIdempKey !== paymentIdCheck.id) {
        return {
          statusCode: 400,
          body: {
            error: 'Conflicting Idempotency-Key header and payment-identifier extension id',
            reason: 'conflicting_idempotency_key',
          },
        };
      }
      clientIdempotencyKey = paymentIdCheck.id ?? headerIdempKey;

      const acceptedAsset = decodedPayload.accepted.asset;
      if (acceptedAsset === HBAR_ASSET_ID || acceptedAsset.toUpperCase() === 'HBAR') {
        expectedAsset = 'HBAR';
      } else if (acceptedAsset === this.usdcTokenId) {
        expectedAsset = 'USDC';
      } else if (acceptedAsset) {
        return this.build402Result(
          params,
          `Unsupported payment asset "${acceptedAsset}"`,
          'unsupported_asset',
        );
      }

      const rawTxB64 = decodedPayload.payload['transaction'];
      const directTx = decodedPayload.payload['transactionId'];
      if (typeof directTx === 'string' && directTx.trim()) {
        candidateTxId = directTx.trim();
      } else if (typeof rawTxB64 === 'string' && rawTxB64.trim()) {
        try {
          const tx = Transaction.fromBytes(Buffer.from(rawTxB64, 'base64'));
          if (!(tx instanceof TransferTransaction)) {
            return this.build402Result(
              params,
              'Payment transaction must be a Hedera TransferTransaction',
              'invalid_payment_tx',
            );
          }
          candidateTxId = tx.transactionId?.toString();

          if (!expectedAsset) {
            expectedAsset =
              tx.tokenTransfers.size === 0 && tx.hbarTransfers.size > 0 ? 'HBAR' : 'USDC';
          }

          if (expectedAsset === 'HBAR') {
            let creditTinybars = 0n;
            for (const [acct, amt] of tx.hbarTransfers) {
              if (acct.toString() === this.marketAccountId) {
                creditTinybars += BigInt(amt.toTinybars().toString());
              }
            }
            if (creditTinybars < activePriceTinybars) {
              return this.build402Result(
                params,
                `Underpaid proof: transaction transfers ${creditTinybars.toString()} tinybars, require ${activePriceTinybars.toString()}`,
                'underpaid_proof',
                activePriceTinybars,
              );
            }
          } else {
            const expectedTokenKey = Array.from(tx.tokenTransfers.keys()).find(
              (tid) => tid.toString() === this.usdcTokenId,
            );
            const accountMap = expectedTokenKey
              ? tx.tokenTransfers.get(expectedTokenKey)
              : undefined;
            let creditTotal = 0n;
            if (accountMap) {
              for (const [acct, amt] of accountMap) {
                if (acct.toString() === this.marketAccountId) {
                  creditTotal += BigInt(amt.toString());
                }
              }
            }
            if (creditTotal < this.priceUsdcUnits) {
              return this.build402Result(
                params,
                `Underpaid proof: transaction transfers ${creditTotal.toString()} USDC units, require ${this.priceUsdcUnits.toString()}`,
                'underpaid_proof',
              );
            }
          }
        } catch {
          return this.build402Result(
            params,
            'Malformed Hedera payment transaction bytes',
            'invalid_payment_tx',
          );
        }
      }
    }

    if (!candidateTxId) {
      return this.build402Result(params, 'Missing Hedera payment transaction proof');
    }

    const preNormalizedTxId = toMirrorTransactionId(candidateTxId);
    const lockKeys = [
      `tx:${preNormalizedTxId}`,
      ...(clientIdempotencyKey ? [`idemp:${params.endpoint}:${clientIdempotencyKey}`] : []),
    ];

    return this.withProofLocks(lockKeys, async () => {
      // Check stored replay BEFORE invoking facilitator /settle so retries & concurrent duplicates settle once
      const existingReplay = this.resolveStoredReplay(
        await this.lookupStoredProof(preNormalizedTxId, params.endpoint, clientIdempotencyKey),
        params,
      );
      if (existingReplay) {
        return existingReplay;
      }

      // If caller submitted a partially-signed x402 v2 payload (no direct txId header), settle via facilitator first
      let settledTxId = preNormalizedTxId;
      if (decodedPayload && typeof decodedPayload.payload['transaction'] === 'string') {
        const { paymentRequired } = buildX402PaymentRequired({
          resourceUrl: params.requestUrl,
          description: params.description,
          priceUsdcUnits: this.priceUsdcUnits,
          priceTinybars: activePriceTinybars,
          payToAccountId: this.marketAccountId,
          usdcTokenId: this.usdcTokenId,
          feePayerAccountId: this.blockyFeePayer,
          facilitatorUrl: this.facilitatorUrl,
        });
        const requirements =
          expectedAsset === 'HBAR'
            ? paymentRequired.accepts.find((a) => a.asset === HBAR_ASSET_ID)
            : paymentRequired.accepts.find((a) => a.asset === this.usdcTokenId);
        if (!requirements) {
          return this.build402Result(params, 'Server payment requirements missing');
        }
        const verified = await this.facilitator.verify(decodedPayload, requirements);
        if (!verified.isValid) {
          return this.build402Result(
            params,
            verified.invalidMessage ?? 'Facilitator verification failed',
            verified.invalidReason ?? 'facilitator_verify_failed',
          );
        }
        const settled = await this.facilitator.settle(decodedPayload, requirements);
        if (!settled.success) {
          return this.build402Result(
            params,
            settled.errorMessage ?? 'Facilitator settlement failed',
            settled.errorReason ?? 'facilitator_settle_failed',
          );
        }
        if (settled.transaction) {
          settledTxId = toMirrorTransactionId(settled.transaction);
        }
      }

      // Independently verify settled payment on Hedera Mirror Node before returning data (§4.8)
      const mirrorTxs = await this.pollMirrorTransaction(settledTxId);
      const mirrorCheck = verifyMirrorPaymentTransfer(mirrorTxs, {
        payToAccountId: this.marketAccountId,
        feePayerAccountId: this.blockyFeePayer,
        usdcTokenId: this.usdcTokenId,
        priceUsdcUnits: this.priceUsdcUnits,
        priceTinybars: activePriceTinybars,
        expectedAsset,
      });
      if (!mirrorCheck.ok) {
        return this.build402Result(
          params,
          mirrorCheck.reason,
          mirrorCheck.reason.startsWith('Underpaid') ? 'underpaid_proof' : 'mirror_unverified',
          activePriceTinybars,
        );
      }

      const payload = params.computeResponse();
      const encodedReceipt = encodePaymentResponseHeader({
        success: true,
        transaction: settledTxId,
        network: HEDERA_TESTNET_CAIP2,
        payer: mirrorCheck.payerAccount,
      });
      const responseHeaders: Record<string, string> = {
        'PAYMENT-RESPONSE': encodedReceipt,
      };
      const isInternal = this.ourAccounts.has(mirrorCheck.payerAccount);
      const ts = new Date(this.nowFn()).toISOString();

      try {
        await withOutboxTransaction(this.writePool, async ({ client, enqueueOutbox }) => {
          await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [settledTxId]);
          const dup = await client.query<{ tx_id: string }>(
            'SELECT tx_id FROM x402_payment_proofs WHERE tx_id = $1',
            [settledTxId],
          );
          if (dup.rows[0]) {
            throw new Error('REUSED_PROOF');
          }
          await client.query(
            `INSERT INTO x402_payment_proofs (
               tx_id, endpoint, request_key, payer_account, asset, amount_base_units, is_internal,
               response_status, response_body, response_headers, settlement_tx_id, idempotency_key
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12)`,
            [
              settledTxId,
              params.endpoint,
              params.requestKey,
              mirrorCheck.payerAccount,
              mirrorCheck.asset,
              mirrorCheck.paidAmount.toString(),
              isInternal,
              200,
              JSON.stringify(payload),
              JSON.stringify(responseHeaders),
              settledTxId,
              clientIdempotencyKey ?? null,
            ],
          );
          enqueueOutbox({
            event: 'forecast_call_paid',
            hcsTopic: 'forecast-calls',
            payload: {
              v: 1,
              type: 'forecast_call',
              event: 'forecast_call_paid',
              endpoint: params.endpoint,
              txId: settledTxId,
              payerAccount: mirrorCheck.payerAccount,
              isInternal,
              internal: isInternal,
              asset: mirrorCheck.asset,
              amount: mirrorCheck.paidAmount.toString(),
              requestKey: params.requestKey,
              ts,
            },
          });
        });
      } catch (err) {
        if (err instanceof Error && err.message === 'REUSED_PROOF') {
          const raceReplay = this.resolveStoredReplay(
            await this.lookupStoredProof(settledTxId, params.endpoint, clientIdempotencyKey),
            params,
          );
          if (raceReplay) return raceReplay;
          return this.build402Result(
            params,
            'Payment proof has already been redeemed',
            'reused_proof',
          );
        }
        throw err;
      }

      return {
        statusCode: 200,
        headers: responseHeaders,
        body: payload,
      };
    });
  }
}
