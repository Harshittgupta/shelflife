import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  adjustSteepnessFromSales,
  computePricePaise,
  evaluatePriceProposal,
  validateShopPricingConfig,
  type PricingBounds,
  type PricingParams,
} from './index.js';

const DEFAULT_BOUNDS: PricingBounds = {
  minStartDiscountBps: 500,
  maxStartDiscountBps: 3000,
  minSteepness: 50,
  maxSteepness: 400,
  shopMinFloorPaise: 2000,
};

describe('pricing engine — table-driven rules', () => {
  it('computes start, midpoint, delist, and floor-clamped prices deterministically', () => {
    const params: PricingParams = {
      startDiscountBps: 1000,
      steepness: 100,
      floorPaise: 4000,
    };
    const windowMs = 10 * 3600 * 1000;
    const delistAtMs = 2_000_000_000_000;

    expect(
      computePricePaise(params, {
        listPricePaise: 10_000,
        clearanceWindowMs: windowMs,
        delistAtMs,
        nowMs: delistAtMs - windowMs,
      }),
    ).toBe(9000);

    expect(
      computePricePaise(params, {
        listPricePaise: 10_000,
        clearanceWindowMs: windowMs,
        delistAtMs,
        nowMs: delistAtMs - windowMs / 2,
      }),
    ).toBe(4500);

    expect(
      computePricePaise(params, {
        listPricePaise: 10_000,
        clearanceWindowMs: windowMs,
        delistAtMs,
        nowMs: delistAtMs,
      }),
    ).toBe(4000);
  });

  it('rejects a shop config whose floor is above list price (even in clamp mode)', () => {
    expect(validateShopPricingConfig(5001, 5000)).not.toBeNull();
    expect(validateShopPricingConfig(5000, 5000)).toBeNull();

    const invalidShopBounds: PricingBounds = {
      ...DEFAULT_BOUNDS,
      shopMinFloorPaise: 6000,
    };
    const res = evaluatePriceProposal(
      { startDiscountBps: 1000, steepness: 100, floorPaise: 6000 },
      invalidShopBounds,
      'clamp',
      5000,
    );
    expect(res.status).toBe('rejected');

    expect(() =>
      computePricePaise(
        { startDiscountBps: 1000, steepness: 100, floorPaise: 6000 },
        {
          listPricePaise: 5000,
          clearanceWindowMs: 3600_000,
          delistAtMs: 2_000_000_000_000,
          nowMs: 1_999_999_000_000,
        },
      ),
    ).toThrow(RangeError);
  });

  const proposalCases: ReadonlyArray<{
    name: string;
    proposal: PricingParams;
    mode: 'clamp' | 'reject';
    expectedStatus: 'accepted' | 'clamped' | 'rejected';
  }> = [
    {
      name: 'accepts proposal strictly inside owner bounds',
      proposal: { startDiscountBps: 1500, steepness: 150, floorPaise: 2500 },
      mode: 'reject',
      expectedStatus: 'accepted',
    },
    {
      name: 'clamps out-of-bounds proposal in clamp mode',
      proposal: { startDiscountBps: 5000, steepness: 20, floorPaise: 1000 },
      mode: 'clamp',
      expectedStatus: 'clamped',
    },
    {
      name: 'rejects out-of-bounds proposal in reject mode',
      proposal: { startDiscountBps: 5000, steepness: 20, floorPaise: 1000 },
      mode: 'reject',
      expectedStatus: 'rejected',
    },
  ];

  it.each(proposalCases)('$name', ({ proposal, mode, expectedStatus }) => {
    const res = evaluatePriceProposal(proposal, DEFAULT_BOUNDS, mode, 10_000);
    expect(res.status).toBe(expectedStatus);
  });

  it('falls back to shop default with reason string when real sales history is too small', () => {
    const res = adjustSteepnessFromSales(
      [
        { listedQty: 10, soldQty: 2 },
        { listedQty: 10, soldQty: 3 },
      ],
      120,
      DEFAULT_BOUNDS,
      5,
    );
    expect(res.usedFallback).toBe(true);
    expect(res.steepness).toBe(120);
    expect(res.reason.length).toBeGreaterThan(0);
  });

  it('adjusts steepness deterministically from real sell-through samples', () => {
    const lowSales = Array.from({ length: 5 }, () => ({ listedQty: 10, soldQty: 2 }));
    const fast = adjustSteepnessFromSales(lowSales, 150, DEFAULT_BOUNDS, 5);
    expect(fast.usedFallback).toBe(false);
    expect(fast.steepness).toBeGreaterThan(150);

    const highSales = Array.from({ length: 5 }, () => ({ listedQty: 10, soldQty: 9 }));
    const slow = adjustSteepnessFromSales(highSales, 150, DEFAULT_BOUNDS, 5);
    expect(slow.usedFallback).toBe(false);
    expect(slow.steepness).toBeLessThan(150);
  });
});

describe('pricing engine — property tests', () => {
  it('price is never below floor and never rises as expiry approaches', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 1_000_000 }),
        fc.integer({ min: 1, max: 10_000 }),
        fc.integer({ min: 0, max: 9500 }),
        fc.integer({ min: 1, max: 1000 }),
        fc.integer({ min: 1000, max: 100_000_000 }),
        fc.integer({ min: 0, max: 100_000_000 }),
        fc.integer({ min: 0, max: 100_000_000 }),
        (listPricePaise, floorBps, startDiscountBps, steepness, windowMs, offsetA, offsetB) => {
          const floorPaise = Math.max(1, Math.floor((listPricePaise * floorBps) / 10_000));
          const delistAtMs = 2_000_000_000_000;
          const startMs = delistAtMs - windowMs;
          const t1 = startMs + Math.min(offsetA, offsetB);
          const t2 = startMs + Math.max(offsetA, offsetB);

          const params: PricingParams = { startDiscountBps, steepness, floorPaise };
          const p1 = computePricePaise(params, {
            listPricePaise,
            clearanceWindowMs: windowMs,
            delistAtMs,
            nowMs: t1,
          });
          const p2 = computePricePaise(params, {
            listPricePaise,
            clearanceWindowMs: windowMs,
            delistAtMs,
            nowMs: t2,
          });

          expect(p1).toBeGreaterThanOrEqual(floorPaise);
          expect(p2).toBeGreaterThanOrEqual(floorPaise);
          expect(p2).toBeLessThanOrEqual(p1);
        },
      ),
      { numRuns: 1000 },
    );
  });

  it('out-of-bounds proposals are always clamped or rejected, never accepted', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -5000, max: 15_000 }),
        fc.integer({ min: -50, max: 1000 }),
        fc.integer({ min: -500, max: 10_000 }),
        fc.constantFrom<'clamp' | 'reject'>('clamp', 'reject'),
        (startDiscountBps, steepness, floorPaise, mode) => {
          const isOutOfBounds =
            startDiscountBps < DEFAULT_BOUNDS.minStartDiscountBps ||
            startDiscountBps > DEFAULT_BOUNDS.maxStartDiscountBps ||
            steepness < DEFAULT_BOUNDS.minSteepness ||
            steepness > DEFAULT_BOUNDS.maxSteepness ||
            floorPaise < DEFAULT_BOUNDS.shopMinFloorPaise;

          const res = evaluatePriceProposal(
            { startDiscountBps, steepness, floorPaise },
            DEFAULT_BOUNDS,
            mode,
            10_000,
          );

          if (isOutOfBounds) {
            expect(res.status).not.toBe('accepted');
          }
          if (res.status === 'clamped' || res.status === 'accepted') {
            expect(res.params.startDiscountBps).toBeGreaterThanOrEqual(
              DEFAULT_BOUNDS.minStartDiscountBps,
            );
            expect(res.params.startDiscountBps).toBeLessThanOrEqual(
              DEFAULT_BOUNDS.maxStartDiscountBps,
            );
            expect(res.params.steepness).toBeGreaterThanOrEqual(DEFAULT_BOUNDS.minSteepness);
            expect(res.params.steepness).toBeLessThanOrEqual(DEFAULT_BOUNDS.maxSteepness);
            expect(res.params.floorPaise).toBeGreaterThanOrEqual(DEFAULT_BOUNDS.shopMinFloorPaise);
          }
        },
      ),
      { numRuns: 1000 },
    );
  });
});
