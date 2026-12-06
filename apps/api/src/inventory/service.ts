import { createHash } from 'node:crypto';
import { assertNoPiiPayload } from '@shelflife/hedera';
import {
  DEFAULT_POLICY_CONFIG,
  evaluateListingPolicy,
  formatIstIso,
  getShelfMargins,
  parseIstExpiryDateMs,
  type DateType,
  type ShopStatus,
} from '@shelflife/policy';
import {
  computePricePaise,
  evaluatePriceProposal,
  type PricingBounds,
  type PricingParams,
} from '@shelflife/pricing';
import type { Pool } from 'pg';
import { withOutboxTransaction } from '../db/outbox.js';
import { normalizeShopFloorPolicy, shopBadgeForType, type ShopType } from '../shops/service.js';

export const MAX_BATCH_PHOTO_BYTES = 350_000;

export class InventoryError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = 'InventoryError';
    this.statusCode = statusCode;
  }
}

export interface ProductRecord {
  id: string;
  gtin: string | null;
  name: string;
  category: string;
}

export interface CreateBatchInput {
  shopId: string;
  gtin?: string | undefined;
  productName?: string | undefined;
  category?: string | undefined;
  expiryDate: string;
  dateType: string;
  qty: number;
  listPricePaise: number;
  floorPaise?: number | undefined;
  photoBase64: string;
  photoRef?: string | undefined;
  capturedBy: string;
  confirmed: boolean;
}

export interface ListingSummary {
  id: string;
  batchId: string;
  shopId: string;
  shopName: string;
  shopType: ShopType;
  badge: string | null;
  productName: string;
  category: string;
  gtin: string | null;
  qty: number;
  dateType: DateType;
  expiryDate: string;
  listPricePaise: number;
  currentPricePaise: number;
  floorPaise: number;
  nextPriceDropAtIst: string | null;
  delistAtIst: string;
  pickupDeadlineIst: string;
  photoUrl: string;
}

export interface BatchSummary {
  id: string;
  shopId: string;
  productId: string;
  gtin: string | null;
  productName: string;
  category: string;
  expiryDate: string;
  dateType: DateType;
  qty: number;
  photoRef: string;
  photoUrl: string;
  capturedBy: string;
  capturedAt: string;
  listing: ListingSummary | null;
}

interface StoredListingParams {
  startDiscountBps: number;
  steepness: number;
  floorPaise: number;
  clearanceStartedAtMs: number;
  clearanceWindowMs: number;
  delistAtMs: number;
  pickupDeadlineMs: number;
}

function computeNextDropAtMs(
  pricingParams: PricingParams,
  ctx: { listPricePaise: number; clearanceWindowMs: number; delistAtMs: number; nowMs: number },
  currentPricePaise: number,
): number | null {
  if (currentPricePaise <= pricingParams.floorPaise || ctx.nowMs >= ctx.delistAtMs) {
    return null;
  }
  const stepMs = 15 * 60 * 1000;
  for (let t = ctx.nowMs + stepMs; t <= ctx.delistAtMs; t += stepMs) {
    const nextPrice = computePricePaise(pricingParams, { ...ctx, nowMs: t });
    if (nextPrice < currentPricePaise) {
      return t;
    }
  }
  const atDelist = computePricePaise(pricingParams, { ...ctx, nowMs: ctx.delistAtMs });
  return atDelist < currentPricePaise ? ctx.delistAtMs : null;
}

function buildLiveListingView(params: {
  id: string;
  batchId: string;
  shopId: string;
  shopName: string;
  shopType: ShopType;
  productName: string;
  category: string;
  gtin: string | null;
  qty: number;
  dateType: DateType;
  expiryDate: string;
  listPricePaise: number;
  stored: StoredListingParams;
  nowMs: number;
}): ListingSummary {
  const pricingParams: PricingParams = {
    startDiscountBps: params.stored.startDiscountBps,
    steepness: params.stored.steepness,
    floorPaise: params.stored.floorPaise,
  };
  const ctx = {
    listPricePaise: params.listPricePaise,
    clearanceWindowMs: params.stored.clearanceWindowMs,
    delistAtMs: params.stored.delistAtMs,
    nowMs: params.nowMs,
  };
  const currentPricePaise = computePricePaise(pricingParams, ctx);
  const nextDropMs = computeNextDropAtMs(pricingParams, ctx, currentPricePaise);

  return {
    id: params.id,
    batchId: params.batchId,
    shopId: params.shopId,
    shopName: params.shopName,
    shopType: params.shopType,
    badge: shopBadgeForType(params.shopType),
    productName: params.productName,
    category: params.category,
    gtin: params.gtin,
    qty: params.qty,
    dateType: params.dateType,
    expiryDate: params.expiryDate,
    listPricePaise: params.listPricePaise,
    currentPricePaise,
    floorPaise: params.stored.floorPaise,
    nextPriceDropAtIst: nextDropMs !== null ? formatIstIso(nextDropMs) : null,
    delistAtIst: formatIstIso(params.stored.delistAtMs),
    pickupDeadlineIst: formatIstIso(params.stored.pickupDeadlineMs),
    photoUrl: `/batches/${params.batchId}/photo`,
  };
}

/** Look up a product by barcode (GTIN) in ShelfLife's own `products` table (§4.1). */
export async function lookupProductByGtin(
  readPool: Pool,
  gtin: string,
): Promise<ProductRecord | null> {
  const cleaned = gtin.trim();
  if (!cleaned) return null;
  const res = await readPool.query<ProductRecord>(
    'SELECT id, gtin, name, category FROM products WHERE gtin = $1',
    [cleaned],
  );
  return res.rows[0] ?? null;
}

/** Decode and validate a packet evidence photo (resized ~200 KB, max 350 KB) for Postgres BYTEA storage (§16). */
export function decodePacketPhotoBase64(rawBase64: string): Buffer {
  const trimmed = rawBase64.trim();
  const commaIdx = trimmed.indexOf(',');
  const payload =
    trimmed.startsWith('data:') && commaIdx >= 0 ? trimmed.slice(commaIdx + 1) : trimmed;
  if (!payload || !/^[A-Za-z0-9+/=]+$/.test(payload)) {
    throw new InventoryError('Packet photo must be valid base64 data', 400);
  }
  const buf = Buffer.from(payload, 'base64');
  if (buf.length === 0) {
    throw new InventoryError('Packet photo cannot be empty', 400);
  }
  if (buf.length > MAX_BATCH_PHOTO_BYTES) {
    throw new InventoryError(
      `Packet photo exceeds ${String(MAX_BATCH_PHOTO_BYTES)} byte limit after resize`,
      400,
    );
  }
  return buf;
}

/**
 * Create a batch capture after explicit owner confirmation (§4.1).
 * Rejects unconfirmed captures, inactive shops, expired dates (00:00 IST), and missing photos.
 */
export async function createBatchCapture(
  writePool: Pool,
  input: CreateBatchInput,
  nowMs = Date.now(),
): Promise<BatchSummary> {
  if (!input.confirmed) {
    throw new InventoryError('Batch capture must be explicitly confirmed before saving', 400);
  }

  const shopId = input.shopId.trim();
  const capturedBy = input.capturedBy.trim();
  if (!shopId || !capturedBy) {
    throw new InventoryError('shopId and capturedBy are required', 400);
  }

  const dateType = input.dateType;
  if (dateType !== 'use_by' && dateType !== 'best_before') {
    throw new InventoryError('dateType must be "use_by" or "best_before"', 400);
  }

  if (!Number.isSafeInteger(input.qty) || input.qty <= 0) {
    throw new InventoryError('qty must be a positive integer', 400);
  }
  if (!Number.isSafeInteger(input.listPricePaise) || input.listPricePaise <= 0) {
    throw new InventoryError('listPricePaise must be a positive integer (paise)', 400);
  }

  let expiryAtMs: number;
  try {
    expiryAtMs = parseIstExpiryDateMs(input.expiryDate.trim());
  } catch (err) {
    throw new InventoryError(
      err instanceof Error ? err.message : 'Invalid YYYY-MM-DD expiryDate',
      400,
    );
  }

  if (expiryAtMs <= nowMs) {
    throw new InventoryError('Cannot capture a batch whose expiry date has already passed', 400);
  }

  const photoBytes = decodePacketPhotoBase64(input.photoBase64);
  const photoHash = `0x${createHash('sha256').update(photoBytes).digest('hex')}`;
  const gtin = input.gtin?.trim() || null;
  const productName = input.productName?.trim() || '';
  const category = input.category?.trim() || '';

  return withOutboxTransaction(writePool, async ({ client, enqueueOutbox }) => {
    const shopRes = await client.query<{
      id: string;
      name: string;
      ens_label: string | null;
      shop_type: ShopType;
      status: ShopStatus;
      cold_chain_approved: boolean;
      floor_policy: unknown;
    }>(
      'SELECT id, name, ens_label, shop_type, status, cold_chain_approved, floor_policy FROM shops WHERE id = $1',
      [shopId],
    );
    const shop = shopRes.rows[0];
    if (!shop) {
      throw new InventoryError('Shop not found', 404);
    }
    if (shop.status !== 'active') {
      throw new InventoryError('Only active shops may create batches', 403);
    }

    let product: ProductRecord | undefined;
    if (gtin !== null) {
      const existingByGtin = await client.query<ProductRecord>(
        'SELECT id, gtin, name, category FROM products WHERE gtin = $1',
        [gtin],
      );
      product = existingByGtin.rows[0];
    }

    if (!product) {
      if (!productName || !category) {
        throw new InventoryError(
          'productName and category are required when product is not already in products table',
          400,
        );
      }
      if (gtin === null) {
        const existingByName = await client.query<ProductRecord>(
          'SELECT id, gtin, name, category FROM products WHERE gtin IS NULL AND LOWER(name) = LOWER($1) AND LOWER(category) = LOWER($2) LIMIT 1',
          [productName, category],
        );
        product = existingByName.rows[0];
      }
      if (!product) {
        const insertedProduct = await client.query<ProductRecord>(
          'INSERT INTO products (gtin, name, category) VALUES ($1, $2, $3) RETURNING id, gtin, name, category',
          [gtin, productName, category],
        );
        product = insertedProduct.rows[0];
      }
    }

    if (!product) {
      throw new InventoryError('Failed to resolve or create product', 500);
    }

    const shopPolicy = normalizeShopFloorPolicy(shop.floor_policy);
    const bounds: PricingBounds = {
      minStartDiscountBps: shopPolicy.minStartDiscountBps,
      maxStartDiscountBps: shopPolicy.maxStartDiscountBps,
      minSteepness: shopPolicy.minSteepness,
      maxSteepness: shopPolicy.maxSteepness,
      shopMinFloorPaise: shopPolicy.minFloorPaise,
    };
    const pctFloorPaise = Math.max(
      100,
      Math.round((input.listPricePaise * (shopPolicy.defaultFloorBps ?? 5000)) / 10_000),
    );
    const requestedFloor = Math.min(
      input.listPricePaise,
      Math.max(shopPolicy.minFloorPaise, input.floorPaise ?? pctFloorPaise),
    );
    const pricingProposal = evaluatePriceProposal(
      {
        startDiscountBps: shopPolicy.defaultStartDiscountBps,
        steepness: shopPolicy.defaultSteepness,
        floorPaise: requestedFloor,
      },
      bounds,
      'clamp',
      input.listPricePaise,
    );
    if (!pricingProposal.params) {
      throw new InventoryError(pricingProposal.reasons.join('; '), 422);
    }

    const margins = getShelfMargins(dateType, DEFAULT_POLICY_CONFIG);
    const delistAtMs = expiryAtMs - margins.delistBeforeExpiryMs;
    const pickupDeadlineMs = expiryAtMs - margins.minHandoffWindowMs;
    const clearanceWindowMs = Math.max(1, delistAtMs - nowMs);
    const initialPricePaise = computePricePaise(pricingProposal.params, {
      listPricePaise: input.listPricePaise,
      clearanceWindowMs,
      delistAtMs,
      nowMs,
    });

    const policyDecision = evaluateListingPolicy({
      shopStatus: shop.status,
      shopColdChainApproved: shop.cold_chain_approved,
      shopExcludedCategories: shopPolicy.excludedCategories,
      category: product.category,
      dateType,
      expiryDate: input.expiryDate.trim(),
      nowMs,
      pickupDeadlineMs,
      listPricePaise: input.listPricePaise,
      pricePaise: initialPricePaise,
      floorPaise: pricingProposal.params.floorPaise,
      availableQty: input.qty,
    });
    if (!policyDecision.allowed) {
      throw new InventoryError(policyDecision.reasons.map((r) => r.message).join('; '), 422);
    }

    const photoRef = input.photoRef?.trim() || `pg:sha256:${photoHash.slice(2, 18)}`;

    const batchRes = await client.query<{
      id: string;
      expiry_date: string;
      captured_at: Date;
    }>(
      `INSERT INTO batches (shop_id, product_id, expiry_date, date_type, qty, photo_ref, photo_bytes, captured_by)
       VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8)
       RETURNING id, expiry_date::text AS expiry_date, captured_at`,
      [
        shopId,
        product.id,
        input.expiryDate.trim(),
        dateType,
        input.qty,
        photoRef,
        photoBytes,
        capturedBy,
      ],
    );
    const batchRow = batchRes.rows[0];
    if (!batchRow) {
      throw new InventoryError('Failed to persist batch', 500);
    }

    enqueueOutbox({
      event: 'batch_captured',
      hcsTopic: 'orders',
      payload: {
        v: 1,
        type: 'order',
        event: 'batch_captured',
        batchId: batchRow.id,
        shopId,
        productId: product.id,
        dateType,
        expiryDate: batchRow.expiry_date,
        qty: input.qty,
        photoHash,
        ts: batchRow.captured_at.toISOString(),
      },
    });

    const storedParams: StoredListingParams = {
      startDiscountBps: pricingProposal.params.startDiscountBps,
      steepness: pricingProposal.params.steepness,
      floorPaise: pricingProposal.params.floorPaise,
      clearanceStartedAtMs: nowMs,
      clearanceWindowMs,
      delistAtMs,
      pickupDeadlineMs,
    };

    const listingRes = await client.query<{ id: string }>(
      `INSERT INTO listings (batch_id, list_price_paise, params, current_price_paise, status)
       VALUES ($1, $2, $3::jsonb, $4, 'active')
       RETURNING id`,
      [batchRow.id, input.listPricePaise, JSON.stringify(storedParams), initialPricePaise],
    );
    const listingRow = listingRes.rows[0];
    if (!listingRow) {
      throw new InventoryError('Failed to persist listing', 500);
    }

    const listingCreatedPayload: Record<string, unknown> = {
      v: 1,
      type: 'order',
      event: 'listing_created',
      listingId: listingRow.id,
      batchId: batchRow.id,
      shopId,
      shopType: shop.shop_type,
      productId: product.id,
      category: product.category,
      dateType,
      expiryDate: batchRow.expiry_date,
      qty: input.qty,
      listPricePaise: input.listPricePaise,
      floorPaise: storedParams.floorPaise,
      currentPricePaise: initialPricePaise,
      delistAtIst: formatIstIso(delistAtMs),
      ts: batchRow.captured_at.toISOString(),
    };
    assertNoPiiPayload(listingCreatedPayload);
    enqueueOutbox({
      event: 'listing_created',
      hcsTopic: 'orders',
      payload: listingCreatedPayload,
    });

    const shopName = shop.name || shop.ens_label || 'Shop';
    const listing = buildLiveListingView({
      id: listingRow.id,
      batchId: batchRow.id,
      shopId,
      shopName,
      shopType: shop.shop_type,
      productName: product.name,
      category: product.category,
      gtin: product.gtin,
      qty: input.qty,
      dateType,
      expiryDate: batchRow.expiry_date,
      listPricePaise: input.listPricePaise,
      stored: storedParams,
      nowMs,
    });

    return {
      id: batchRow.id,
      shopId,
      productId: product.id,
      gtin: product.gtin,
      productName: product.name,
      category: product.category,
      expiryDate: batchRow.expiry_date,
      dateType,
      qty: input.qty,
      photoRef,
      photoUrl: `/batches/${batchRow.id}/photo`,
      capturedBy,
      capturedAt: batchRow.captured_at.toISOString(),
      listing,
    };
  });
}

/** List batches for a shop without returning raw photo bytes. */
export async function listShopBatches(
  readPool: Pool,
  shopId: string,
  nowMs = Date.now(),
): Promise<BatchSummary[]> {
  const res = await readPool.query<{
    id: string;
    shop_id: string;
    shop_name: string;
    ens_label: string | null;
    shop_type: ShopType;
    product_id: string;
    gtin: string | null;
    product_name: string;
    category: string;
    expiry_date: string;
    date_type: DateType;
    qty: number;
    photo_ref: string;
    captured_by: string;
    captured_at: Date;
    listing_id: string | null;
    list_price_paise: number | null;
    listing_params: StoredListingParams | null;
  }>(
    `SELECT b.id, b.shop_id, s.name AS shop_name, s.ens_label, s.shop_type,
            b.product_id, p.gtin, p.name AS product_name, p.category,
            b.expiry_date::text AS expiry_date, b.date_type, b.qty, b.photo_ref,
            b.captured_by, b.captured_at,
            l.id AS listing_id, l.list_price_paise, l.params AS listing_params
       FROM batches b
       JOIN products p ON p.id = b.product_id
       JOIN shops s ON s.id = b.shop_id
       LEFT JOIN listings l ON l.batch_id = b.id AND l.status = 'active'
      WHERE b.shop_id = $1
      ORDER BY b.captured_at DESC
      LIMIT 100`,
    [shopId],
  );

  return res.rows.map((r) => ({
    id: r.id,
    shopId: r.shop_id,
    productId: r.product_id,
    gtin: r.gtin,
    productName: r.product_name,
    category: r.category,
    expiryDate: r.expiry_date,
    dateType: r.date_type,
    qty: r.qty,
    photoRef: r.photo_ref,
    photoUrl: `/batches/${r.id}/photo`,
    capturedBy: r.captured_by,
    capturedAt: r.captured_at.toISOString(),
    listing:
      r.listing_id && r.list_price_paise && r.listing_params
        ? buildLiveListingView({
            id: r.listing_id,
            batchId: r.id,
            shopId: r.shop_id,
            shopName: r.shop_name || r.ens_label || 'Shop',
            shopType: r.shop_type,
            productName: r.product_name,
            category: r.category,
            gtin: r.gtin,
            qty: r.qty,
            dateType: r.date_type,
            expiryDate: r.expiry_date,
            listPricePaise: r.list_price_paise,
            stored: r.listing_params,
            nowMs,
          })
        : null,
  }));
}

/** Public active listings with live computed price, next drop time, and delist time in IST (never PII). */
export async function listPublicListings(
  readPool: Pool,
  nowMs = Date.now(),
): Promise<{
  listings: ListingSummary[];
  pilotListingCount: number;
  teamDemoListingCount: number;
}> {
  const res = await readPool.query<{
    id: string;
    batch_id: string;
    shop_id: string;
    shop_name: string;
    ens_label: string | null;
    shop_type: ShopType;
    product_name: string;
    category: string;
    gtin: string | null;
    qty: number;
    date_type: DateType;
    expiry_date: string;
    list_price_paise: number;
    params: StoredListingParams;
  }>(
    `SELECT l.id, l.batch_id, b.shop_id, s.name AS shop_name, s.ens_label, s.shop_type,
            p.name AS product_name, p.category, p.gtin, b.date_type,
            b.expiry_date::text AS expiry_date, l.list_price_paise, l.params,
            GREATEST(b.qty - COALESCE((
              SELECT SUM(o.qty)
                FROM orders o
                JOIN listings l2 ON l2.id = o.listing_id
               WHERE l2.batch_id = b.id
                 AND o.status NOT IN ('Expired', 'Refunded', 'Cancelled')
            ), 0), 0)::integer AS qty
       FROM listings l
       JOIN batches b ON b.id = l.batch_id
       JOIN products p ON p.id = b.product_id
       JOIN shops s ON s.id = b.shop_id
      WHERE l.status = 'active'
        AND s.status = 'active'
        AND b.qty > 0
      ORDER BY l.created_at DESC
      LIMIT 100`,
  );

  const listings: ListingSummary[] = [];
  for (const r of res.rows) {
    if (r.qty <= 0 || nowMs >= r.params.delistAtMs) continue;
    listings.push(
      buildLiveListingView({
        id: r.id,
        batchId: r.batch_id,
        shopId: r.shop_id,
        shopName: r.shop_name || r.ens_label || 'Shop',
        shopType: r.shop_type,
        productName: r.product_name,
        category: r.category,
        gtin: r.gtin,
        qty: r.qty,
        dateType: r.date_type,
        expiryDate: r.expiry_date,
        listPricePaise: r.list_price_paise,
        stored: r.params,
        nowMs,
      }),
    );
  }

  const pilotListingCount = listings.filter((l) => l.shopType === 'pilot').length;
  const teamDemoListingCount = listings.filter((l) => l.shopType === 'team_demo').length;
  return { listings, pilotListingCount, teamDemoListingCount };
}

/** Fetch stored JPEG/PNG packet photo bytes from Postgres (`§16`). */
export async function getBatchPhotoBytes(readPool: Pool, batchId: string): Promise<Buffer | null> {
  const res = await readPool.query<{ photo_bytes: Buffer | null }>(
    'SELECT photo_bytes FROM batches WHERE id = $1',
    [batchId],
  );
  return res.rows[0]?.photo_bytes ?? null;
}

/** List active shops plus test-entry audit summary (safe public fields only; zero PII/UPI VPA/licence). */
export async function listActiveShops(readPool: Pool): Promise<{
  shops: Array<{
    id: string;
    name: string;
    ensLabel: string | null;
    shopType: ShopType;
    badge: string | null;
    status: string;
    coldChainApproved: boolean;
    createdAt: string;
  }>;
  pilotCount: number;
  teamDemoCount: number;
  testEntryCount: number;
  testEntries: Array<{
    id: string;
    name: string;
    shopType: ShopType;
    status: string;
    createdAt: string;
  }>;
}> {
  const res = await readPool.query<{
    id: string;
    name: string;
    ens_label: string | null;
    shop_type: ShopType;
    status: string;
    cold_chain_approved: boolean;
    created_at: Date;
  }>(
    "SELECT id, name, ens_label, shop_type, status, cold_chain_approved, created_at FROM shops WHERE status IN ('active', 'test_entry') ORDER BY created_at ASC",
  );
  const shops = res.rows
    .filter((r) => r.status === 'active')
    .map((r) => ({
      id: r.id,
      name: r.name || r.ens_label || 'Shop',
      ensLabel: r.ens_label,
      shopType: r.shop_type,
      badge: shopBadgeForType(r.shop_type),
      status: r.status,
      coldChainApproved: r.cold_chain_approved,
      createdAt: r.created_at.toISOString(),
    }));
  const testEntries = res.rows
    .filter((r) => r.status === 'test_entry')
    .map((r) => ({
      id: r.id,
      name: r.name || r.ens_label || 'Shop',
      shopType: r.shop_type,
      status: r.status,
      createdAt: r.created_at.toISOString(),
    }));
  return {
    shops,
    pilotCount: shops.filter((s) => s.shopType === 'pilot').length,
    teamDemoCount: shops.filter((s) => s.shopType === 'team_demo').length,
    testEntryCount: testEntries.length,
    testEntries,
  };
}

/** Fetch an off-chain oversized HCS payload by SHA-256 hash (`§4.14` #7). */
export async function getLedgerPayloadByHash(
  readPool: Pool,
  hash: string,
): Promise<Record<string, unknown> | null> {
  const res = await readPool.query<{ json: Record<string, unknown> }>(
    'SELECT json FROM ledger_payloads WHERE hash = $1',
    [hash],
  );
  return res.rows[0]?.json ?? null;
}
