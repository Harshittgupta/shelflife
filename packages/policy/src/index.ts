export type DateType = 'use_by' | 'best_before';
export type ShopStatus = 'pending' | 'active' | 'suspended';
export type PaymentRail = 'upi_direct' | 'hedera_escrow';

export const DEFAULT_RAIL_B_MIN_ORDER_PAISE = 100_000;

export interface PolicyConfig {
  /** Delist cutoff before expiry for `use_by` batches (ms). */
  useByDelistBeforeExpiryMs: number;
  /** Minimum remaining handoff window before expiry for `use_by` batches (ms). */
  useByMinHandoffWindowMs: number;
  /** Delist cutoff before expiry for `best_before` batches (ms). */
  bestBeforeDelistBeforeExpiryMs: number;
  /** Minimum remaining handoff window before expiry for `best_before` batches (ms). */
  bestBeforeMinHandoffWindowMs: number;
  /** Categories requiring explicit shop cold-chain approval (§8, §4.14). */
  coldChainCategories: readonly string[];
  /** Globally excluded categories (§4.4). */
  excludedCategories: readonly string[];
  /** Optional per-order maximum total in paise (§4.14 PER_ORDER_MAX_PAISE). */
  perOrderMaxPaise?: number | undefined;
  /** Minimum order total in paise for Rail B (`hedera_escrow`, default 100000 = ₹1,000, §4.14). */
  railBMinOrderPaise?: number | undefined;
}

export const HOUR_MS = 60 * 60 * 1000;
/** Fixed UTC+05:30 offset for Asia/Kolkata (IST has no daylight saving time). */
export const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

export const DEFAULT_COLD_CHAIN_CATEGORIES: readonly string[] = [
  'dairy',
  'meat',
  'frozen',
  'paneer',
  'eggs',
];

export const DEFAULT_POLICY_CONFIG: PolicyConfig = {
  useByDelistBeforeExpiryMs: 24 * HOUR_MS,
  useByMinHandoffWindowMs: 12 * HOUR_MS,
  bestBeforeDelistBeforeExpiryMs: 6 * HOUR_MS,
  bestBeforeMinHandoffWindowMs: 2 * HOUR_MS,
  coldChainCategories: DEFAULT_COLD_CHAIN_CATEGORIES,
  excludedCategories: [],
  railBMinOrderPaise: DEFAULT_RAIL_B_MIN_ORDER_PAISE,
};

export interface PolicyViolation {
  code:
    | 'INVALID_CONFIG'
    | 'INVALID_INPUT'
    | 'FLOOR_ABOVE_LIST_PRICE'
    | 'SHOP_NOT_ACTIVE'
    | 'CATEGORY_EXCLUDED'
    | 'COLD_CHAIN_NOT_APPROVED'
    | 'PAST_EXPIRY'
    | 'INSIDE_DELIST_WINDOW'
    | 'INSIDE_HANDOFF_WINDOW'
    | 'PRICE_BELOW_FLOOR'
    | 'INSUFFICIENT_STOCK'
    | 'ORDER_BELOW_RAIL_B_MIN'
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
  /** Expiry timestamp in epoch ms (or YYYY-MM-DD parsed at 00:00 Asia/Kolkata). */
  expiryAtMs?: number | undefined;
  /** Printed YYYY-MM-DD expiry date; interpreted conservatively as 00:00 Asia/Kolkata (§4.14). */
  expiryDate?: string | undefined;
  nowMs: number;
  /** Optional explicit pickup deadline for a reservation/order. */
  pickupDeadlineMs?: number | undefined;
  /** Optional shop list price in paise; if set, floorPaise must not exceed it. */
  listPricePaise?: number | undefined;
  pricePaise: number;
  floorPaise: number;
  availableQty: number;
}

export interface ClaimPolicyInput extends ListingPolicyInput {
  qty: number;
  buyerDailyCapPaise: number;
  buyerSpentTodayPaise: number;
  /** IST calendar day (`YYYY-MM-DD`) when `buyerSpentTodayPaise` was accumulated; resets on new IST day. */
  buyerSpentDayIst?: string | undefined;
  /** Payment rail requested for this claim (§4.6, §4.14). */
  rail?: PaymentRail | undefined;
  /** True only when both shop and buyer are internal `team_demo` / `OUR_ACCOUNTS` (exempt from `RAIL_B_MIN_ORDER_PAISE`). */
  exemptFromRailBMin?: boolean | undefined;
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

/**
 * Parse a printed `YYYY-MM-DD` date conservatively as `00:00:00.000 Asia/Kolkata` (UTC+05:30).
 * Throws `RangeError` if the string is not a valid calendar date.
 */
export function parseIstExpiryDateMs(dateStr: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) {
    throw new RangeError(`Invalid YYYY-MM-DD expiry date: "${dateStr}"`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMidnight = Date.UTC(year, month - 1, day);
  const check = new Date(utcMidnight);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new RangeError(`Non-existent calendar date: "${dateStr}"`);
  }
  return utcMidnight - IST_OFFSET_MS;
}

/** Return the `YYYY-MM-DD` calendar date in `Asia/Kolkata` for an epoch ms timestamp. */
export function getIstCalendarDay(epochMs: number): string {
  if (!isNonNegSafeInt(epochMs)) {
    throw new RangeError('epochMs must be a non-negative safe integer');
  }
  return new Date(epochMs + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Format an epoch ms timestamp as ISO-8601 in `Asia/Kolkata` (`+05:30`). */
export function formatIstIso(epochMs: number): string {
  const shifted = new Date(epochMs + IST_OFFSET_MS);
  const year = String(shifted.getUTCFullYear()).padStart(4, '0');
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  const hour = String(shifted.getUTCHours()).padStart(2, '0');
  const minute = String(shifted.getUTCMinutes()).padStart(2, '0');
  const second = String(shifted.getUTCSeconds()).padStart(2, '0');
  return `${year}-${month}-${day}T${hour}:${minute}:${second}+05:30`;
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
  if (config.railBMinOrderPaise !== undefined && !isPosSafeInt(config.railBMinOrderPaise)) {
    errors.push({
      code: 'INVALID_CONFIG',
      message: 'railBMinOrderPaise must be a positive safe integer when set',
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

function resolveExpiryAtMs(input: ListingPolicyInput): number | null {
  if (input.expiryDate !== undefined) {
    try {
      return parseIstExpiryDateMs(input.expiryDate);
    } catch {
      return null;
    }
  }
  if (input.expiryAtMs !== undefined && isNonNegSafeInt(input.expiryAtMs)) {
    return input.expiryAtMs;
  }
  return null;
}

function collectListingViolations(
  input: ListingPolicyInput,
  config: PolicyConfig,
): PolicyViolation[] {
  const reasons: PolicyViolation[] = validatePolicyConfig(config);
  const expiryAtMs = resolveExpiryAtMs(input);

  if (
    expiryAtMs === null ||
    !isNonNegSafeInt(input.nowMs) ||
    !isPosSafeInt(input.floorPaise) ||
    !isPosSafeInt(input.pricePaise) ||
    !isNonNegSafeInt(input.availableQty)
  ) {
    reasons.push({
      code: 'INVALID_INPUT',
      message: 'Timestamps, expiry, prices (positive integer paise), and stock must be valid',
    });
    return reasons;
  }

  if (input.listPricePaise !== undefined) {
    if (!isPosSafeInt(input.listPricePaise)) {
      reasons.push({
        code: 'INVALID_INPUT',
        message: 'listPricePaise must be a positive safe integer',
      });
      return reasons;
    }
    if (input.floorPaise > input.listPricePaise) {
      reasons.push({
        code: 'FLOOR_ABOVE_LIST_PRICE',
        message: `Floor ${String(input.floorPaise)} paise exceeds list price ${String(input.listPricePaise)} paise`,
      });
    }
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
  const remainingMs = expiryAtMs - input.nowMs;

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
    } else if (expiryAtMs - input.pickupDeadlineMs < minHandoffWindowMs) {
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
    !isNonNegSafeInt(input.buyerSpentTodayPaise) ||
    !isNonNegSafeInt(input.nowMs)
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

  const railBMinPaise = config.railBMinOrderPaise ?? DEFAULT_RAIL_B_MIN_ORDER_PAISE;
  if (
    input.rail === 'hedera_escrow' &&
    !input.exemptFromRailBMin &&
    orderTotalPaise < railBMinPaise
  ) {
    reasons.push({
      code: 'ORDER_BELOW_RAIL_B_MIN',
      message: `Rail B order total ${String(orderTotalPaise)} paise is below RAIL_B_MIN_ORDER_PAISE (${String(railBMinPaise)} paise); smaller orders must use UPI`,
    });
  }

  if (config.perOrderMaxPaise !== undefined && orderTotalPaise > config.perOrderMaxPaise) {
    reasons.push({
      code: 'ORDER_EXCEEDS_MAX',
      message: `Order total ${String(orderTotalPaise)} paise exceeds max ${String(config.perOrderMaxPaise)} paise`,
    });
  }

  // Daily spend cap uses the Asia/Kolkata (IST) calendar day (§4.14).
  const currentIstDay = getIstCalendarDay(input.nowMs);
  const effectiveSpentToday =
    input.buyerSpentDayIst !== undefined && input.buyerSpentDayIst !== currentIstDay
      ? 0
      : input.buyerSpentTodayPaise;

  const projectedSpend = BigInt(effectiveSpentToday) + totalBig;
  if (projectedSpend > BigInt(input.buyerDailyCapPaise)) {
    reasons.push({
      code: 'BUYER_DAILY_CAP_EXCEEDED',
      message: 'Order exceeds buyer daily spend cap',
    });
  }

  return reasons.length === 0 ? { allowed: true, reasons: [] } : { allowed: false, reasons };
}

export interface BuyerAgentRules {
  categories: readonly string[];
  maxPricePerUnitPaise: number;
  minQty: number;
  maxQty?: number | undefined;
  dailyBudgetPaise: number;
}

export interface BuyerListingMatchInput {
  buyerStatus: string;
  rules: BuyerAgentRules;
  buyerSpentTodayPaise: number;
  buyerSpentDayIst?: string | undefined;
  listing: ListingPolicyInput;
  /** True only when both shop and buyer are `team_demo` / `OUR_ACCOUNTS` (exempt from `RAIL_B_MIN_ORDER_PAISE`). */
  exemptFromRailBMin?: boolean | undefined;
}

export type BuyerListingMatchResult =
  | {
      eligible: true;
      qty: number;
      lotValuePaise: number;
      reason: string;
    }
  | {
      eligible: false;
      qty: 0;
      lotValuePaise: 0;
      reason: string;
    };

/**
 * Deterministic buyer-agent rule + Layer-1 Rail B policy check (§4.4, §4.6, §4.10).
 * Checks buyer active status, allowed category, `currentPrice <= maxPricePerUnitPaise`,
 * remaining quantity >= `minQty`, daily budget headroom, and `RAIL_B_MIN_ORDER_PAISE`.
 */
export function evaluateBuyerRuleForListing(
  input: BuyerListingMatchInput,
  config: PolicyConfig = DEFAULT_POLICY_CONFIG,
): BuyerListingMatchResult {
  if (input.buyerStatus !== 'active') {
    return {
      eligible: false,
      qty: 0,
      lotValuePaise: 0,
      reason: `Buyer status "${input.buyerStatus}" is not active`,
    };
  }

  const { rules, listing } = input;
  if (
    !isPosSafeInt(rules.maxPricePerUnitPaise) ||
    !isPosSafeInt(rules.minQty) ||
    !isNonNegSafeInt(rules.dailyBudgetPaise) ||
    !isPosSafeInt(listing.pricePaise) ||
    !isNonNegSafeInt(listing.availableQty)
  ) {
    return {
      eligible: false,
      qty: 0,
      lotValuePaise: 0,
      reason: 'Invalid buyer rule or listing numbers',
    };
  }

  const withExemptionNote = (msg: string): string =>
    input.exemptFromRailBMin ? `${msg} (internal demo order: minimum not applied)` : msg;

  const allowedCats = new Set(rules.categories.map(normalizeCategory).filter(Boolean));
  if (
    allowedCats.size > 0 &&
    !allowedCats.has('*') &&
    !allowedCats.has(normalizeCategory(listing.category))
  ) {
    return {
      eligible: false,
      qty: 0,
      lotValuePaise: 0,
      reason: withExemptionNote(`Category "${listing.category}" not in buyer categories`),
    };
  }

  if (listing.pricePaise > rules.maxPricePerUnitPaise) {
    return {
      eligible: false,
      qty: 0,
      lotValuePaise: 0,
      reason: withExemptionNote(
        `Current price ${String(listing.pricePaise)} paise exceeds buyer max ${String(rules.maxPricePerUnitPaise)} paise`,
      ),
    };
  }

  if (listing.availableQty < rules.minQty) {
    return {
      eligible: false,
      qty: 0,
      lotValuePaise: 0,
      reason: withExemptionNote(
        `Available qty ${String(listing.availableQty)} is below buyer minQty ${String(rules.minQty)}`,
      ),
    };
  }

  const currentIstDay = getIstCalendarDay(listing.nowMs);
  const effectiveSpentToday =
    input.buyerSpentDayIst !== undefined && input.buyerSpentDayIst !== currentIstDay
      ? 0
      : input.buyerSpentTodayPaise;
  const remainingBudgetPaise = Math.max(0, rules.dailyBudgetPaise - effectiveSpentToday);
  const maxByBudget = Math.floor(remainingBudgetPaise / listing.pricePaise);
  const maxByOrderCap =
    config.perOrderMaxPaise !== undefined
      ? Math.floor(config.perOrderMaxPaise / listing.pricePaise)
      : listing.availableQty;
  const maxAllowedByRule =
    rules.maxQty !== undefined
      ? Math.min(listing.availableQty, rules.maxQty)
      : listing.availableQty;
  const claimQty = Math.min(maxAllowedByRule, maxByBudget, maxByOrderCap);

  if (claimQty < rules.minQty) {
    return {
      eligible: false,
      qty: 0,
      lotValuePaise: 0,
      reason: withExemptionNote(
        maxByBudget < rules.minQty
          ? 'Insufficient remaining buyer daily budget for minimum quantity'
          : 'Order per-order cap cannot fit minimum quantity',
      ),
    };
  }

  const policyDecision = evaluateClaimPolicy(
    {
      ...listing,
      qty: claimQty,
      buyerDailyCapPaise: rules.dailyBudgetPaise,
      buyerSpentTodayPaise: effectiveSpentToday,
      buyerSpentDayIst: currentIstDay,
      rail: 'hedera_escrow',
      exemptFromRailBMin: input.exemptFromRailBMin,
    },
    config,
  );
  if (!policyDecision.allowed) {
    return {
      eligible: false,
      qty: 0,
      lotValuePaise: 0,
      reason: withExemptionNote(policyDecision.reasons.map((r) => r.message).join('; ')),
    };
  }

  const lotValuePaise = claimQty * listing.pricePaise;
  return {
    eligible: true,
    qty: claimQty,
    lotValuePaise,
    reason: input.exemptFromRailBMin
      ? `Matched ${listing.category}: price ${String(listing.pricePaise)} <= buyer max ${String(rules.maxPricePerUnitPaise)} paise, qty ${String(claimQty)}, lot ${String(lotValuePaise)} paise (internal demo order: minimum not applied)`
      : `Matched ${listing.category}: price ${String(listing.pricePaise)} <= buyer max ${String(rules.maxPricePerUnitPaise)} paise, qty ${String(claimQty)}, lot ${String(lotValuePaise)} paise >= Rail B min`,
  };
}
