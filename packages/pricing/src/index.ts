export const BPS_DENOMINATOR = 10_000;

export interface PricingParams {
  /** Initial discount in basis points [0..10_000] at start of clearance window. */
  startDiscountBps: number;
  /** Positive integer curve steepness (100 = 1.00x linear; >100 discounts faster). */
  steepness: number;
  /** Minimum price floor in integer paise. */
  floorPaise: number;
}

export interface PricingBounds {
  minStartDiscountBps: number;
  maxStartDiscountBps: number;
  minSteepness: number;
  maxSteepness: number;
  shopMinFloorPaise: number;
}

export interface PricingContext {
  listPricePaise: number;
  clearanceWindowMs: number;
  /** Timestamp when listing must delist (expiry minus delist margin). */
  delistAtMs: number;
  nowMs: number;
}

export type ProposalMode = 'clamp' | 'reject';

export type ProposalResult =
  | { status: 'accepted'; params: PricingParams; reasons: [] }
  | { status: 'clamped'; params: PricingParams; reasons: string[] }
  | { status: 'rejected'; params: null; reasons: string[] };

export interface SellThroughSample {
  listedQty: number;
  soldQty: number;
}

export interface SellThroughFeedbackResult {
  steepness: number;
  usedFallback: boolean;
  reason: string;
  sellThroughBps: number | null;
  sampleCount: number;
}

function assertPosSafeInt(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
}

function assertNonNegSafeInt(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`);
  }
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Validate shop pricing configuration against list price (§4.4, §4.5). */
export function validateShopPricingConfig(
  shopMinFloorPaise: number,
  listPricePaise: number,
): string | null {
  if (!Number.isSafeInteger(shopMinFloorPaise) || shopMinFloorPaise <= 0) {
    return 'shopMinFloorPaise must be a positive safe integer';
  }
  if (!Number.isSafeInteger(listPricePaise) || listPricePaise <= 0) {
    return 'listPricePaise must be a positive safe integer';
  }
  if (shopMinFloorPaise > listPricePaise) {
    return `shopMinFloorPaise ${String(shopMinFloorPaise)} cannot exceed listPricePaise ${String(listPricePaise)}`;
  }
  return null;
}

/**
 * Deterministic monotonic pricing curve (§4.5):
 *   price(t) = max(floor, list_price * discount(t))
 * Uses pure integer / BigInt math with zero floating-point money.
 */
export function computePricePaise(params: PricingParams, ctx: PricingContext): number {
  assertPosSafeInt(ctx.listPricePaise, 'listPricePaise');
  assertPosSafeInt(ctx.clearanceWindowMs, 'clearanceWindowMs');
  assertNonNegSafeInt(ctx.delistAtMs, 'delistAtMs');
  assertNonNegSafeInt(ctx.nowMs, 'nowMs');
  assertPosSafeInt(params.floorPaise, 'floorPaise');
  assertPosSafeInt(params.steepness, 'steepness');
  if (params.floorPaise > ctx.listPricePaise) {
    throw new RangeError('floorPaise cannot exceed listPricePaise');
  }
  if (
    !Number.isSafeInteger(params.startDiscountBps) ||
    params.startDiscountBps < 0 ||
    params.startDiscountBps > BPS_DENOMINATOR
  ) {
    throw new RangeError('startDiscountBps must be an integer in [0, 10000]');
  }

  const remainingMs = Math.max(0, Math.min(ctx.clearanceWindowMs, ctx.delistAtMs - ctx.nowMs));
  const elapsedMs = ctx.clearanceWindowMs - remainingMs;

  const num = BigInt(params.steepness) * BigInt(elapsedMs);
  const den = num + 100n * BigInt(remainingMs);
  const remainingBpsRange = BigInt(BPS_DENOMINATOR - params.startDiscountBps);

  const extraDiscountBps = den === 0n ? remainingBpsRange : (remainingBpsRange * num) / den;
  const totalDiscountBps = BigInt(params.startDiscountBps) + extraDiscountBps;
  const priceMultiplierBps = BigInt(BPS_DENOMINATOR) - totalDiscountBps;
  const discountedPaise =
    (BigInt(ctx.listPricePaise) * priceMultiplierBps) / BigInt(BPS_DENOMINATOR);

  const floorBig = BigInt(params.floorPaise);
  return Number(discountedPaise > floorBig ? discountedPaise : floorBig);
}

/** Validate, clamp, or reject shop-agent pricing parameter proposals against owner bounds (§4.5). */
export function evaluatePriceProposal(
  proposal: PricingParams,
  bounds: PricingBounds,
  mode: ProposalMode = 'clamp',
  listPricePaise?: number,
): ProposalResult {
  const reasons: string[] = [];

  if (
    !Number.isSafeInteger(bounds.minStartDiscountBps) ||
    !Number.isSafeInteger(bounds.maxStartDiscountBps) ||
    bounds.minStartDiscountBps < 0 ||
    bounds.maxStartDiscountBps > BPS_DENOMINATOR ||
    bounds.minStartDiscountBps > bounds.maxStartDiscountBps ||
    !Number.isSafeInteger(bounds.minSteepness) ||
    !Number.isSafeInteger(bounds.maxSteepness) ||
    bounds.minSteepness < 1 ||
    bounds.minSteepness > bounds.maxSteepness ||
    !Number.isSafeInteger(bounds.shopMinFloorPaise) ||
    bounds.shopMinFloorPaise < 1
  ) {
    return { status: 'rejected', params: null, reasons: ['Invalid pricing bounds'] };
  }

  if (listPricePaise !== undefined) {
    const configErr = validateShopPricingConfig(bounds.shopMinFloorPaise, listPricePaise);
    if (configErr !== null) {
      return { status: 'rejected', params: null, reasons: [configErr] };
    }
  }

  if (
    !Number.isSafeInteger(proposal.startDiscountBps) ||
    !Number.isSafeInteger(proposal.steepness) ||
    !Number.isSafeInteger(proposal.floorPaise) ||
    proposal.floorPaise < 1
  ) {
    return {
      status: 'rejected',
      params: null,
      reasons: ['Proposal parameters must be valid integers with positive floorPaise'],
    };
  }

  if (listPricePaise !== undefined && proposal.floorPaise > listPricePaise) {
    reasons.push(
      `floorPaise ${String(proposal.floorPaise)} exceeds listPricePaise ${String(listPricePaise)}`,
    );
  }

  if (
    proposal.startDiscountBps < bounds.minStartDiscountBps ||
    proposal.startDiscountBps > bounds.maxStartDiscountBps
  ) {
    reasons.push(
      `startDiscountBps ${String(proposal.startDiscountBps)} outside [${String(bounds.minStartDiscountBps)}, ${String(bounds.maxStartDiscountBps)}]`,
    );
  }
  if (proposal.steepness < bounds.minSteepness || proposal.steepness > bounds.maxSteepness) {
    reasons.push(
      `steepness ${String(proposal.steepness)} outside [${String(bounds.minSteepness)}, ${String(bounds.maxSteepness)}]`,
    );
  }
  if (proposal.floorPaise < bounds.shopMinFloorPaise) {
    reasons.push(
      `floorPaise ${String(proposal.floorPaise)} below shop minimum ${String(bounds.shopMinFloorPaise)}`,
    );
  }

  if (reasons.length === 0) {
    return { status: 'accepted', params: proposal, reasons: [] };
  }

  if (mode === 'reject') {
    return { status: 'rejected', params: null, reasons };
  }

  const clampedFloor = Math.max(proposal.floorPaise, bounds.shopMinFloorPaise);
  const boundedFloor =
    listPricePaise !== undefined ? Math.min(clampedFloor, listPricePaise) : clampedFloor;

  return {
    status: 'clamped',
    params: {
      startDiscountBps: clampInt(
        proposal.startDiscountBps,
        bounds.minStartDiscountBps,
        bounds.maxStartDiscountBps,
      ),
      steepness: clampInt(proposal.steepness, bounds.minSteepness, bounds.maxSteepness),
      floorPaise: boundedFloor,
    },
    reasons,
  };
}

/**
 * Adjust steepness deterministically from real sell-through history (§4.5).
 * Falls back to shop default with an explicit reason string when history is insufficient.
 */
export function adjustSteepnessFromSales(
  samples: readonly SellThroughSample[],
  shopDefaultSteepness: number,
  bounds: Pick<PricingBounds, 'minSteepness' | 'maxSteepness'>,
  minSamples = 5,
): SellThroughFeedbackResult {
  assertPosSafeInt(bounds.minSteepness, 'minSteepness');
  assertPosSafeInt(bounds.maxSteepness, 'maxSteepness');
  if (bounds.minSteepness > bounds.maxSteepness) {
    throw new RangeError('minSteepness cannot exceed maxSteepness');
  }
  assertPosSafeInt(shopDefaultSteepness, 'shopDefaultSteepness');
  assertPosSafeInt(minSamples, 'minSamples');

  const validSamples = samples.filter(
    (s) =>
      Number.isSafeInteger(s.listedQty) &&
      Number.isSafeInteger(s.soldQty) &&
      s.listedQty > 0 &&
      s.soldQty >= 0 &&
      s.soldQty <= s.listedQty,
  );

  const baseline = clampInt(shopDefaultSteepness, bounds.minSteepness, bounds.maxSteepness);

  if (validSamples.length < minSamples) {
    return {
      steepness: baseline,
      usedFallback: true,
      reason: `Insufficient real sales history (${String(validSamples.length)} < ${String(minSamples)}); using shop default steepness`,
      sellThroughBps: null,
      sampleCount: validSamples.length,
    };
  }

  let totalListed = 0n;
  let totalSold = 0n;
  for (const sample of validSamples) {
    totalListed += BigInt(sample.listedQty);
    totalSold += BigInt(sample.soldQty);
  }

  const sellThroughBps = Number((totalSold * BigInt(BPS_DENOMINATOR)) / totalListed);
  const span = bounds.maxSteepness - bounds.minSteepness;
  const step = Math.max(1, Math.floor(span / 4));

  if (sellThroughBps < 4_000) {
    return {
      steepness: clampInt(baseline + step, bounds.minSteepness, bounds.maxSteepness),
      usedFallback: false,
      reason: `Low sell-through (${String(sellThroughBps)} bps); increased steepness`,
      sellThroughBps,
      sampleCount: validSamples.length,
    };
  }

  if (sellThroughBps > 8_000) {
    return {
      steepness: clampInt(baseline - step, bounds.minSteepness, bounds.maxSteepness),
      usedFallback: false,
      reason: `High sell-through (${String(sellThroughBps)} bps); reduced steepness to preserve margin`,
      sellThroughBps,
      sampleCount: validSamples.length,
    };
  }

  return {
    steepness: baseline,
    usedFallback: false,
    reason: `Healthy sell-through (${String(sellThroughBps)} bps); kept shop default steepness`,
    sellThroughBps,
    sampleCount: validSamples.length,
  };
}
