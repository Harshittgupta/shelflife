import { parseInrPerUsdMicros } from './signer.js';

export const DEFAULT_TESTNET_MIRROR_NODE_URL = 'https://testnet.mirrornode.hedera.com';

export const TINYBARS_PER_HBAR = 100_000_000n;

export interface MirrorTopicMessage {
  consensus_timestamp: string;
  message: string;
  sequence_number: number;
  topic_id: string;
  running_hash?: string;
}

export interface DecodedTopicMessage extends MirrorTopicMessage {
  text: string;
  json: Record<string, unknown> | null;
}

export interface MirrorTransaction {
  transaction_id: string;
  consensus_timestamp: string;
  result: string;
  name: string;
  transfers?: Array<{ account: string; amount: number }>;
  token_transfers?: Array<{ token_id: string; account: string; amount: number }>;
}

export interface MirrorExchangeRate {
  current_rate: {
    cent_equivalent: number;
    hbar_equivalent: number;
    expiration_time: number;
  };
  next_rate: {
    cent_equivalent: number;
    hbar_equivalent: number;
    expiration_time: number;
  };
  timestamp: string;
}

export interface MirrorAccountBalance {
  account: string;
  balance: number;
  tokens: Array<{ token_id: string; balance: number }>;
}

export type FetchLike = typeof fetch;

/** Convert SDK TransactionId (`0.0.100@1700.1`) to Mirror Node hyphenated format (`0.0.100-1700-1`). */
export function toMirrorTransactionId(transactionId: string): string {
  const trimmed = transactionId.trim();
  const atIdx = trimmed.indexOf('@');
  if (atIdx === -1) return trimmed;
  const payer = trimmed.slice(0, atIdx);
  const rest = trimmed.slice(atIdx + 1).replace('.', '-');
  return `${payer}-${rest}`;
}

export const USDC_BASE_UNITS_PER_USD = 1_000_000n;

export interface UsdLedgerEstimate {
  isEstimate: true;
  usdcAssumedUsd: string;
  hbarPriceUsd: string;
  rateTimestamp: string;
  outsideRevenueMicroUsd: bigint;
  costsMicroUsd: bigint;
  netMicroUsd: bigint;
  outsideRevenueUsd: string;
  costsUsd: string;
  netUsd: string;
  demoOperatingRevenueUsd: string;
  demoOperatingCostsUsd: string;
  demoOperatingNetUsd: string;
  revenuePerPaidCallUsd: string | null;
  operatingCostPerPaidCallUsd: string | null;
}

/**
 * Convert signed integer tinybars to micro-USD (`1 USD = 1_000_000 microUsd`) using the
 * Mirror Node `/api/v1/network/exchangerate` ratio (`1 HBAR = cent_equivalent / hbar_equivalent` USD cents).
 */
export function tinybarsToMicroUsd(tinybars: bigint, rate: MirrorExchangeRate): bigint {
  const { cent_equivalent: centEq, hbar_equivalent: hbarEq } = rate.current_rate;
  if (centEq <= 0 || hbarEq <= 0) {
    throw new Error('Invalid Mirror Node exchange rate');
  }
  const negative = tinybars < 0n;
  const abs = negative ? -tinybars : tinybars;
  const denom = TINYBARS_PER_HBAR * BigInt(hbarEq);
  const micro = (abs * BigInt(centEq) * 10_000n + denom / 2n) / denom;
  return negative ? -micro : micro;
}

/** Format signed integer micro-USD (`1_000_000 = $1.00`) to a dollar string like `$0.16` or `-$0.50`. */
export function formatMicroUsd(microUsd: bigint, decimals = 2): string {
  const negative = microUsd < 0n;
  const abs = negative ? -microUsd : microUsd;
  const divisor = 10n ** BigInt(6 - decimals);
  const rounded = (abs + divisor / 2n) / divisor;
  const scale = 10n ** BigInt(decimals);
  const whole = rounded / scale;
  const frac = (rounded % scale).toString().padStart(decimals, '0');
  return `${negative ? '-' : ''}$${whole.toString()}.${frac}`;
}

/** Convert an HBAR + USDC base-unit asset map to signed integer micro-USD. */
export function sumAssetsToMicroUsd(
  byAsset: Record<string, bigint>,
  rate: MirrorExchangeRate,
): bigint {
  const hbarMicro = tinybarsToMicroUsd(byAsset['HBAR'] ?? 0n, rate);
  const usdcMicro = byAsset['USDC'] ?? 0n; // 1 USDC = 1_000_000 base units = $1.00
  return hbarMicro + usdcMicro;
}

/** Compute estimated USD ledger summaries and per-call unit economics (USDC = $1, HBAR via Mirror Node rate). */
export function computeLedgerUsdEstimate(params: {
  revenueByAsset: Record<string, bigint>;
  costsByAsset: Record<string, bigint>;
  demoRevenueByAsset?: Record<string, bigint> | undefined;
  demoOperatingCostsByAsset?: Record<string, bigint> | undefined;
  demoPaidCallsCount?: number | undefined;
  rate: MirrorExchangeRate;
}): UsdLedgerEstimate {
  const outsideRevenueMicroUsd = sumAssetsToMicroUsd(params.revenueByAsset, params.rate);
  const costsMicroUsd = sumAssetsToMicroUsd(params.costsByAsset, params.rate);
  const netMicroUsd = outsideRevenueMicroUsd - costsMicroUsd;

  const demoRevMicro = sumAssetsToMicroUsd(
    params.demoRevenueByAsset ?? params.revenueByAsset,
    params.rate,
  );
  const demoOpCostMicro = sumAssetsToMicroUsd(
    params.demoOperatingCostsByAsset ?? params.costsByAsset,
    params.rate,
  );
  const demoNetMicro = demoRevMicro - demoOpCostMicro;

  const paidCalls = params.demoPaidCallsCount ?? 0;
  const revenuePerPaidCallUsd =
    paidCalls > 0 ? formatMicroUsd(demoRevMicro / BigInt(paidCalls), 3) : null;
  const operatingCostPerPaidCallUsd =
    paidCalls > 0 ? formatMicroUsd(demoOpCostMicro / BigInt(paidCalls), 3) : null;

  const oneHbarMicro = tinybarsToMicroUsd(TINYBARS_PER_HBAR, params.rate);
  const hbarWhole = oneHbarMicro / 1_000_000n;
  const hbarFrac = (oneHbarMicro % 1_000_000n).toString().padStart(6, '0').slice(0, 4);

  return {
    isEstimate: true,
    usdcAssumedUsd: '1.00',
    hbarPriceUsd: `${hbarWhole.toString()}.${hbarFrac}`,
    rateTimestamp: params.rate.timestamp,
    outsideRevenueMicroUsd,
    costsMicroUsd,
    netMicroUsd,
    outsideRevenueUsd: formatMicroUsd(outsideRevenueMicroUsd),
    costsUsd: formatMicroUsd(costsMicroUsd),
    netUsd: formatMicroUsd(netMicroUsd),
    demoOperatingRevenueUsd: formatMicroUsd(demoRevMicro),
    demoOperatingCostsUsd: formatMicroUsd(demoOpCostMicro),
    demoOperatingNetUsd: formatMicroUsd(demoNetMicro),
    revenuePerPaidCallUsd,
    operatingCostPerPaidCallUsd,
  };
}

/**
 * Convert positive USD cents (e.g. `5` for $0.05) to integer tinybars using Mirror Node
 * `/api/v1/network/exchangerate` (`1 HBAR = cent_equivalent / hbar_equivalent` USD cents).
 */
export function usdCentsToTinybars(usdCents: number, rate: MirrorExchangeRate): bigint {
  const { cent_equivalent: centEq, hbar_equivalent: hbarEq } = rate.current_rate;
  if (!Number.isFinite(usdCents) || usdCents <= 0 || centEq <= 0 || hbarEq <= 0) {
    throw new Error('Invalid USD cents or Mirror Node exchange rate');
  }
  return BigInt(Math.round((usdCents * Number(TINYBARS_PER_HBAR) * hbarEq) / centEq));
}

/**
 * Convert an integer INR order total in paise to Hedera tinybars using the order's `INR_PER_USD`
 * and live Mirror Node `/api/v1/network/exchangerate` (`cent_equivalent / hbar_equivalent`, pure BigInt).
 */
export function paiseToTinybars(
  orderTotalPaise: number,
  inrPerUsd: string | number,
  rate: MirrorExchangeRate,
): bigint {
  if (!Number.isSafeInteger(orderTotalPaise) || orderTotalPaise <= 0) {
    throw new Error(`Invalid orderTotalPaise "${String(orderTotalPaise)}"`);
  }
  const { cent_equivalent: centEq, hbar_equivalent: hbarEq } = rate.current_rate;
  if (
    !Number.isSafeInteger(centEq) ||
    centEq <= 0 ||
    !Number.isSafeInteger(hbarEq) ||
    hbarEq <= 0
  ) {
    throw new Error('Invalid Mirror Node exchange rate');
  }
  const inrPerUsdMicros = parseInrPerUsdMicros(inrPerUsd);
  const numerator = BigInt(orderTotalPaise) * 1_000_000n * TINYBARS_PER_HBAR * BigInt(hbarEq);
  const denominator = inrPerUsdMicros * BigInt(centEq);
  const rounded = (numerator + denominator / 2n) / denominator;
  return rounded > 0n ? rounded : 1n;
}

function decodeBase64Utf8(b64: string): string {
  return Buffer.from(b64, 'base64').toString('utf8');
}

function tryParseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Hedera Mirror Node REST client with pagination for topic messages and transactions (§4.7, §4.8). */
export class MirrorNodeClient {
  readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;

  constructor(baseUrl = DEFAULT_TESTNET_MIRROR_NODE_URL, fetchImpl: FetchLike = fetch) {
    const cleaned = baseUrl.trim().replace(/\/+$/, '');
    this.baseUrl = cleaned || DEFAULT_TESTNET_MIRROR_NODE_URL;
    this.fetchImpl = fetchImpl;
  }

  private async getJson<T>(pathOrUrl: string): Promise<T> {
    const url = pathOrUrl.startsWith('http')
      ? pathOrUrl
      : `${this.baseUrl}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;
    const res = await this.fetchImpl(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) {
      throw new Error(`Mirror Node HTTP ${String(res.status)} for ${url}`);
    }
    return (await res.json()) as T;
  }

  /** Fetch topic messages across paginated Mirror Node responses (`links.next`). */
  async fetchTopicMessages(
    topicId: string,
    opts?: {
      limit?: number | undefined;
      order?: 'asc' | 'desc' | undefined;
      sequenceGt?: number | undefined;
      maxPages?: number | undefined;
    },
  ): Promise<DecodedTopicMessage[]> {
    const params = new URLSearchParams();
    if (opts?.limit !== undefined) params.set('limit', String(opts.limit));
    if (opts?.order !== undefined) params.set('order', opts.order);
    if (opts?.sequenceGt !== undefined)
      params.set('sequencenumber', `gt:${String(opts.sequenceGt)}`);

    const qs = params.toString();
    let nextPath: string | null =
      `/api/v1/topics/${encodeURIComponent(topicId)}/messages${qs ? `?${qs}` : ''}`;
    const maxPages = opts?.maxPages ?? 20;
    const all: DecodedTopicMessage[] = [];

    for (let page = 0; page < maxPages && nextPath !== null; page += 1) {
      const data: {
        messages?: MirrorTopicMessage[];
        links?: { next?: string | null };
      } = await this.getJson(nextPath);

      for (const msg of data.messages ?? []) {
        const text = decodeBase64Utf8(msg.message);
        all.push({
          ...msg,
          text,
          json: tryParseJsonObject(text),
        });
      }
      nextPath = data.links?.next ?? null;
    }

    return all;
  }

  /** Fetch account transactions across paginated Mirror Node responses (`links.next`). */
  async fetchAccountTransactions(
    accountId: string,
    opts?: {
      limit?: number | undefined;
      order?: 'asc' | 'desc' | undefined;
      timestampGte?: string | undefined;
      maxPages?: number | undefined;
    },
  ): Promise<MirrorTransaction[]> {
    const params = new URLSearchParams({ 'account.id': accountId });
    if (opts?.limit !== undefined) params.set('limit', String(opts.limit));
    if (opts?.order !== undefined) params.set('order', opts.order);
    if (opts?.timestampGte !== undefined) params.set('timestamp', `gte:${opts.timestampGte}`);

    let nextPath: string | null = `/api/v1/transactions?${params.toString()}`;
    const maxPages = opts?.maxPages ?? 20;
    const all: MirrorTransaction[] = [];

    for (let page = 0; page < maxPages && nextPath !== null; page += 1) {
      const data: {
        transactions?: MirrorTransaction[];
        links?: { next?: string | null };
      } = await this.getJson(nextPath);

      all.push(...(data.transactions ?? []));
      nextPath = data.links?.next ?? null;
    }

    return all;
  }

  /**
   * Fetch a transaction by ID (accepts SDK `@` or Mirror hyphenated format).
   * Returns `[]` when Mirror Node responds 404 (not found / never reached consensus).
   */
  async fetchTransactionById(transactionId: string): Promise<MirrorTransaction[]> {
    const normalizedId = toMirrorTransactionId(transactionId);
    const url = `${this.baseUrl}/api/v1/transactions/${encodeURIComponent(normalizedId)}`;
    const res = await this.fetchImpl(url, { headers: { Accept: 'application/json' } });
    if (res.status === 404) {
      return [];
    }
    if (!res.ok) {
      throw new Error(`Mirror Node HTTP ${String(res.status)} for ${url}`);
    }
    const data = (await res.json()) as { transactions?: MirrorTransaction[] };
    return data.transactions ?? [];
  }

  /** Fetch HBAR and HTS token balances for an account (`/api/v1/balances?account.id=...`). */
  async fetchAccountBalance(accountId: string): Promise<MirrorAccountBalance | null> {
    const data = await this.getJson<{ balances?: MirrorAccountBalance[] }>(
      `/api/v1/balances?account.id=${encodeURIComponent(accountId)}`,
    );
    return data.balances?.[0] ?? null;
  }

  /** Fetch current and next network HBAR/USD exchange rates (`/api/v1/network/exchangerate`). */
  async fetchNetworkExchangeRate(): Promise<MirrorExchangeRate> {
    return this.getJson<MirrorExchangeRate>('/api/v1/network/exchangerate');
  }
}
