import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto';
import { evaluatePriceProposal, type PricingBounds } from '@shelflife/pricing';
import type { Pool } from 'pg';
import { InventoryError } from '../inventory/service.js';

export type ShopType = 'pilot' | 'team_demo';
export const TEAM_DEMO_SHOP_BADGE = 'Team demo shop';
export const SHOP_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export interface ShopFloorPolicyConfig {
  minFloorPaise: number;
  minStartDiscountBps: number;
  maxStartDiscountBps: number;
  minSteepness: number;
  maxSteepness: number;
  defaultStartDiscountBps: number;
  defaultSteepness: number;
  defaultFloorPaise: number;
  defaultFloorBps?: number | undefined;
  excludedCategories: string[];
}

export interface CreateShopInput {
  shopName: string;
  shopType: string;
  fssaiLicence: string;
  upiId: string;
  coldChainApproved?: boolean | undefined;
  hederaAccount?: string | undefined;
  floorPolicy?: Partial<ShopFloorPolicyConfig> | undefined;
  excludedCategories?: string[] | undefined;
}

export interface PublicShopSummary {
  id: string;
  name: string;
  ensLabel: string | null;
  shopType: ShopType;
  badge: string | null;
  status: string;
  coldChainApproved: boolean;
  floorPolicy: ShopFloorPolicyConfig;
  createdAt: string;
}

export interface AdminShopSummary extends PublicShopSummary {
  fssaiStatus: string;
  approvedBy: string | null;
  approvedAt: string | null;
}

export interface ShopSession {
  shopId: string;
  shopName: string;
  shopType: ShopType;
  badge: string | null;
  expiresAt: string;
}

const DEFAULT_FLOOR_POLICY: ShopFloorPolicyConfig = {
  minFloorPaise: 500,
  minStartDiscountBps: 1000,
  maxStartDiscountBps: 7000,
  minSteepness: 50,
  maxSteepness: 300,
  defaultStartDiscountBps: 1000,
  defaultSteepness: 100,
  defaultFloorPaise: 1000,
  defaultFloorBps: 5000,
  excludedCategories: [],
};

const UPI_VPA_RE = /^[a-zA-Z0-9._-]{2,}@[a-zA-Z0-9.-]{2,}$/;

export function shopBadgeForType(shopType: string): string | null {
  return shopType === 'team_demo' ? TEAM_DEMO_SHOP_BADGE : null;
}

export function normalizeShopFloorPolicy(raw: unknown): ShopFloorPolicyConfig {
  const obj =
    typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const intOr = (key: keyof ShopFloorPolicyConfig, fallback: number): number => {
    const val = obj[key];
    return typeof val === 'number' && Number.isSafeInteger(val) ? val : fallback;
  };

  const rawExcluded = Array.isArray(obj['excludedCategories'])
    ? obj['excludedCategories'].filter((v): v is string => typeof v === 'string' && v.trim() !== '')
    : [];

  return {
    minFloorPaise: intOr('minFloorPaise', DEFAULT_FLOOR_POLICY.minFloorPaise),
    minStartDiscountBps: intOr('minStartDiscountBps', DEFAULT_FLOOR_POLICY.minStartDiscountBps),
    maxStartDiscountBps: intOr('maxStartDiscountBps', DEFAULT_FLOOR_POLICY.maxStartDiscountBps),
    minSteepness: intOr('minSteepness', DEFAULT_FLOOR_POLICY.minSteepness),
    maxSteepness: intOr('maxSteepness', DEFAULT_FLOOR_POLICY.maxSteepness),
    defaultStartDiscountBps: intOr(
      'defaultStartDiscountBps',
      DEFAULT_FLOOR_POLICY.defaultStartDiscountBps,
    ),
    defaultSteepness: intOr('defaultSteepness', DEFAULT_FLOOR_POLICY.defaultSteepness),
    defaultFloorPaise: Math.max(
      intOr('minFloorPaise', DEFAULT_FLOOR_POLICY.minFloorPaise),
      intOr('defaultFloorPaise', DEFAULT_FLOOR_POLICY.defaultFloorPaise),
    ),
    defaultFloorBps: Math.min(
      9000,
      Math.max(1000, intOr('defaultFloorBps', DEFAULT_FLOOR_POLICY.defaultFloorBps ?? 5000)),
    ),
    excludedCategories: rawExcluded.map((c) => c.trim().toLowerCase()),
  };
}

function hashPin(pin: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(pin, salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPinHash(pin: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  const expectedBuf = Buffer.from(parts[1], 'hex');
  const actualBuf = scryptSync(pin, parts[0], 32);
  if (expectedBuf.length !== actualBuf.length) return false;
  return timingSafeEqual(expectedBuf, actualBuf);
}

function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

/** Register a new pending shop application (`§4.10`). Enforces unique `team_demo` shop. */
export async function createPendingShop(
  writePool: Pool,
  input: CreateShopInput,
): Promise<PublicShopSummary> {
  const shopName = input.shopName.trim();
  if (!shopName || shopName.length > 120) {
    throw new InventoryError('shopName is required (1-120 chars)', 400);
  }

  if (input.shopType !== 'pilot' && input.shopType !== 'team_demo') {
    throw new InventoryError('shopType must be "pilot" or "team_demo"', 400);
  }
  const shopType: ShopType = input.shopType;

  const upiId = input.upiId.trim();
  if (!UPI_VPA_RE.test(upiId)) {
    throw new InventoryError('Valid UPI ID (e.g. shop@bank) is required', 400);
  }

  let fssaiLicence = input.fssaiLicence.trim();
  if (shopType === 'team_demo') {
    fssaiLicence = fssaiLicence || 'none (team demo shop)';
  } else if (!fssaiLicence || fssaiLicence.toLowerCase().startsWith('none')) {
    throw new InventoryError('FSSAI licence number is required for pilot shops', 400);
  }

  const mergedPolicyRaw: Record<string, unknown> = {
    ...(input.floorPolicy ?? {}),
    ...(input.excludedCategories ? { excludedCategories: input.excludedCategories } : {}),
  };
  const floorPolicy = normalizeShopFloorPolicy(mergedPolicyRaw);
  const bounds: PricingBounds = {
    minStartDiscountBps: floorPolicy.minStartDiscountBps,
    maxStartDiscountBps: floorPolicy.maxStartDiscountBps,
    minSteepness: floorPolicy.minSteepness,
    maxSteepness: floorPolicy.maxSteepness,
    shopMinFloorPaise: floorPolicy.minFloorPaise,
  };
  const checkProposal = evaluatePriceProposal(
    {
      startDiscountBps: floorPolicy.defaultStartDiscountBps,
      steepness: floorPolicy.defaultSteepness,
      floorPaise: floorPolicy.defaultFloorPaise,
    },
    bounds,
    'reject',
  );
  if (checkProposal.status === 'rejected') {
    throw new InventoryError(
      `Invalid floorPolicy bounds: ${checkProposal.reasons.join('; ')}`,
      400,
    );
  }

  if (shopType === 'team_demo') {
    const existingDemo = await writePool.query<{ id: string }>(
      "SELECT id FROM shops WHERE shop_type = 'team_demo' LIMIT 1",
    );
    if (existingDemo.rows.length > 0) {
      throw new InventoryError('Only one team_demo shop may exist', 409);
    }
  }

  const hederaAccount = input.hederaAccount?.trim() || null;

  try {
    const res = await writePool.query<{
      id: string;
      name: string;
      ens_label: string | null;
      shop_type: ShopType;
      status: string;
      cold_chain_approved: boolean;
      floor_policy: unknown;
      created_at: Date;
    }>(
      `INSERT INTO shops (name, shop_type, hedera_account, upi_vpa, fssai_licence, status, floor_policy, cold_chain_approved)
       VALUES ($1, $2, $3, $4, $5, 'pending', $6::jsonb, $7)
       RETURNING id, name, ens_label, shop_type, status, cold_chain_approved, floor_policy, created_at`,
      [
        shopName,
        shopType,
        hederaAccount,
        upiId,
        fssaiLicence,
        JSON.stringify(floorPolicy),
        Boolean(input.coldChainApproved),
      ],
    );
    const row = res.rows[0];
    if (!row) {
      throw new InventoryError('Failed to create pending shop', 500);
    }
    return {
      id: row.id,
      name: row.name,
      ensLabel: row.ens_label,
      shopType: row.shop_type,
      badge: shopBadgeForType(row.shop_type),
      status: row.status,
      coldChainApproved: row.cold_chain_approved,
      floorPolicy: normalizeShopFloorPolicy(row.floor_policy),
      createdAt: row.created_at.toISOString(),
    };
  } catch (err: unknown) {
    if (typeof err === 'object' && err !== null && 'code' in err && err.code === '23505') {
      throw new InventoryError('Only one team_demo shop may exist', 409);
    }
    throw err;
  }
}

/** List shops for admin review (`GET /admin/shops`; omits secrets and PIN hashes). */
export async function listAdminShops(readPool: Pool): Promise<{
  shops: AdminShopSummary[];
  pilotCount: number;
  teamDemoCount: number;
  testEntryCount: number;
}> {
  const res = await readPool.query<{
    id: string;
    name: string;
    ens_label: string | null;
    shop_type: ShopType;
    status: string;
    fssai_licence: string;
    cold_chain_approved: boolean;
    floor_policy: unknown;
    approved_by: string | null;
    approved_at: Date | null;
    created_at: Date;
  }>(
    `SELECT id, name, ens_label, shop_type, status, fssai_licence, cold_chain_approved,
            floor_policy, approved_by, approved_at, created_at
       FROM shops
      ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, created_at DESC`,
  );

  const shops: AdminShopSummary[] = res.rows.map((r) => ({
    id: r.id,
    name: r.name || r.ens_label || 'Shop',
    ensLabel: r.ens_label,
    shopType: r.shop_type,
    badge: shopBadgeForType(r.shop_type),
    status: r.status,
    fssaiStatus: r.fssai_licence.toLowerCase().startsWith('none')
      ? 'none (team demo shop)'
      : 'submitted',
    coldChainApproved: r.cold_chain_approved,
    floorPolicy: normalizeShopFloorPolicy(r.floor_policy),
    approvedBy: r.approved_by,
    approvedAt: r.approved_at ? r.approved_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
  }));

  const pilotCount = shops.filter(
    (s) => s.shopType === 'pilot' && s.status !== 'test_entry',
  ).length;
  const teamDemoCount = shops.filter(
    (s) => s.shopType === 'team_demo' && s.status !== 'test_entry',
  ).length;
  const testEntryCount = shops.filter((s) => s.status === 'test_entry').length;
  return { shops, pilotCount, teamDemoCount, testEntryCount };
}

/** Mark a test/development shop as `test_entry` (kept for audit, excluded from pilot counts and listings). */
export async function markShopAsTestEntry(
  writePool: Pool,
  shopId: string,
): Promise<{ shop: PublicShopSummary }> {
  const res = await writePool.query<{
    id: string;
    name: string;
    ens_label: string | null;
    shop_type: ShopType;
    status: string;
    cold_chain_approved: boolean;
    floor_policy: unknown;
    created_at: Date;
  }>(
    `UPDATE shops
        SET status = 'test_entry'
      WHERE id = $1
      RETURNING id, name, ens_label, shop_type, status, cold_chain_approved, floor_policy, created_at`,
    [shopId.trim()],
  );
  const r = res.rows[0];
  if (!r) {
    throw new InventoryError('Shop not found', 404);
  }
  return {
    shop: {
      id: r.id,
      name: r.name || r.ens_label || 'Shop',
      ensLabel: r.ens_label,
      shopType: r.shop_type,
      badge: shopBadgeForType(r.shop_type),
      status: r.status,
      coldChainApproved: r.cold_chain_approved,
      floorPolicy: normalizeShopFloorPolicy(r.floor_policy),
      createdAt: r.created_at.toISOString(),
    },
  };
}

/** Approve a pending shop, record `approved_by`/`approved_at`, store salted PIN hash, and return PIN once. */
export async function approveShop(
  writePool: Pool,
  shopId: string,
  opts: { approvedBy?: string | undefined; coldChainApproved?: boolean | undefined } = {},
): Promise<{ shop: AdminShopSummary; pin: string }> {
  const approvedBy = opts.approvedBy?.trim() || 'team-admin';
  const pin = String(randomInt(100_000, 1_000_000));
  const pinHash = hashPin(pin);

  const existingRes = await writePool.query<{
    id: string;
    status: string;
    cold_chain_approved: boolean;
  }>('SELECT id, status, cold_chain_approved FROM shops WHERE id = $1', [shopId.trim()]);
  const existing = existingRes.rows[0];
  if (!existing) {
    throw new InventoryError('Shop not found', 404);
  }
  if (existing.status === 'active') {
    throw new InventoryError('Shop is already active; PIN cannot be viewed again', 409);
  }

  const coldChain = opts.coldChainApproved ?? existing.cold_chain_approved;
  const updated = await writePool.query<{
    id: string;
    name: string;
    ens_label: string | null;
    shop_type: ShopType;
    status: string;
    fssai_licence: string;
    cold_chain_approved: boolean;
    floor_policy: unknown;
    approved_by: string;
    approved_at: Date;
    created_at: Date;
  }>(
    `UPDATE shops
        SET status = 'active',
            approved_by = $2,
            approved_at = now(),
            cold_chain_approved = $3,
            pin_hash = $4
      WHERE id = $1
      RETURNING id, name, ens_label, shop_type, status, fssai_licence, cold_chain_approved,
                floor_policy, approved_by, approved_at, created_at`,
    [shopId.trim(), approvedBy, coldChain, pinHash],
  );
  const r = updated.rows[0];
  if (!r) {
    throw new InventoryError('Failed to approve shop', 500);
  }

  return {
    shop: {
      id: r.id,
      name: r.name || r.ens_label || 'Shop',
      ensLabel: r.ens_label,
      shopType: r.shop_type,
      badge: shopBadgeForType(r.shop_type),
      status: r.status,
      fssaiStatus: r.fssai_licence.toLowerCase().startsWith('none')
        ? 'none (team demo shop)'
        : 'submitted',
      coldChainApproved: r.cold_chain_approved,
      floorPolicy: normalizeShopFloorPolicy(r.floor_policy),
      approvedBy: r.approved_by,
      approvedAt: r.approved_at.toISOString(),
      createdAt: r.created_at.toISOString(),
    },
    pin,
  };
}

/** Verify shop PIN and return a short-lived bearer session token (`§4.10`). */
export async function loginShopWithPin(
  writePool: Pool,
  input: { shopId: string; pin: string },
  nowMs = Date.now(),
): Promise<{ token: string; expiresAt: string; shop: PublicShopSummary }> {
  const shopId = input.shopId.trim();
  const pin = input.pin.trim();
  if (!shopId || !pin) {
    throw new InventoryError('shopId and pin are required', 400);
  }

  const res = await writePool.query<{
    id: string;
    name: string;
    ens_label: string | null;
    shop_type: ShopType;
    status: string;
    cold_chain_approved: boolean;
    floor_policy: unknown;
    pin_hash: string | null;
    created_at: Date;
  }>(
    `SELECT id, name, ens_label, shop_type, status, cold_chain_approved, floor_policy, pin_hash, created_at
       FROM shops
      WHERE id = $1`,
    [shopId],
  );
  const shop = res.rows[0];
  if (!shop) {
    throw new InventoryError('Invalid shop credentials', 401);
  }
  if (shop.status !== 'active') {
    throw new InventoryError('Shop is pending approval and cannot log in yet', 403);
  }
  if (!shop.pin_hash || !verifyPinHash(pin, shop.pin_hash)) {
    throw new InventoryError('Invalid shop credentials', 401);
  }

  const rawToken = randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(rawToken);
  const expiresAtDate = new Date(nowMs + SHOP_SESSION_TTL_MS);

  await writePool.query(
    `INSERT INTO shop_sessions (token_hash, shop_id, expires_at)
     VALUES ($1, $2, $3)`,
    [tokenHash, shop.id, expiresAtDate.toISOString()],
  );

  return {
    token: rawToken,
    expiresAt: expiresAtDate.toISOString(),
    shop: {
      id: shop.id,
      name: shop.name || shop.ens_label || 'Shop',
      ensLabel: shop.ens_label,
      shopType: shop.shop_type,
      badge: shopBadgeForType(shop.shop_type),
      status: shop.status,
      coldChainApproved: shop.cold_chain_approved,
      floorPolicy: normalizeShopFloorPolicy(shop.floor_policy),
      createdAt: shop.created_at.toISOString(),
    },
  };
}

/** Validate a shop session bearer token against `shop_sessions` + active `shops`. */
export async function verifyShopSession(
  readPool: Pool,
  rawToken: string,
  nowMs = Date.now(),
): Promise<ShopSession | null> {
  const tokenHash = hashSessionToken(rawToken);
  const res = await readPool.query<{
    shop_id: string;
    name: string;
    ens_label: string | null;
    shop_type: ShopType;
    status: string;
    expires_at: Date;
  }>(
    `SELECT ss.shop_id, s.name, s.ens_label, s.shop_type, s.status, ss.expires_at
       FROM shop_sessions ss
       JOIN shops s ON s.id = ss.shop_id
      WHERE ss.token_hash = $1`,
    [tokenHash],
  );
  const row = res.rows[0];
  if (!row || row.status !== 'active' || row.expires_at.getTime() <= nowMs) {
    return null;
  }
  return {
    shopId: row.shop_id,
    shopName: row.name || row.ens_label || 'Shop',
    shopType: row.shop_type,
    badge: shopBadgeForType(row.shop_type),
    expiresAt: row.expires_at.toISOString(),
  };
}
