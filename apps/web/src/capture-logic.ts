export type DateType = 'use_by' | 'best_before';
export type ShopType = 'pilot' | 'team_demo';

export interface ShopOption {
  id: string;
  name: string;
  ensLabel: string | null;
  shopType: ShopType;
  badge: string | null;
  status: string;
  coldChainApproved: boolean;
}

export interface ShopSessionState {
  token: string;
  expiresAt: string;
  shop: ShopOption;
}

export interface CaptureDraft {
  shopId: string;
  gtin: string;
  productName: string;
  category: string;
  expiryDate: string;
  dateType: DateType;
  qty: number;
  listPricePaise: number;
  photoBase64: string;
  capturedBy: string;
  confirmed: boolean;
}

export interface SavedBatchResult {
  id: string;
  listing?: {
    id: string;
    currentPricePaise: number;
    delistAtIst: string;
    nextPriceDropAtIst: string;
  } | null;
}

export interface ShopRegistrationInput {
  shopName: string;
  shopType: ShopType;
  fssaiLicence: string;
  upiId: string;
  coldChainApproved: boolean;
  minFloorPaise: number;
  defaultFloorBps?: number | undefined;
  defaultStartDiscountBps: number;
  excludedCategories: string[];
}

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function formatYmd(year: number, month: number, day: number): string | null {
  if (year < 2020 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
    return null;
  }
  return `${String(year)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Extract an expiry date candidate (`YYYY-MM-DD`) from raw OCR text on Indian retail packets (§4.1).
 * Returns `null` when no clear date is found — never invents a date.
 */
export function extractExpiryDateCandidate(ocrText: string): string | null {
  const iso = /\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/.exec(ocrText);
  if (iso) {
    const out = formatYmd(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    if (out) return out;
  }

  const dmy = /\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2}|\d{2})\b/.exec(ocrText);
  if (dmy) {
    const rawYear = Number(dmy[3]);
    const year = rawYear < 100 ? 2000 + rawYear : rawYear;
    const out = formatYmd(year, Number(dmy[2]), Number(dmy[1]));
    if (out) return out;
  }

  const dMonY = /\b(\d{1,2})\s+([A-Za-z]{3,9})[\s,-]+(20\d{2}|\d{2})\b/.exec(ocrText);
  if (dMonY) {
    const monthKey = (dMonY[2] ?? '').slice(0, 3).toLowerCase();
    const month = MONTHS[monthKey];
    const rawYear = Number(dMonY[3]);
    const year = rawYear < 100 ? 2000 + rawYear : rawYear;
    if (month !== undefined) {
      const out = formatYmd(year, month, Number(dMonY[1]));
      if (out) return out;
    }
  }

  // Month/Year only (e.g. 12/2026): conservatively map to the 1st of that month.
  const my = /\b(\d{1,2})[-/.](20\d{2})\b/.exec(ocrText);
  if (my) {
    const out = formatYmd(Number(my[2]), Number(my[1]), 1);
    if (out) return out;
  }

  return null;
}

export function createEmptyCaptureDraft(shopId = '', capturedBy = ''): CaptureDraft {
  return {
    shopId,
    gtin: '',
    productName: '',
    category: '',
    expiryDate: '',
    dateType: 'best_before',
    qty: 1,
    listPricePaise: 0,
    photoBase64: '',
    capturedBy,
    confirmed: false,
  };
}

/** Validate whether a capture draft is complete and explicitly confirmed by the shop owner. */
export function validateCaptureDraft(draft: CaptureDraft): string | null {
  if (!draft.confirmed) {
    return 'Confirm the printed expiry date before saving.';
  }
  if (!draft.shopId.trim()) return 'Select an active shop.';
  if (!draft.capturedBy.trim()) return 'Enter who captured this batch.';
  if (!draft.productName.trim() || !draft.category.trim()) {
    return 'Enter product name and category.';
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.expiryDate)) {
    return 'Enter a valid expiry date (YYYY-MM-DD).';
  }
  if (!Number.isSafeInteger(draft.qty) || draft.qty <= 0) {
    return 'Quantity must be at least 1.';
  }
  if (!Number.isSafeInteger(draft.listPricePaise) || draft.listPricePaise <= 0) {
    return 'Enter a valid MRP / list price in rupees.';
  }
  if (!draft.photoBase64.trim()) {
    return 'A packet photo is required as evidence.';
  }
  return null;
}

/**
 * Submit a confirmed batch capture to `POST /batches` (§4.1, §4.10).
 * Requires a valid shop session bearer token and `draft.confirmed === true`.
 */
export async function submitBatchCapture(
  draft: CaptureDraft,
  apiBaseUrl: string,
  authToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SavedBatchResult> {
  if (!authToken.trim()) {
    throw new Error('Log in with your shop PIN before saving batches.');
  }
  const err = validateCaptureDraft(draft);
  if (err !== null) {
    throw new Error(err);
  }

  const base = apiBaseUrl.replace(/\/+$/, '');
  const res = await fetchImpl(`${base}/batches`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${authToken.trim()}`,
    },
    body: JSON.stringify({
      shopId: draft.shopId.trim(),
      gtin: draft.gtin.trim() || undefined,
      productName: draft.productName.trim(),
      category: draft.category.trim(),
      expiryDate: draft.expiryDate,
      dateType: draft.dateType,
      qty: draft.qty,
      listPricePaise: draft.listPricePaise,
      photoBase64: draft.photoBase64,
      capturedBy: draft.capturedBy.trim(),
      confirmed: true,
    }),
  });

  const data = (await res.json()) as { batch?: SavedBatchResult; error?: string };
  if (!res.ok || !data.batch) {
    throw new Error(data.error ?? `Save failed (HTTP ${String(res.status)})`);
  }
  return data.batch;
}

/** Register a pending shop via `POST /shops` (§4.10). */
export async function registerPendingShop(
  input: ShopRegistrationInput,
  apiBaseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ShopOption> {
  const base = apiBaseUrl.replace(/\/+$/, '');
  const res = await fetchImpl(`${base}/shops`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      shopName: input.shopName.trim(),
      shopType: input.shopType,
      fssaiLicence:
        input.shopType === 'team_demo' ? 'none (team demo shop)' : input.fssaiLicence.trim(),
      upiId: input.upiId.trim(),
      coldChainApproved: input.coldChainApproved,
      floorPolicy: {
        minFloorPaise: input.minFloorPaise,
        defaultFloorPaise: input.minFloorPaise,
        defaultFloorBps: input.defaultFloorBps ?? 5000,
        defaultStartDiscountBps: input.defaultStartDiscountBps,
      },
      excludedCategories: input.excludedCategories,
    }),
  });
  const data = (await res.json()) as { shop?: ShopOption; error?: string };
  if (!res.ok || !data.shop) {
    throw new Error(data.error ?? `Registration failed (HTTP ${String(res.status)})`);
  }
  return data.shop;
}

/** Exchange an approved shop's ID and 6-digit PIN for a short-lived session token (§4.10). */
export async function loginShop(
  shopId: string,
  pin: string,
  apiBaseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ShopSessionState> {
  if (!shopId.trim() || !pin.trim()) {
    throw new Error('Select a shop and enter its 6-digit PIN.');
  }
  const base = apiBaseUrl.replace(/\/+$/, '');
  const res = await fetchImpl(`${base}/shops/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ shopId: shopId.trim(), pin: pin.trim() }),
  });
  const data = (await res.json()) as Partial<ShopSessionState> & { error?: string };
  if (!res.ok || !data.token || !data.shop || !data.expiresAt) {
    throw new Error(data.error ?? `Login failed (HTTP ${String(res.status)})`);
  }
  return { token: data.token, expiresAt: data.expiresAt, shop: data.shop };
}
