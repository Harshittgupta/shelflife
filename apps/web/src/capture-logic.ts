export type DateType = 'use_by' | 'best_before';

export interface CaptureDraft {
  shopId: string;
  gtin: string;
  productName: string;
  category: string;
  expiryDate: string;
  dateType: DateType;
  qty: number;
  photoBase64: string;
  capturedBy: string;
  confirmed: boolean;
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
  if (!draft.photoBase64.trim()) {
    return 'A packet photo is required as evidence.';
  }
  return null;
}

/**
 * Submit a confirmed batch capture to `POST /batches` (§4.1).
 * Never sends a request if `draft.confirmed !== true`.
 */
export async function submitBatchCapture(
  draft: CaptureDraft,
  apiBaseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ id: string }> {
  const err = validateCaptureDraft(draft);
  if (err !== null) {
    throw new Error(err);
  }

  const base = apiBaseUrl.replace(/\/+$/, '');
  const res = await fetchImpl(`${base}/batches`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      shopId: draft.shopId.trim(),
      gtin: draft.gtin.trim() || undefined,
      productName: draft.productName.trim(),
      category: draft.category.trim(),
      expiryDate: draft.expiryDate,
      dateType: draft.dateType,
      qty: draft.qty,
      photoBase64: draft.photoBase64,
      capturedBy: draft.capturedBy.trim(),
      confirmed: true,
    }),
  });

  const data = (await res.json()) as { batch?: { id: string }; error?: string };
  if (!res.ok || !data.batch) {
    throw new Error(data.error ?? `Save failed (HTTP ${String(res.status)})`);
  }
  return data.batch;
}
