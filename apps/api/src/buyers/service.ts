import { getIstCalendarDay, type BuyerAgentRules } from '@shelflife/policy';
import type { Pool } from 'pg';
import { InventoryError } from '../inventory/service.js';

export type BuyerKindType = 'hostel' | 'ngo' | 'household';
export type BuyerOwnershipType = 'pilot' | 'team_demo';
export const TEAM_DEMO_BUYER_BADGE = 'Team demo buyer';

export interface CreateBuyerInput {
  name: string;
  type: string;
  buyerType: string;
  hederaAccount?: string | undefined;
  rules: {
    categories?: string[] | undefined;
    maxPricePerUnitPaise: number;
    minQty: number;
    maxQty?: number | undefined;
    dailyBudgetPaise: number;
  };
}

export interface PublicBuyerSummary {
  id: string;
  name: string;
  type: string;
  buyerType: BuyerOwnershipType;
  badge: string | null;
  status: string;
  verified: boolean;
  hederaAccount: string | null;
  rules: BuyerAgentRules;
  dailyLimitPaise: number;
  spentTodayPaise: number;
  createdAt: string;
  approvedAt: string | null;
}

export interface AdminBuyerSummary extends PublicBuyerSummary {
  approvedBy: string | null;
}

interface BuyerDbRow {
  id: string;
  name: string | null;
  type: string;
  buyer_type: BuyerOwnershipType;
  status: string;
  verified: boolean;
  hedera_account: string | null;
  daily_limit_paise: number;
  rules: unknown;
  approved_by: string | null;
  approved_at: Date | null;
  created_at: Date;
  spent_today_paise?: string | null;
}

export function buyerBadgeForType(buyerType: string): string | null {
  return buyerType === 'team_demo' ? TEAM_DEMO_BUYER_BADGE : null;
}

export function normalizeBuyerRules(raw: unknown, fallbackDailyLimit = 200_000): BuyerAgentRules {
  const obj =
    typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const catsRaw = Array.isArray(obj['categories'])
    ? obj['categories']
        .filter((c): c is string => typeof c === 'string')
        .map((c) => c.trim().toLowerCase())
        .filter(Boolean)
    : [];
  const intOr = (val: unknown, fallback: number): number =>
    typeof val === 'number' && Number.isSafeInteger(val) && val > 0 ? val : fallback;

  const maxQtyVal = obj['maxQty'];
  const maxQty =
    typeof maxQtyVal === 'number' && Number.isSafeInteger(maxQtyVal) && maxQtyVal > 0
      ? maxQtyVal
      : undefined;

  return {
    categories: catsRaw,
    maxPricePerUnitPaise: intOr(obj['maxPricePerUnitPaise'], 50_000),
    minQty: intOr(obj['minQty'], 1),
    ...(maxQty !== undefined ? { maxQty } : {}),
    dailyBudgetPaise: intOr(obj['dailyBudgetPaise'], fallbackDailyLimit),
  };
}

function toPublicBuyerSummary(row: BuyerDbRow): PublicBuyerSummary {
  const rules = normalizeBuyerRules(row.rules, row.daily_limit_paise);
  return {
    id: row.id,
    name: row.name?.trim() || `${row.type} (${row.id.slice(0, 8)})`,
    type: row.type,
    buyerType: row.buyer_type,
    badge: buyerBadgeForType(row.buyer_type),
    status: row.status,
    verified: row.verified,
    hederaAccount: row.hedera_account,
    rules,
    dailyLimitPaise: row.daily_limit_paise,
    spentTodayPaise: Number(row.spent_today_paise ?? '0'),
    createdAt: row.created_at.toISOString(),
    approvedAt: row.approved_at ? row.approved_at.toISOString() : null,
  };
}

/** Register a new pending buyer application (§4.10). Enforces unique `team_demo` buyer. */
export async function createPendingBuyer(
  writePool: Pool,
  input: CreateBuyerInput,
): Promise<PublicBuyerSummary> {
  const name = input.name.trim();
  if (!name || name.length > 120) {
    throw new InventoryError('name is required (1-120 chars)', 400);
  }
  if (input.type !== 'hostel' && input.type !== 'ngo' && input.type !== 'household') {
    throw new InventoryError('type must be "hostel", "ngo", or "household"', 400);
  }
  if (input.buyerType !== 'pilot' && input.buyerType !== 'team_demo') {
    throw new InventoryError('buyerType must be "pilot" or "team_demo"', 400);
  }
  const hederaAccount = input.hederaAccount?.trim() || null;
  if (hederaAccount && !/^\d+\.\d+\.\d+$/.test(hederaAccount)) {
    throw new InventoryError(
      'hederaAccount must be a valid Hedera account ID (e.g. 0.0.12345)',
      400,
    );
  }

  const { maxPricePerUnitPaise, minQty, maxQty, dailyBudgetPaise } = input.rules;
  if (!Number.isSafeInteger(maxPricePerUnitPaise) || maxPricePerUnitPaise <= 0) {
    throw new InventoryError('rules.maxPricePerUnitPaise must be a positive integer in paise', 400);
  }
  if (!Number.isSafeInteger(minQty) || minQty <= 0) {
    throw new InventoryError('rules.minQty must be a positive integer', 400);
  }
  if (maxQty !== undefined && (!Number.isSafeInteger(maxQty) || maxQty < minQty)) {
    throw new InventoryError('rules.maxQty must be an integer >= rules.minQty', 400);
  }
  if (!Number.isSafeInteger(dailyBudgetPaise) || dailyBudgetPaise <= 0) {
    throw new InventoryError('rules.dailyBudgetPaise must be a positive integer in paise', 400);
  }

  const rules = normalizeBuyerRules(input.rules, dailyBudgetPaise);
  if (input.buyerType === 'team_demo') {
    const existing = await writePool.query<{ id: string }>(
      "SELECT id FROM buyers WHERE buyer_type = 'team_demo' LIMIT 1",
    );
    if (existing.rows.length > 0) {
      throw new InventoryError('Only one team_demo buyer may exist', 409);
    }
  }

  try {
    const res = await writePool.query<BuyerDbRow>(
      `INSERT INTO buyers (name, type, buyer_type, status, hedera_account, daily_limit_paise, rules, verified)
       VALUES ($1, $2, $3, 'pending', $4, $5, $6::jsonb, FALSE)
       RETURNING id, name, type, buyer_type, status, verified, hedera_account,
                 daily_limit_paise, rules, approved_by, approved_at, created_at`,
      [name, input.type, input.buyerType, hederaAccount, dailyBudgetPaise, JSON.stringify(rules)],
    );
    const row = res.rows[0];
    if (!row) {
      throw new Error('Failed to insert buyer row');
    }
    return toPublicBuyerSummary(row);
  } catch (err: unknown) {
    if (err && typeof err === 'object' && (err as { code?: string }).code === '23505') {
      throw new InventoryError('Only one team_demo buyer may exist', 409);
    }
    throw err;
  }
}

export async function listAdminBuyers(readPool: Pool): Promise<{
  buyers: AdminBuyerSummary[];
  pilotCount: number;
  teamDemoCount: number;
  testEntryCount: number;
}> {
  const res = await readPool.query<BuyerDbRow>(
    `SELECT id, name, type, buyer_type, status, verified, hedera_account,
            daily_limit_paise, rules, approved_by, approved_at, created_at
       FROM buyers
      ORDER BY created_at DESC`,
  );
  let pilotCount = 0;
  let teamDemoCount = 0;
  let testEntryCount = 0;
  const buyers: AdminBuyerSummary[] = res.rows.map((row) => {
    if (row.status === 'test_entry') testEntryCount += 1;
    else if (row.buyer_type === 'team_demo') teamDemoCount += 1;
    else pilotCount += 1;
    return {
      ...toPublicBuyerSummary(row),
      approvedBy: row.approved_by,
    };
  });
  return { buyers, pilotCount, teamDemoCount, testEntryCount };
}

/** Mark a test/development buyer as `test_entry` (kept for audit, excluded from pilot counts and matching). */
export async function markBuyerAsTestEntry(
  writePool: Pool,
  buyerId: string,
): Promise<{ buyer: AdminBuyerSummary }> {
  const res = await writePool.query<BuyerDbRow>(
    `UPDATE buyers
        SET status = 'test_entry'
      WHERE id = $1
      RETURNING id, name, type, buyer_type, status, verified, hedera_account,
                daily_limit_paise, rules, approved_by, approved_at, created_at`,
    [buyerId.trim()],
  );
  const updated = res.rows[0];
  if (!updated) {
    throw new InventoryError('Buyer not found', 404);
  }
  return {
    buyer: {
      ...toPublicBuyerSummary(updated),
      approvedBy: updated.approved_by,
    },
  };
}

export async function approveBuyer(
  writePool: Pool,
  buyerId: string,
  opts?: { approvedBy?: string | undefined; hederaAccount?: string | undefined },
): Promise<{ buyer: AdminBuyerSummary }> {
  const existingRes = await writePool.query<BuyerDbRow>(
    `SELECT id, name, type, buyer_type, status, verified, hedera_account,
            daily_limit_paise, rules, approved_by, approved_at, created_at
       FROM buyers
      WHERE id = $1`,
    [buyerId],
  );
  const existing = existingRes.rows[0];
  if (!existing) {
    throw new InventoryError('Buyer not found', 404);
  }
  if (existing.status === 'active') {
    throw new InventoryError('Buyer is already active', 409);
  }

  const approvedBy = opts?.approvedBy?.trim() || 'team-admin';
  const hederaAccount = opts?.hederaAccount?.trim() || existing.hedera_account;
  if (hederaAccount && !/^\d+\.\d+\.\d+$/.test(hederaAccount)) {
    throw new InventoryError('Invalid Hedera account ID', 400);
  }

  const res = await writePool.query<BuyerDbRow>(
    `UPDATE buyers
        SET status = 'active',
            verified = TRUE,
            approved_by = $2,
            approved_at = now(),
            hedera_account = COALESCE($3, hedera_account)
      WHERE id = $1
      RETURNING id, name, type, buyer_type, status, verified, hedera_account,
                daily_limit_paise, rules, approved_by, approved_at, created_at`,
    [buyerId, approvedBy, hederaAccount],
  );
  const updated = res.rows[0];
  if (!updated) {
    throw new Error('Failed to update buyer status');
  }
  return {
    buyer: {
      ...toPublicBuyerSummary(updated),
      approvedBy: updated.approved_by,
    },
  };
}

export async function listPublicBuyers(
  readPool: Pool,
  nowMs = Date.now(),
): Promise<{
  buyers: PublicBuyerSummary[];
  pilotCount: number;
  teamDemoCount: number;
  testEntryCount: number;
  testEntries: Array<{
    id: string;
    name: string;
    type: string;
    buyerType: BuyerOwnershipType;
    status: string;
    createdAt: string;
  }>;
}> {
  const currentIstDay = getIstCalendarDay(nowMs);
  const res = await readPool.query<BuyerDbRow>(
    `SELECT b.id, b.name, b.type, b.buyer_type, b.status, b.verified, b.hedera_account,
            b.daily_limit_paise, b.rules, b.approved_by, b.approved_at, b.created_at,
            COALESCE((
              SELECT SUM(o.qty * o.price_paise)::text
                FROM orders o
               WHERE o.buyer_id = b.id
                 AND o.status NOT IN ('Expired', 'Refunded', 'Cancelled')
                 AND to_char(o.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') = $1
            ), '0') AS spent_today_paise
       FROM buyers b
      WHERE b.status IN ('active', 'test_entry')
      ORDER BY b.created_at ASC, b.id ASC`,
    [currentIstDay],
  );
  let pilotCount = 0;
  let teamDemoCount = 0;
  const buyers: PublicBuyerSummary[] = [];
  const testEntries: Array<{
    id: string;
    name: string;
    type: string;
    buyerType: BuyerOwnershipType;
    status: string;
    createdAt: string;
  }> = [];

  for (const row of res.rows) {
    if (row.status === 'test_entry') {
      testEntries.push({
        id: row.id,
        name: row.name?.trim() || row.type,
        type: row.type,
        buyerType: row.buyer_type,
        status: row.status,
        createdAt: row.created_at.toISOString(),
      });
      continue;
    }
    if (row.buyer_type === 'team_demo') teamDemoCount += 1;
    else pilotCount += 1;
    buyers.push(toPublicBuyerSummary(row));
  }
  return {
    buyers,
    pilotCount,
    teamDemoCount,
    testEntryCount: testEntries.length,
    testEntries,
  };
}
