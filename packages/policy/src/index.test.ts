import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_POLICY_CONFIG,
  HOUR_MS,
  evaluateClaimPolicy,
  evaluateListingPolicy,
  getShelfMargins,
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
});
