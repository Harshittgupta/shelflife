import { createHash } from 'node:crypto';
import { parseIstExpiryDateMs, type DateType } from '@shelflife/policy';
import type { Pool } from 'pg';
import { withOutboxTransaction } from '../db/outbox.js';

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
  photoBase64: string;
  photoRef?: string | undefined;
  capturedBy: string;
  confirmed: boolean;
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
    const shopRes = await client.query<{ id: string; status: string }>(
      'SELECT id, status FROM shops WHERE id = $1',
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
    };
  });
}

/** List batches for a shop without returning raw photo bytes. */
export async function listShopBatches(readPool: Pool, shopId: string): Promise<BatchSummary[]> {
  const res = await readPool.query<{
    id: string;
    shop_id: string;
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
  }>(
    `SELECT b.id, b.shop_id, b.product_id, p.gtin, p.name AS product_name, p.category,
            b.expiry_date::text AS expiry_date, b.date_type, b.qty, b.photo_ref,
            b.captured_by, b.captured_at
       FROM batches b
       JOIN products p ON p.id = b.product_id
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
  }));
}

/** Fetch stored JPEG/PNG packet photo bytes from Postgres (`§16`). */
export async function getBatchPhotoBytes(readPool: Pool, batchId: string): Promise<Buffer | null> {
  const res = await readPool.query<{ photo_bytes: Buffer | null }>(
    'SELECT photo_bytes FROM batches WHERE id = $1',
    [batchId],
  );
  return res.rows[0]?.photo_bytes ?? null;
}

/** List active shops (safe public fields only; zero PII/UPI VPA/licence). */
export async function listActiveShops(
  readPool: Pool,
): Promise<Array<{ id: string; ensLabel: string | null; status: string }>> {
  const res = await readPool.query<{ id: string; ens_label: string | null; status: string }>(
    "SELECT id, ens_label, status FROM shops WHERE status = 'active' ORDER BY created_at ASC",
  );
  return res.rows.map((r) => ({
    id: r.id,
    ensLabel: r.ens_label,
    status: r.status,
  }));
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
