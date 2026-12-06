import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COLD_CHAIN_CATEGORIES,
  DEFAULT_POLICY_CONFIG,
  HOUR_MS,
  evaluateBuyerRuleForListing,
  evaluateClaimPolicy,
  evaluateListingPolicy,
  getIstCalendarDay,
  getShelfMargins,
  parseIstExpiryDateMs,
  validatePolicyConfig,
  type ClaimPolicyInput,
  type ListingPolicyInput,
  type PolicyConfig,
} from './index.js';

const NOW = 1_800_000_000_000;

function baseListing(overrides: Partial<ListingPolicyInput> = {}): ListingPolicyInput {
  return {
    shopStatus: 'active',
    shopColdChainApproved: false,
    category: 'bakery',
    dateType: 'best_before',
    expiryAtMs: NOW + 12 * HOUR_MS,
    nowMs: NOW,
    pricePaise: 5000,
    floorPaise: 3000,
    availableQty: 5,
    ...overrides,
  };
}

function baseClaim(overrides: Partial<ClaimPolicyInput> = {}): ClaimPolicyInput {
  return {
    ...baseListing(),
    qty: 2,
    buyerDailyCapPaise: 20_000,
    buyerSpentTodayPaise: 5_000,
    ...overrides,
  };
}

describe('policy engine — table-driven rules', () => {
  it('enforces use_by margins strictly larger than best_before margins', () => {
    const useBy = getShelfMargins('use_by');
    const bestBefore = getShelfMargins('best_before');
    expect(useBy.delistBeforeExpiryMs).toBeGreaterThan(bestBefore.delistBeforeExpiryMs);
    expect(useBy.minHandoffWindowMs).toBeGreaterThan(bestBefore.minHandoffWindowMs);

    const invalidConfig: PolicyConfig = {
      ...DEFAULT_POLICY_CONFIG,
      useByDelistBeforeExpiryMs: 4 * HOUR_MS,
      bestBeforeDelistBeforeExpiryMs: 6 * HOUR_MS,
    };
    expect(validatePolicyConfig(invalidConfig).some((v) => v.code === 'INVALID_CONFIG')).toBe(true);
  });

  it('defaults cold-chain categories to dairy, meat, frozen, paneer, eggs and excludes newly configured ones', () => {
    expect(DEFAULT_COLD_CHAIN_CATEGORIES).toEqual(['dairy', 'meat', 'frozen', 'paneer', 'eggs']);

    for (const cat of DEFAULT_COLD_CHAIN_CATEGORIES) {
      const blocked = evaluateListingPolicy(
        baseListing({
          category: cat,
          shopColdChainApproved: false,
          dateType: 'use_by',
          expiryAtMs: NOW + 30 * HOUR_MS,
        }),
      );
      expect(blocked.allowed).toBe(false);
      expect(blocked.reasons.some((r) => r.code === 'COLD_CHAIN_NOT_APPROVED')).toBe(true);
    }

    const customConfig: PolicyConfig = {
      ...DEFAULT_POLICY_CONFIG,
      coldChainCategories: [...DEFAULT_COLD_CHAIN_CATEGORIES, 'seafood'],
    };
    const customBlocked = evaluateListingPolicy(
      baseListing({
        category: 'Seafood',
        shopColdChainApproved: false,
        dateType: 'use_by',
        expiryAtMs: NOW + 30 * HOUR_MS,
      }),
      customConfig,
    );
    expect(customBlocked.allowed).toBe(false);
    expect(customBlocked.reasons.some((r) => r.code === 'COLD_CHAIN_NOT_APPROVED')).toBe(true);

    const customAllowed = evaluateListingPolicy(
      baseListing({
        category: 'Seafood',
        shopColdChainApproved: true,
        dateType: 'use_by',
        expiryAtMs: NOW + 30 * HOUR_MS,
      }),
      customConfig,
    );
    expect(customAllowed.allowed).toBe(true);
  });

  it('interprets printed expiry dates conservatively as 00:00 Asia/Kolkata (IST)', () => {
    // 2026-12-06 00:00:00 IST == 2026-12-05 18:30:00 UTC
    const expiryMs = parseIstExpiryDateMs('2026-12-06');
    expect(expiryMs).toBe(Date.parse('2026-12-05T18:30:00.000Z'));

    // At 18:29:59.999Z (23:59:59.999 IST Dec 5) -> 1ms before expiry -> still PAST/INSIDE_DELIST
    // At 18:30:00.000Z (00:00:00.000 IST Dec 6) -> PAST_EXPIRY (even though UTC date is still Dec 5!)
    const atIstMidnight = evaluateListingPolicy(
      baseListing({
        expiryAtMs: undefined,
        expiryDate: '2026-12-06',
        nowMs: Date.parse('2026-12-05T18:30:00.000Z'),
      }),
    );
    expect(atIstMidnight.allowed).toBe(false);
    expect(atIstMidnight.reasons.some((r) => r.code === 'PAST_EXPIRY')).toBe(true);

    // 7 hours before 00:00 IST Dec 6 = 2026-12-05T11:30:00.000Z -> valid for best_before (6h cutoff)
    const beforeIstCutoff = evaluateListingPolicy(
      baseListing({
        expiryAtMs: undefined,
        expiryDate: '2026-12-06',
        dateType: 'best_before',
        nowMs: Date.parse('2026-12-05T11:30:00.000Z'),
      }),
    );
    expect(beforeIstCutoff.allowed).toBe(true);

    // 5 hours before 00:00 IST Dec 6 = 2026-12-05T13:30:00.000Z -> inside 6h delist window
    const insideIstCutoff = evaluateListingPolicy(
      baseListing({
        expiryAtMs: undefined,
        expiryDate: '2026-12-06',
        dateType: 'best_before',
        nowMs: Date.parse('2026-12-05T13:30:00.000Z'),
      }),
    );
    expect(insideIstCutoff.allowed).toBe(false);
    expect(insideIstCutoff.reasons.some((r) => r.code === 'INSIDE_DELIST_WINDOW')).toBe(true);
  });

  it('tracks buyer daily spend cap by IST calendar day boundary (18:30Z)', () => {
    const beforeIstMidnight = Date.parse('2026-12-05T18:29:59.999Z'); // 23:59:59.999 IST Dec 5
    const atIstMidnight = Date.parse('2026-12-05T18:30:00.000Z'); // 00:00:00.000 IST Dec 6
    const afterUtcMidnight = Date.parse('2026-12-06T00:00:00.000Z'); // 05:30:00.000 IST Dec 6

    expect(getIstCalendarDay(beforeIstMidnight)).toBe('2026-12-05');
    expect(getIstCalendarDay(atIstMidnight)).toBe('2026-12-06');
    expect(getIstCalendarDay(afterUtcMidnight)).toBe('2026-12-06');

    const expiryMs = parseIstExpiryDateMs('2026-12-08');

    // Same IST day (2026-12-05 23:59:59.999 IST): previous 18,000 + 3,000 > 20,000 cap -> rejected
    const sameIstDay = evaluateClaimPolicy(
      baseClaim({
        expiryAtMs: expiryMs,
        nowMs: beforeIstMidnight,
        qty: 1,
        pricePaise: 3000,
        floorPaise: 2000,
        buyerDailyCapPaise: 20_000,
        buyerSpentTodayPaise: 18_000,
        buyerSpentDayIst: '2026-12-05',
      }),
    );
    expect(sameIstDay.allowed).toBe(false);
    expect(sameIstDay.reasons.some((r) => r.code === 'BUYER_DAILY_CAP_EXCEEDED')).toBe(true);

    // 1 ms later at 18:30:00.000Z (00:00:00 IST Dec 6): IST day rolled over -> cap resets -> allowed
    const nextIstDay = evaluateClaimPolicy(
      baseClaim({
        expiryAtMs: expiryMs,
        nowMs: atIstMidnight,
        qty: 1,
        pricePaise: 3000,
        floorPaise: 2000,
        buyerDailyCapPaise: 20_000,
        buyerSpentTodayPaise: 18_000,
        buyerSpentDayIst: '2026-12-05',
      }),
    );
    expect(nextIstDay.allowed).toBe(true);

    // At 00:00Z (05:30 IST Dec 6), spending from 18:30Z (00:00 IST Dec 6) is STILL same IST day -> rejected
    const utcMidnightSameIstDay = evaluateClaimPolicy(
      baseClaim({
        expiryAtMs: expiryMs,
        nowMs: afterUtcMidnight,
        qty: 1,
        pricePaise: 3000,
        floorPaise: 2000,
        buyerDailyCapPaise: 20_000,
        buyerSpentTodayPaise: 18_000,
        buyerSpentDayIst: '2026-12-06',
      }),
    );
    expect(utcMidnightSameIstDay.allowed).toBe(false);
    expect(utcMidnightSameIstDay.reasons.some((r) => r.code === 'BUYER_DAILY_CAP_EXCEEDED')).toBe(
      true,
    );
  });

  const listingCases: ReadonlyArray<{
    name: string;
    input: ListingPolicyInput;
    config?: PolicyConfig;
    expectedAllowed: boolean;
    expectedCode?: string;
  }> = [
    {
      name: 'approves valid best_before listing outside 6h delist margin',
      input: baseListing({ dateType: 'best_before', expiryAtMs: NOW + 7 * HOUR_MS }),
      expectedAllowed: true,
    },
    {
      name: 'rejects best_before listing inside 6h delist window',
      input: baseListing({ dateType: 'best_before', expiryAtMs: NOW + 6 * HOUR_MS }),
      expectedAllowed: false,
      expectedCode: 'INSIDE_DELIST_WINDOW',
    },
    {
      name: 'approves valid use_by listing outside 24h delist margin',
      input: baseListing({ dateType: 'use_by', expiryAtMs: NOW + 25 * HOUR_MS }),
      expectedAllowed: true,
    },
    {
      name: 'rejects use_by listing at 20h remaining (would pass best_before, fails use_by)',
      input: baseListing({ dateType: 'use_by', expiryAtMs: NOW + 20 * HOUR_MS }),
      expectedAllowed: false,
      expectedCode: 'INSIDE_DELIST_WINDOW',
    },
    {
      name: 'rejects listing at or past expiry',
      input: baseListing({ expiryAtMs: NOW }),
      expectedAllowed: false,
      expectedCode: 'PAST_EXPIRY',
    },
    {
      name: 'rejects listing whose pickup deadline violates handoff window',
      input: baseListing({
        dateType: 'best_before',
        expiryAtMs: NOW + 10 * HOUR_MS,
        pickupDeadlineMs: NOW + 9 * HOUR_MS,
      }),
      expectedAllowed: false,
      expectedCode: 'INSIDE_HANDOFF_WINDOW',
    },
    {
      name: 'rejects listing below floor price',
      input: baseListing({ pricePaise: 2999, floorPaise: 3000 }),
      expectedAllowed: false,
      expectedCode: 'PRICE_BELOW_FLOOR',
    },
    {
      name: 'rejects shop listing where floor exceeds list price',
      input: baseListing({ listPricePaise: 4000, floorPaise: 4500, pricePaise: 4500 }),
      expectedAllowed: false,
      expectedCode: 'FLOOR_ABOVE_LIST_PRICE',
    },
    {
      name: 'approves listing exactly at floor price',
      input: baseListing({ pricePaise: 3000, floorPaise: 3000 }),
      expectedAllowed: true,
    },
    {
      name: 'rejects non-active shop',
      input: baseListing({ shopStatus: 'pending' }),
      expectedAllowed: false,
      expectedCode: 'SHOP_NOT_ACTIVE',
    },
    {
      name: 'rejects zero available stock',
      input: baseListing({ availableQty: 0 }),
      expectedAllowed: false,
      expectedCode: 'INSUFFICIENT_STOCK',
    },
    {
      name: 'rejects cold-chain dairy when shop is not approved',
      input: baseListing({
        category: 'Dairy',
        shopColdChainApproved: false,
        dateType: 'use_by',
        expiryAtMs: NOW + 30 * HOUR_MS,
      }),
      expectedAllowed: false,
      expectedCode: 'COLD_CHAIN_NOT_APPROVED',
    },
    {
      name: 'approves cold-chain meat when shop has cold-chain flag',
      input: baseListing({
        category: 'Meat',
        shopColdChainApproved: true,
        dateType: 'use_by',
        expiryAtMs: NOW + 30 * HOUR_MS,
      }),
      expectedAllowed: true,
    },
    {
      name: 'rejects shop-excluded and globally-excluded categories',
      input: baseListing({ category: 'alcohol' }),
      config: { ...DEFAULT_POLICY_CONFIG, excludedCategories: ['alcohol'] },
      expectedAllowed: false,
      expectedCode: 'CATEGORY_EXCLUDED',
    },
  ];

  it.each(listingCases)('$name', ({ input, config, expectedAllowed, expectedCode }) => {
    const res = evaluateListingPolicy(input, config);
    expect(res.allowed).toBe(expectedAllowed);
    if (!expectedAllowed && expectedCode !== undefined) {
      expect(res.reasons.some((r) => r.code === expectedCode)).toBe(true);
    }
  });

  const claimCases: ReadonlyArray<{
    name: string;
    input: ClaimPolicyInput;
    config?: PolicyConfig;
    expectedAllowed: boolean;
    expectedCode?: string;
  }> = [
    {
      name: 'approves claim within stock and daily spend cap',
      input: baseClaim({
        qty: 3,
        pricePaise: 5000,
        buyerSpentTodayPaise: 5000,
        buyerDailyCapPaise: 20_000,
      }),
      expectedAllowed: true,
    },
    {
      name: 'rejects claim exceeding available stock',
      input: baseClaim({ qty: 6, availableQty: 5, buyerDailyCapPaise: 100_000 }),
      expectedAllowed: false,
      expectedCode: 'INSUFFICIENT_STOCK',
    },
    {
      name: 'rejects claim exceeding buyer daily spend cap',
      input: baseClaim({
        qty: 3,
        pricePaise: 5001,
        buyerSpentTodayPaise: 5000,
        buyerDailyCapPaise: 20_000,
      }),
      expectedAllowed: false,
      expectedCode: 'BUYER_DAILY_CAP_EXCEEDED',
    },
    {
      name: 'rejects claim exceeding PER_ORDER_MAX_PAISE',
      input: baseClaim({ qty: 2, pricePaise: 6000, buyerDailyCapPaise: 50_000 }),
      config: { ...DEFAULT_POLICY_CONFIG, perOrderMaxPaise: 10_000 },
      expectedAllowed: false,
      expectedCode: 'ORDER_EXCEEDS_MAX',
    },
    {
      name: 'rejects Rail B claim 1 paisa below RAIL_B_MIN_ORDER_PAISE (₹1,000 = 100000 paise)',
      input: baseClaim({
        qty: 1,
        pricePaise: 99_999,
        floorPaise: 80_000,
        buyerDailyCapPaise: 200_000,
        rail: 'hedera_escrow',
      }),
      expectedAllowed: false,
      expectedCode: 'ORDER_BELOW_RAIL_B_MIN',
    },
    {
      name: 'accepts Rail B claim at exact RAIL_B_MIN_ORDER_PAISE boundary (100000 paise)',
      input: baseClaim({
        qty: 1,
        pricePaise: 100_000,
        floorPaise: 80_000,
        buyerDailyCapPaise: 200_000,
        rail: 'hedera_escrow',
      }),
      expectedAllowed: true,
    },
    {
      name: 'accepts smaller orders below RAIL_B_MIN_ORDER_PAISE on UPI rail',
      input: baseClaim({
        qty: 1,
        pricePaise: 99_999,
        floorPaise: 80_000,
        buyerDailyCapPaise: 200_000,
        rail: 'upi_direct',
      }),
      expectedAllowed: true,
    },
  ];

  it.each(claimCases)('$name', ({ input, config, expectedAllowed, expectedCode }) => {
    const res = evaluateClaimPolicy(input, config);
    expect(res.allowed).toBe(expectedAllowed);
    if (!expectedAllowed && expectedCode !== undefined) {
      expect(res.reasons.some((r) => r.code === expectedCode)).toBe(true);
    }
  });
});

describe('policy engine — property tests', () => {
  it('never approves any listing or claim at or past expiry', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<'use_by' | 'best_before'>('use_by', 'best_before'),
        fc.integer({ min: 1_000_000, max: 2_000_000_000_000 }),
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        (dateType, expiryAtMs, pastOffsetMs, floorPaise, extraPaise) => {
          const input = baseClaim({
            dateType,
            expiryAtMs,
            nowMs: expiryAtMs + pastOffsetMs,
            floorPaise,
            pricePaise: floorPaise + extraPaise,
            availableQty: 10,
            qty: 1,
            buyerDailyCapPaise: 100_000_000,
            buyerSpentTodayPaise: 0,
          });
          expect(evaluateListingPolicy(input).allowed).toBe(false);
          expect(evaluateClaimPolicy(input).allowed).toBe(false);
        },
      ),
      { numRuns: 1000 },
    );
  });

  it('never approves price below floor, over-stock qty, or over-cap spend', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 500_000 }),
        fc.integer({ min: 1, max: 50_000 }),
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 1, max: 10 }),
        fc.integer({ min: 0, max: 100_000 }),
        (floorPaise, priceDelta, availableQty, extraQty, spentToday) => {
          const expiryAtMs = NOW + 48 * HOUR_MS;

          const belowFloor = evaluateListingPolicy(
            baseListing({
              expiryAtMs,
              floorPaise,
              pricePaise: Math.max(1, floorPaise - priceDelta),
            }),
          );
          if (floorPaise > 1) {
            expect(belowFloor.allowed).toBe(false);
          }

          const overStock = evaluateClaimPolicy(
            baseClaim({
              expiryAtMs,
              availableQty,
              qty: availableQty + extraQty,
              buyerDailyCapPaise: 1_000_000_000,
            }),
          );
          expect(overStock.allowed).toBe(false);

          const unitPrice = floorPaise + priceDelta;
          const cap = spentToday + unitPrice - 1;
          const overCap = evaluateClaimPolicy(
            baseClaim({
              expiryAtMs,
              availableQty: 10,
              qty: 1,
              floorPaise,
              pricePaise: unitPrice,
              buyerSpentTodayPaise: spentToday,
              buyerDailyCapPaise: cap,
            }),
          );
          expect(overCap.allowed).toBe(false);
        },
      ),
      { numRuns: 1000 },
    );
  });

  it('evaluates descending-price buyer rules against max price, minQty, RAIL_B_MIN_ORDER_PAISE, and daily budget', () => {
    const expiryAtMs = NOW + 48 * HOUR_MS;
    const baseRules = {
      categories: ['staples', 'bakery'],
      maxPricePerUnitPaise: 25_000,
      minQty: 4,
      dailyBudgetPaise: 200_000,
    };

    // Too expensive initially (30,000 > buyer max 25,000) -> rejected
    const tooExpensive = evaluateBuyerRuleForListing({
      buyerStatus: 'active',
      rules: baseRules,
      buyerSpentTodayPaise: 0,
      listing: baseListing({ expiryAtMs, pricePaise: 30_000, floorPaise: 10_000, availableQty: 5 }),
    });
    expect(tooExpensive.eligible).toBe(false);

    // Price dropped to 22,000 -> lot = 5 * 22,000 = 110,000 >= RAIL_B_MIN_ORDER_PAISE -> claimed
    const matched = evaluateBuyerRuleForListing({
      buyerStatus: 'active',
      rules: baseRules,
      buyerSpentTodayPaise: 0,
      listing: baseListing({ expiryAtMs, pricePaise: 22_000, floorPaise: 10_000, availableQty: 5 }),
    });
    expect(matched.eligible).toBe(true);
    expect(matched.qty).toBe(5);
    expect(matched.lotValuePaise).toBe(110_000);

    // Lot below RAIL_B_MIN_ORDER_PAISE (4 * 20,000 = 80,000 < 100,000) -> rejected for real buyers
    const belowMinLot = evaluateBuyerRuleForListing({
      buyerStatus: 'active',
      rules: baseRules,
      buyerSpentTodayPaise: 0,
      listing: baseListing({ expiryAtMs, pricePaise: 20_000, floorPaise: 10_000, availableQty: 4 }),
    });
    expect(belowMinLot.eligible).toBe(false);
    expect(belowMinLot.reason).toContain('below RAIL_B_MIN_ORDER_PAISE');

    // Internal demo order (shop & buyer both team_demo / OUR_ACCOUNTS) exempt from RAIL_B_MIN_ORDER_PAISE
    const internalDemoSmallLot = evaluateBuyerRuleForListing({
      buyerStatus: 'active',
      rules: baseRules,
      buyerSpentTodayPaise: 0,
      exemptFromRailBMin: true,
      listing: baseListing({ expiryAtMs, pricePaise: 20_000, floorPaise: 10_000, availableQty: 4 }),
    });
    expect(internalDemoSmallLot.eligible).toBe(true);
    expect(internalDemoSmallLot.qty).toBe(4);
    expect(internalDemoSmallLot.lotValuePaise).toBe(80_000);
    expect(internalDemoSmallLot.reason).toContain('internal demo order: minimum not applied');

    // Exhausted daily budget -> rejected (same IST day), resets on next IST day
    const todayIst = getIstCalendarDay(NOW);
    const overBudget = evaluateBuyerRuleForListing({
      buyerStatus: 'active',
      rules: baseRules,
      buyerSpentTodayPaise: 150_000,
      buyerSpentDayIst: todayIst,
      listing: baseListing({ expiryAtMs, pricePaise: 22_000, floorPaise: 10_000, availableQty: 5 }),
    });
    expect(overBudget.eligible).toBe(false);
  });
});
