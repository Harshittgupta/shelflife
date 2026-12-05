import './styles.css';
import {
  createEmptyCaptureDraft,
  submitBatchCapture,
  type CaptureDraft,
  type DateType,
} from './capture-logic.js';
import { ocrPacketDate, resizePacketPhoto } from './photo.js';

interface ShopOption {
  id: string;
  ensLabel: string | null;
  status: string;
}

interface BatchItem {
  id: string;
  productName: string;
  category: string;
  gtin: string | null;
  expiryDate: string;
  dateType: DateType;
  qty: number;
  photoUrl: string;
}

interface BarcodeDetectorLike {
  detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
}

const API_BASE =
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.['VITE_API_URL'] ??
  '';

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function detectBarcodeFromBlob(blob: Blob): Promise<string | null> {
  const DetectorCtor = (
    globalThis as unknown as {
      BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike;
    }
  ).BarcodeDetector;
  if (!DetectorCtor) return null;

  const bitmap = await createImageBitmap(blob);
  try {
    const detector = new DetectorCtor({
      formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'],
    });
    const hits = await detector.detect(bitmap);
    return hits[0]?.rawValue?.trim() || null;
  } catch {
    return null;
  } finally {
    bitmap.close();
  }
}

function initApp(): void {
  const foundRoot = document.querySelector<HTMLDivElement>('#app');
  if (!foundRoot) return;
  const root: HTMLDivElement = foundRoot;

  if ('serviceWorker' in navigator) {
    void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  }

  let shops: ShopOption[] = [];
  let batches: BatchItem[] = [];
  let draft: CaptureDraft = createEmptyCaptureDraft();
  let mode: 'scan' | 'manual' = 'scan';
  let statusText = 'Scan barcode + photo or switch to manual entry.';
  let errorText = '';
  let photoBytesLabel = '';
  let productFoundInDb = false;
  let busy = false;

  const apiUrl = (path: string): string => `${API_BASE.replace(/\/+$/, '')}${path}`;

  async function lookupProduct(gtin: string): Promise<void> {
    if (!gtin.trim()) return;
    statusText = 'Looking up barcode in ShelfLife products table...';
    render();
    try {
      const res = await fetch(apiUrl(`/products/lookup?gtin=${encodeURIComponent(gtin.trim())}`));
      const data = (await res.json()) as {
        found: boolean;
        product: { name: string; category: string } | null;
      };
      if (data.found && data.product) {
        draft.productName = data.product.name;
        draft.category = data.product.category;
        productFoundInDb = true;
        statusText = `Matched known product: ${data.product.name}`;
      } else {
        productFoundInDb = false;
        statusText = 'New barcode: enter product name and category to save it.';
      }
    } catch {
      statusText = 'Product lookup failed; enter product name manually.';
    }
    render();
  }

  async function loadBatches(shopId: string): Promise<void> {
    if (!shopId) {
      batches = [];
      return;
    }
    try {
      const res = await fetch(apiUrl(`/batches?shopId=${encodeURIComponent(shopId)}`));
      const data = (await res.json()) as { batches?: BatchItem[] };
      batches = data.batches ?? [];
    } catch {
      batches = [];
    }
    render();
  }

  async function loadShops(): Promise<void> {
    try {
      const res = await fetch(apiUrl('/shops'));
      const data = (await res.json()) as { shops?: ShopOption[] };
      shops = data.shops ?? [];
      if (!draft.shopId && shops[0]) {
        draft.shopId = shops[0].id;
        await loadBatches(draft.shopId);
      }
    } catch {
      shops = [];
    }
    render();
  }

  function render(): void {
    const shopOptionsHtml =
      shops.length === 0
        ? '<option value="">No active shops approved yet</option>'
        : shops
            .map(
              (s) =>
                `<option value="${esc(s.id)}" ${s.id === draft.shopId ? 'selected' : ''}>${esc(
                  s.ensLabel ?? s.id,
                )}</option>`,
            )
            .join('');

    const batchesHtml =
      batches.length === 0
        ? '<p class="status">No batches captured yet for this shop.</p>'
        : batches
            .map(
              (b) => `
            <div style="border-top:1px solid #e6ece8; padding-top:10px; margin-top:10px;">
              <strong>${esc(b.productName)}</strong> (${esc(b.category)}) — Qty ${String(b.qty)}<br/>
              <small>${esc(b.dateType)}: ${esc(b.expiryDate)} ${b.gtin ? `· GTIN ${esc(b.gtin)}` : ''}</small><br/>
              <img class="preview" src="${esc(apiUrl(b.photoUrl))}" alt="Packet evidence" />
            </div>`,
            )
            .join('');

    root.innerHTML = `
      <main class="shell">
        <span class="badge">Hedera testnet · Sepolia testnet</span>
        <h1 style="margin:8px 0 4px;">ShelfLife Shop Capture</h1>
        <p class="status" style="margin-top:0;">Capture near-expiry packets with photo evidence. Owner must confirm date before saving.</p>

        <section class="card">
          <div class="row">
            <button type="button" id="mode-scan" class="${mode === 'scan' ? '' : 'secondary'}">Packet Scan</button>
            <button type="button" id="mode-manual" class="${mode === 'manual' ? '' : 'secondary'}">Manual Entry</button>
          </div>

          <label for="shopId">Active Shop</label>
          <select id="shopId">${shopOptionsHtml}</select>

          <label for="capturedBy">Captured By (Owner / Staff)</label>
          <input id="capturedBy" value="${esc(draft.capturedBy)}" placeholder="e.g. Ramesh" />

          ${
            mode === 'scan'
              ? `
            <label for="gtin">Barcode (GTIN)</label>
            <div class="row">
              <input id="gtin" value="${esc(draft.gtin)}" placeholder="Scan or type barcode" />
              <button type="button" id="lookup-btn" class="secondary" style="max-width:110px;">Lookup</button>
            </div>`
              : `<label for="gtin">Barcode (optional in manual fallback)</label>
                 <input id="gtin" value="${esc(draft.gtin)}" placeholder="Optional GTIN" />`
          }

          <label for="photoInput">${
            mode === 'scan'
              ? 'Packet Photo (barcode + printed date)'
              : 'Packet Photo (required evidence)'
          }</label>
          <input id="photoInput" type="file" accept="image/*" capture="environment" />
          ${
            draft.photoBase64
              ? `<img class="preview" src="data:image/jpeg;base64,${draft.photoBase64}" alt="Captured packet" />
                 <div class="status">Resized photo: ${esc(photoBytesLabel)}</div>`
              : ''
          }

          <label for="productName">Product Name ${productFoundInDb ? '(matched)' : ''}</label>
          <input id="productName" value="${esc(draft.productName)}" placeholder="e.g. Amul Gold Milk 500ml" />

          <label for="category">Category</label>
          <input id="category" value="${esc(draft.category)}" placeholder="e.g. bakery, dairy, snacks" />

          <div class="row">
            <div>
              <label for="expiryDate">Printed Expiry Date (Editable)</label>
              <input id="expiryDate" type="date" value="${esc(draft.expiryDate)}" />
            </div>
            <div>
              <label for="dateType">Date Type</label>
              <select id="dateType">
                <option value="best_before" ${draft.dateType === 'best_before' ? 'selected' : ''}>Best Before</option>
                <option value="use_by" ${draft.dateType === 'use_by' ? 'selected' : ''}>Use By</option>
              </select>
            </div>
          </div>

          <label for="qty">Quantity</label>
          <input id="qty" type="number" min="1" step="1" value="${String(draft.qty)}" />

          <label class="check-row">
            <input id="confirmed" type="checkbox" ${draft.confirmed ? 'checked' : ''} />
            <span>I visually verified the printed date on the packet.</span>
          </label>

          <div style="margin-top:14px;">
            <button type="button" id="save-btn" ${busy ? 'disabled' : ''}>Confirm &amp; Save Batch</button>
          </div>

          <p class="status">${esc(statusText)}</p>
          ${errorText ? `<p class="status error">${esc(errorText)}</p>` : ''}
        </section>

        <section class="card">
          <h2 style="margin:0 0 8px; font-size:16px;">Captured Batches</h2>
          ${batchesHtml}
        </section>

        <p class="footer">Prototype only — not a certified food-safety system. No personal data on-chain.</p>
      </main>
    `;

    root.querySelector('#mode-scan')?.addEventListener('click', () => {
      mode = 'scan';
      render();
    });
    root.querySelector('#mode-manual')?.addEventListener('click', () => {
      mode = 'manual';
      render();
    });

    root.querySelector<HTMLSelectElement>('#shopId')?.addEventListener('change', (e) => {
      draft.shopId = (e.target as HTMLSelectElement).value;
      void loadBatches(draft.shopId);
    });
    root.querySelector<HTMLInputElement>('#capturedBy')?.addEventListener('input', (e) => {
      draft.capturedBy = (e.target as HTMLInputElement).value;
    });
    root.querySelector<HTMLInputElement>('#gtin')?.addEventListener('input', (e) => {
      draft.gtin = (e.target as HTMLInputElement).value;
      productFoundInDb = false;
    });
    root.querySelector('#lookup-btn')?.addEventListener('click', () => {
      void lookupProduct(draft.gtin);
    });
    root.querySelector<HTMLInputElement>('#productName')?.addEventListener('input', (e) => {
      draft.productName = (e.target as HTMLInputElement).value;
    });
    root.querySelector<HTMLInputElement>('#category')?.addEventListener('input', (e) => {
      draft.category = (e.target as HTMLInputElement).value;
    });
    root.querySelector<HTMLInputElement>('#expiryDate')?.addEventListener('input', (e) => {
      draft.expiryDate = (e.target as HTMLInputElement).value;
    });
    root.querySelector<HTMLSelectElement>('#dateType')?.addEventListener('change', (e) => {
      draft.dateType = (e.target as HTMLSelectElement).value as DateType;
    });
    root.querySelector<HTMLInputElement>('#qty')?.addEventListener('input', (e) => {
      draft.qty = Number((e.target as HTMLInputElement).value);
    });
    root.querySelector<HTMLInputElement>('#confirmed')?.addEventListener('change', (e) => {
      draft.confirmed = (e.target as HTMLInputElement).checked;
    });

    root.querySelector<HTMLInputElement>('#photoInput')?.addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      void (async () => {
        busy = true;
        errorText = '';
        statusText = 'Resizing photo (~200 KB) and scanning barcode/date...';
        render();

        try {
          const resized = await resizePacketPhoto(file);
          draft.photoBase64 = resized.base64;
          photoBytesLabel = `${String(Math.round(resized.bytes / 1024))} KB`;

          if (mode === 'scan') {
            if (!draft.gtin) {
              const detectedGtin = await detectBarcodeFromBlob(file);
              if (detectedGtin) {
                draft.gtin = detectedGtin;
                await lookupProduct(detectedGtin);
              }
            }
            const ocr = await ocrPacketDate(resized.blob);
            if (ocr.candidateDate) {
              draft.expiryDate = ocr.candidateDate;
              statusText = `OCR proposed ${ocr.candidateDate}. Edit if needed and press Confirm.`;
            } else {
              statusText = 'Photo attached. No date recognized — enter expiry date and Confirm.';
            }
          } else {
            statusText = 'Manual photo attached. Enter details and press Confirm.';
          }
        } catch (err: unknown) {
          errorText = err instanceof Error ? err.message : 'Photo processing failed';
        } finally {
          busy = false;
          render();
        }
      })();
    });

    root.querySelector('#save-btn')?.addEventListener('click', () => {
      void (async () => {
        busy = true;
        errorText = '';
        render();
        try {
          const saved = await submitBatchCapture(draft, API_BASE);
          statusText = `Saved batch ${saved.id}`;
          const keepShop = draft.shopId;
          const keepBy = draft.capturedBy;
          draft = createEmptyCaptureDraft(keepShop, keepBy);
          photoBytesLabel = '';
          productFoundInDb = false;
          await loadBatches(keepShop);
        } catch (err: unknown) {
          errorText = err instanceof Error ? err.message : 'Failed to save batch';
        } finally {
          busy = false;
          render();
        }
      })();
    });
  }

  render();
  void loadShops();
}

initApp();
