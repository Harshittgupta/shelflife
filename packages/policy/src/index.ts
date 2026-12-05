export type DateType = 'use_by' | 'best_before';
export type ShopStatus = 'pending' | 'active' | 'suspended';

export interface PolicyConfig {
  /** Delist cutoff before expiry for `use_by` batches (ms). */
  useByDelistBeforeExpiryMs: number;
  /** Minimum remaining handoff window before expiry for `use_by` batches (ms). */
  useByMinHandoffWindowMs: number;
  /** Delist cutoff before expiry for `best_before` batches (ms). */
  bestBeforeDelistBeforeExpiryMs: number;
  /** Minimum remaining handoff window before expiry for `best_before` batches (ms). */
  bestBeforeMinHandoffWindowMs: number;
  /** Categories requiring explicit shop cold-chain approval (§8). */
  coldChainCategories: readonly string[];
  /** Globally excluded categories (§4.4). */
  excludedCategories: readonly string[];
  /** Optional per-order maximum total in paise (§4.14 PER_ORDER_MAX_PAISE). */
  perOrderMaxPaise?: number | undefined;
}

export const HOUR_MS = 60 * 60 * 1000;

export const DEFAULT_POLICY_CONFIG: PolicyConfig = {
  useByDelistBeforeExpiryMs: 24 * HOUR_MS,
  useByMinHandoffWindowMs: 12 * HOUR_MS,
  bestBeforeDelistBeforeExpiryMs: 6 * HOUR_MS,
  bestBeforeMinHandoffWindowMs: 2 * HOUR_MS,
  coldChainCategories: ['dairy', 'meat'],
  excludedCategories: [],
};

export interface PolicyViolation {
  code:
  | 'INVALID_CONFIG'
  | 'INVALID_INPUT'
  | 'SHOP_NOT_ACTIVE'
  | 'CATEGORY_EXCLUDED'
  | 'COLD_CHAIN_NOT_APPROVED'
  | 'PAST_EXPIRY'
  | 'INSIDE_DELIST_WINDOW'
  | 'INSIDE_HANDOFF_WINDOW'
  | 'PRICE_BELOW_FLOOR'
  | 'INSUFFICIENT_STOCK'
  | 'ORDER_EXCEEDS_MAX'
  | 'BUYER_DAILY_CAP_EXCEEDED';
  message: string;
}

export type PolicyDecision =
  { allowed: true; reasons: [] } | { allowed: false; reasons: PolicyViolation[] };

export interface ListingPolicyInput {
  shopStatus: ShopStatus;
  shopColdChainApproved: boolean;
  shopExcludedCategories?: readonly string[] | undefined;
  category: string;
  dateType: DateType;
  expiryAtMs: number;
  nowMs: number;
  /** Optional explicit pickup deadline for a reservation/order. */
  pickupDeadlineMs?: number | undefined;
  pricePaise: number;
  floorPaise: number;
  availableQty: number;
}

export interface ClaimPolicyInput extends ListingPolicyInput {
  qty: number;
  buyerDailyCapPaise: number;
  buyerSpentTodayPaise: number;
}

function normalizeCategory(value: string): string {
  return value.trim().toLowerCase();
}

function isNonNegSafeInt(n: number): boolean {
  return Number.isSafeInteger(n) && n >= 0;
}

function isPosSafeInt(n: number): boolean {
  return Number.isSafeInteger(n) && n > 0;
}

/** Validate policy configuration invariants (§8 use_by stricter than best_before). */
export function validatePolicyConfig(config: PolicyConfig): PolicyViolation[] {
  const errors: PolicyViolation[] = [];
  const windows = [
    config.useByDelistBeforeExpiryMs,
    config.useByMinHandoffWindowMs,
    config.bestBeforeDelistBeforeExpiryMs,
    config.bestBeforeMinHandoffWindowMs,
  ];
  if (!windows.every(isNonNegSafeInt)) {
    errors.push({
      code: 'INVALID_CONFIG',
      message: 'All expiry and handoff margins must be non-negative safe integers',
    });
    return errors;
  }
  if (config.useByDelistBeforeExpiryMs <= config.bestBeforeDelistBeforeExpiryMs) {
    errors.push({
      code: 'INVALID_CONFIG',
      message: 'use_by delist margin must exceed best_before delist margin',
    });
  }
  if (config.useByMinHandoffWindowMs <= config.bestBeforeMinHandoffWindowMs) {
    errors.push({
      code: 'INVALID_CONFIG',
      message: 'use_by handoff window must exceed best_before handoff window',
    });
  }
  if (config.useByDelistBeforeExpiryMs < config.useByMinHandoffWindowMs) {
    errors.push({
      code: 'INVALID_CONFIG',
      message: 'use_by delist margin cannot be smaller than its handoff window',
    });
  }
  if (config.bestBeforeDelistBeforeExpiryMs < config.bestBeforeMinHandoffWindowMs) {
    errors.push({
      code: 'INVALID_CONFIG',
      message: 'best_before delist margin cannot be smaller than its handoff window',
    });
  }
  if (config.perOrderMaxPaise !== undefined && !isPosSafeInt(config.perOrderMaxPaise)) {
    errors.push({
      code: 'INVALID_CONFIG',
      message: 'perOrderMaxPaise must be a positive safe integer when set',
    });
  }
  return errors;
}

/** Return the configured delist and handoff margins for a batch date type. */
export function getShelfMargins(
  dateType: DateType,
  config: PolicyConfig = DEFAULT_POLICY_CONFIG,
): { delistBeforeExpiryMs: number; minHandoffWindowMs: number } {
  if (dateType === 'use_by') {
    return {
      delistBeforeExpiryMs: config.useByDelistBeforeExpiryMs,
      minHandoffWindowMs: config.useByMinHandoffWindowMs,
    };
  }
  return {
    delistBeforeExpiryMs: config.bestBeforeDelistBeforeExpiryMs,
    minHandoffWindowMs: config.bestBeforeMinHandoffWindowMs,
  };
}

function collectListingViolations(
  input: ListingPolicyInput,
  config: PolicyConfig,
): PolicyViolation[] {
  const reasons: PolicyViolation[] = validatePolicyConfig(config);

  if (
    !isNonNegSafeInt(input.nowMs) ||
    !isNonNegSafeInt(input.expiryAtMs) ||
    !isPosSafeInt(input.floorPaise) ||
    !isPosSafeInt(input.pricePaise) ||
    !isNonNegSafeInt(input.availableQty)
  ) {
    reasons.push({
      code: 'INVALID_INPUT',
      message: 'Timestamps, prices (positive integer paise), and stock must be valid integers',
    });
    return reasons;
  }

  if (input.shopStatus !== 'active') {
    reasons.push({
      code: 'SHOP_NOT_ACTIVE',
      message: `Shop status "${input.shopStatus}" is not active`,
    });
  }

  const category = normalizeCategory(input.category);
  const excluded = new Set([
    ...config.excludedCategories.map(normalizeCategory),
    ...(input.shopExcludedCategories ?? []).map(normalizeCategory),
  ]);
  if (category.length === 0 || excluded.has(category)) {
    reasons.push({
      code: 'CATEGORY_EXCLUDED',
      message: `Category "${input.category}" is excluded`,
    });
  }

  const coldChain = new Set(config.coldChainCategories.map(normalizeCategory));
  if (coldChain.has(category) && !input.shopColdChainApproved) {
    reasons.push({
      code: 'COLD_CHAIN_NOT_APPROVED',
      message: `Cold-chain category "${input.category}" requires shop approval`,
    });
  }

  if (input.pricePaise < input.floorPaise) {
    reasons.push({
      code: 'PRICE_BELOW_FLOOR',
      message: `Price ${String(input.pricePaise)} paise is below floor ${String(input.floorPaise)} paise`,
    });
  }

  if (input.availableQty < 1) {
    reasons.push({
      code: 'INSUFFICIENT_STOCK',
      message: 'Available quantity must be at least 1',
    });
  }

  const { delistBeforeExpiryMs, minHandoffWindowMs } = getShelfMargins(input.dateType, config);
  const remainingMs = input.expiryAtMs - input.nowMs;

  if (remainingMs <= 0) {
    reasons.push({
      code: 'PAST_EXPIRY',
      message: 'Batch is at or past expiry date',
    });
  } else {
    if (remainingMs <= delistBeforeExpiryMs) {
      reasons.push({
        code: 'INSIDE_DELIST_WINDOW',
        message: `Remaining time ${String(remainingMs)} ms is within ${input.dateType} delist margin`,
      });
    }
    if (remainingMs < minHandoffWindowMs) {
      reasons.push({
        code: 'INSIDE_HANDOFF_WINDOW',
        message: `Remaining time ${String(remainingMs)} ms is below minimum handoff window`,
      });
    }
  }

  if (input.pickupDeadlineMs !== undefined) {
    if (!isNonNegSafeInt(input.pickupDeadlineMs) || input.pickupDeadlineMs <= input.nowMs) {
      reasons.push({
        code: 'INSIDE_HANDOFF_WINDOW',
        message: 'Pickup deadline must be in the future',
      });
    } else if (input.expiryAtMs - input.pickupDeadlineMs < minHandoffWindowMs) {
      reasons.push({
        code: 'INSIDE_HANDOFF_WINDOW',
        message: 'Pickup deadline falls inside minimum handoff margin before expiry',
      });
    }
  }

  return reasons;
}

/** Layer-1 policy check before publishing or maintaining a batch listing (§4.4, §8). */
export function evaluateListingPolicy(
  input: ListingPolicyInput,
  config: PolicyConfig = DEFAULT_POLICY_CONFIG,
): PolicyDecision {
  const reasons = collectListingViolations(input, config);
  return reasons.length === 0 ? { allowed: true, reasons: [] } : { allowed: false, reasons };
}

/** Layer-1 policy check before reserving or claiming a listing (§4.4, §8). */
export function evaluateClaimPolicy(
  input: ClaimPolicyInput,
  config: PolicyConfig = DEFAULT_POLICY_CONFIG,
): PolicyDecision {
  const reasons = collectListingViolations(input, config);

  if (
    !isPosSafeInt(input.qty) ||
    !isNonNegSafeInt(input.buyerDailyCapPaise) ||
    !isNonNegSafeInt(input.buyerSpentTodayPaise)
  ) {
    reasons.push({
      code: 'INVALID_INPUT',
      message: 'Quantity and buyer spend cap values must be valid integers',
    });
    return { allowed: false, reasons };
  }

  if (input.qty > input.availableQty) {
    reasons.push({
      code: 'INSUFFICIENT_STOCK',
      message: `Requested qty ${String(input.qty)} exceeds available ${String(input.availableQty)}`,
    });
  }

  const totalBig = BigInt(input.qty) * BigInt(input.pricePaise);
  if (totalBig > BigInt(Number.MAX_SAFE_INTEGER)) {
    reasons.push({
      code: 'ORDER_EXCEEDS_MAX',
      message: 'Order total overflows safe integer paise',
    });
    return { allowed: false, reasons };
  }
  const orderTotalPaise = Number(totalBig);

  if (config.perOrderMaxPaise !== undefined && orderTotalPaise > config.perOrderMaxPaise) {
    reasons.push({
      code: 'ORDER_EXCEEDS_MAX',
      message: `Order total ${String(orderTotalPaise)} paise exceeds max ${String(config.perOrderMaxPaise)} paise`,
    });
  }

  const projectedSpend = BigInt(input.buyerSpentTodayPaise) + totalBig;
  if (projectedSpend > BigInt(input.buyerDailyCapPaise)) {
    reasons.push({
      code: 'BUYER_DAILY_CAP_EXCEEDED',
      message: 'Order exceeds buyer daily spend cap',
    });
  }

  return reasons.length === 0 ? { allowed: true, reasons: [] } : { allowed: false, reasons };
}
