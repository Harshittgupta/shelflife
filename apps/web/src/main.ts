import './styles.css';
import {
  createEmptyCaptureDraft,
  loginShop,
  registerPendingShop,
  submitBatchCapture,
  type CaptureDraft,
  type DateType,
  type ShopOption,
  type ShopSessionState,
  type ShopType,
} from './capture-logic.js';
import { ocrPacketDate, resizePacketPhoto } from './photo.js';

interface BatchListingItem {
  id: string;
  currentPricePaise: number;
  listPricePaise: number;
  nextPriceDropAtIst: string;
  delistAtIst: string;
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
  listing: BatchListingItem | null;
}

interface ShopClaimItem {
  orderId: string;
  productName: string;
  qty: number;
  totalPaise: number;
  amountTinybars: string;
  asset: string;
  orderStatus: string;
  escrowState: string | null;
  buyerName: string;
  buyerBadge: string | null;
  deadlineIst: string;
  hashscan: {
    escrowAccountUrl: string | null;
    fundingTxUrl: string | null;
    releaseTxUrl: string | null;
    refundTxUrl: string | null;
  };
}

interface BarcodeDetectorLike {
  detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
}

const SESSION_STORAGE_KEY = 'shelflife.shopSession';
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

function formatInr(paise: number): string {
  return `₹${(paise / 100).toFixed(2)}`;
}

function readStoredSession(): ShopSessionState | null {
  try {
    const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ShopSessionState>;
    if (!parsed.token || !parsed.shop?.id || !parsed.expiresAt) return null;
    if (Date.parse(parsed.expiresAt) <= Date.now()) {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
      return null;
    }
    return parsed as ShopSessionState;
  } catch {
    return null;
  }
}

function saveStoredSession(session: ShopSessionState | null): void {
  try {
    if (!session) {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
    } else {
      sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
    }
  } catch {
    // ignore storage errors
  }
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

  let session: ShopSessionState | null = readStoredSession();
  let shops: ShopOption[] = [];
  let batches: BatchItem[] = [];
  let shopClaims: ShopClaimItem[] = [];
  const handoffCodes = new Map<string, string>();
  let handoffNotice = '';
  let handoffError = '';
  let draft: CaptureDraft = createEmptyCaptureDraft(session?.shop.id ?? '', '');
  let listPriceInrText = '';
  let authView: 'login' | 'register' = 'login';
  let loginShopId = session?.shop.id ?? '';
  let loginPin = '';

  let regName = '';
  let regShopType: ShopType = 'pilot';
  let regFssai = '';
  let regUpi = '';
  let regMinFloorInr = '5';
  let regFloorPct = '50';
  let regDiscountPct = '10';
  let regColdChain = false;
  let regExcluded = '';
  let registrationNotice = '';

  let mode: 'scan' | 'manual' = 'scan';
  let statusText = 'Scan barcode + photo or switch to manual entry.';
  let errorText = '';
  let photoBytesLabel = '';
  let productFoundInDb = false;
  let busy = false;

  const apiUrl = (path: string): string => `${API_BASE.replace(/\/+$/, '')}${path}`;

  function clearSession(reason?: string): void {
    session = null;
    saveStoredSession(null);
    batches = [];
    if (reason) {
      errorText = reason;
    }
  }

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

  async function loadBatches(): Promise<void> {
    if (!session) {
      batches = [];
      return;
    }
    try {
      const res = await fetch(apiUrl(`/batches?shopId=${encodeURIComponent(session.shop.id)}`), {
        headers: { Authorization: `Bearer ${session.token}` },
      });
      if (res.status === 401) {
        clearSession('Session expired. Please log in again with your shop PIN.');
        render();
        return;
      }
      const data = (await res.json()) as { batches?: BatchItem[] };
      batches = data.batches ?? [];
    } catch {
      batches = [];
    }
    render();
  }

  async function loadShopClaims(): Promise<void> {
    if (!session) {
      shopClaims = [];
      return;
    }
    try {
      const res = await fetch(apiUrl('/shop/claims'), {
        headers: { Authorization: `Bearer ${session.token}` },
        cache: 'no-store',
      });
      if (res.status === 401) {
        clearSession('Session expired. Please log in again with your shop PIN.');
        render();
        return;
      }
      const data = (await res.json()) as { claims?: ShopClaimItem[] };
      shopClaims = data.claims ?? [];
    } catch {
      shopClaims = [];
    }
    render();
  }

  async function loadShops(): Promise<void> {
    try {
      const res = await fetch(apiUrl('/shops'));
      const data = (await res.json()) as { shops?: ShopOption[] };
      shops = data.shops ?? [];
      if (!loginShopId && shops[0]) {
        loginShopId = shops[0].id;
      }
    } catch {
      shops = [];
    }
    render();
  }

  function renderUnauthenticated(): string {
    const shopOptionsHtml =
      shops.length === 0
        ? '<option value="">No approved active shops yet — register below</option>'
        : shops
            .map(
              (s) =>
                `<option value="${esc(s.id)}" ${s.id === loginShopId ? 'selected' : ''}>${esc(
                  s.name,
                )}${s.badge ? ` (${esc(s.badge)})` : ''}</option>`,
            )
            .join('');

    return `
      <section class="card">
        <div class="row">
          <button type="button" id="tab-login" class="${authView === 'login' ? '' : 'secondary'}">Shop Login (PIN)</button>
          <button type="button" id="tab-register" class="${authView === 'register' ? '' : 'secondary'}">Onboard New Shop</button>
        </div>

        ${
          authView === 'login'
            ? `
          <label for="loginShopSelect">Approved Shop</label>
          <select id="loginShopSelect">${shopOptionsHtml}</select>

          <label for="loginShopIdInput">Or enter Shop ID directly</label>
          <input id="loginShopIdInput" value="${esc(loginShopId)}" placeholder="UUID from approval" />

          <label for="loginPin">6-digit Shop PIN</label>
          <input id="loginPin" type="password" inputmode="numeric" maxlength="6" value="${esc(loginPin)}" placeholder="123456" />

          <div style="margin-top:14px;">
            <button type="button" id="login-btn" ${busy ? 'disabled' : ''}>Log In to Capture Stock</button>
          </div>
          <p class="status">Admin approves pending shops on the <a href="/">dashboard</a> and issues a one-time PIN.</p>
        `
            : `
          <label for="regName">Shop Name</label>
          <input id="regName" value="${esc(regName)}" placeholder="e.g. Lakshmi Kirana Store" />

          <label for="regShopType">Shop Type</label>
          <select id="regShopType">
            <option value="pilot" ${regShopType === 'pilot' ? 'selected' : ''}>Pilot kirana shop</option>
            <option value="team_demo" ${regShopType === 'team_demo' ? 'selected' : ''}>Team demo shop (excluded from pilot counts)</option>
          </select>

          <label for="regFssai">FSSAI Licence Number</label>
          <input
            id="regFssai"
            value="${esc(regShopType === 'team_demo' ? 'none (team demo shop)' : regFssai)}"
            ${regShopType === 'team_demo' ? 'disabled' : ''}
            placeholder="14-digit FSSAI registration or licence number"
          />

          <label for="regUpi">Settlement UPI ID (private — never published on-chain or public listings)</label>
          <input id="regUpi" value="${esc(regUpi)}" placeholder="shopname@bank" />

          <div class="row">
            <div>
              <label for="regFloorPct">Default Floor (% of MRP)</label>
              <input id="regFloorPct" type="number" min="10" max="90" step="1" value="${esc(regFloorPct)}" />
            </div>
            <div>
              <label for="regDiscountPct">Starting Discount (%)</label>
              <input id="regDiscountPct" type="number" min="10" max="70" step="1" value="${esc(regDiscountPct)}" />
            </div>
          </div>

          <label for="regMinFloorInr">Absolute Minimum Floor (₹)</label>
          <input id="regMinFloorInr" type="number" min="1" step="1" value="${esc(regMinFloorInr)}" />

          <label for="regExcluded">Excluded Categories (optional, comma-separated)</label>
          <input id="regExcluded" value="${esc(regExcluded)}" placeholder="e.g. bakery, condiments" />

          <label class="check-row">
            <input id="regColdChain" type="checkbox" ${regColdChain ? 'checked' : ''} />
            <span>Shop has verified cold-chain refrigeration (required for dairy/frozen categories).</span>
          </label>

          <div style="margin-top:14px;">
            <button type="button" id="register-btn" ${busy ? 'disabled' : ''}>Submit Shop Application</button>
          </div>
          ${registrationNotice ? `<p class="status">${esc(registrationNotice)}</p>` : ''}
        `
        }
        ${errorText ? `<p class="status error">${esc(errorText)}</p>` : ''}
      </section>
    `;
  }

  function renderAuthenticated(activeSession: ShopSessionState): string {
    const batchesHtml =
      batches.length === 0
        ? '<p class="status">No batches captured yet for this shop.</p>'
        : batches
            .map((b) => {
              const listingLine = b.listing
                ? `<div class="status" style="margin-top:4px;">Live at <strong>${formatInr(
                    b.listing.currentPricePaise,
                  )}</strong> (MRP ${formatInr(b.listing.listPricePaise)}) · Next drop ${esc(
                    b.listing.nextPriceDropAtIst,
                  )} · Delists ${esc(b.listing.delistAtIst)}</div>`
                : '<div class="status" style="margin-top:4px;">No active listing</div>';
              return `
                <div style="border-top:1px solid #e6ece8; padding-top:10px; margin-top:10px;">
                  <strong>${esc(b.productName)}</strong> (${esc(b.category)}) — Qty ${String(b.qty)}<br/>
                  <small>${esc(b.dateType)}: ${esc(b.expiryDate)} ${b.gtin ? `· GTIN ${esc(b.gtin)}` : ''}</small>
                  ${listingLine}
                  <img class="preview" src="${esc(apiUrl(b.photoUrl))}" alt="Packet evidence" />
                </div>`;
            })
            .join('');

    return `
      <section class="card">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
          <div>
            <strong>${esc(activeSession.shop.name)}</strong>
            ${
              activeSession.shop.badge
                ? `<span class="badge" style="margin-left:6px; background:#fff4db; color:#7a4f00;">${esc(
                    activeSession.shop.badge,
                  )}</span>`
                : ''
            }
            <div class="status" style="margin:2px 0 0;">Shop ID: <code>${esc(activeSession.shop.id)}</code></div>
          </div>
          <button type="button" id="logout-btn" class="secondary" style="width:auto; padding:8px 12px;">Log Out</button>
        </div>
      </section>

      <section class="card">
        <div class="row">
          <button type="button" id="mode-scan" class="${mode === 'scan' ? '' : 'secondary'}">Packet Scan</button>
          <button type="button" id="mode-manual" class="${mode === 'manual' ? '' : 'secondary'}">Manual Entry</button>
        </div>

        <label for="capturedBy">Captured By (Owner / Staff)</label>
        <input id="capturedBy" value="${esc(draft.capturedBy)}" placeholder="e.g. Ramesh" />

        ${
          mode === 'scan'
            ? `
          <label for="gtin">Barcode (GTIN)</label>
          <div class="row">
            <input id="gtin" value="${esc(draft.gtin)}" placeholder="Scan or type EAN-13" />
            <button type="button" id="lookup-btn" class="secondary">Lookup Barcode</button>
          </div>
        `
            : ''
        }

        <label for="photoInput">Packet Photo Evidence ${photoBytesLabel ? `(${esc(photoBytesLabel)})` : ''}</label>
        <input id="photoInput" type="file" accept="image/*" capture="environment" />

        <label for="productName">Product Name</label>
        <input id="productName" value="${esc(draft.productName)}" ${productFoundInDb ? 'readonly' : ''} placeholder="e.g. Parle-G Gold 200g" />

        <label for="category">Category</label>
        <input id="category" value="${esc(draft.category)}" ${productFoundInDb ? 'readonly' : ''} placeholder="e.g. biscuits, snacks, dairy" />

        <div class="row">
          <div>
            <label for="expiryDate">Printed Expiry Date (YYYY-MM-DD)</label>
            <input id="expiryDate" type="date" value="${esc(draft.expiryDate)}" />
          </div>
          <div>
            <label for="dateType">Printed Date Type</label>
            <select id="dateType">
              <option value="best_before" ${draft.dateType === 'best_before' ? 'selected' : ''}>Best Before</option>
              <option value="use_by" ${draft.dateType === 'use_by' ? 'selected' : ''}>Use By</option>
            </select>
          </div>
        </div>

        <div class="row">
          <div>
            <label for="listPriceInr">MRP / List Price (₹)</label>
            <input id="listPriceInr" type="number" min="1" step="0.5" value="${esc(listPriceInrText)}" placeholder="e.g. 40" />
          </div>
          <div>
            <label for="qty">Quantity</label>
            <input id="qty" type="number" min="1" step="1" value="${String(draft.qty)}" />
          </div>
        </div>

        <label class="check-row">
          <input id="confirmed" type="checkbox" ${draft.confirmed ? 'checked' : ''} />
          <span>I visually verified the printed date on the packet.</span>
        </label>

        <div style="margin-top:14px;">
          <button type="button" id="save-btn" ${busy ? 'disabled' : ''}>Confirm, Check Policy &amp; List</button>
        </div>

        <p class="status">${esc(statusText)}</p>
        ${errorText ? `<p class="status error">${esc(errorText)}</p>` : ''}
      </section>

      <section class="card">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
          <h2 style="margin:0; font-size:16px;">Claimed orders (Rail B Escrow)</h2>
          <button type="button" id="refresh-claims-btn" class="secondary" style="width:auto; padding:6px 10px;">Refresh</button>
        </div>
        ${handoffNotice ? `<p class="status" style="color:#0f5132; font-weight:600;">${esc(handoffNotice)}</p>` : ''}
        ${handoffError ? `<p class="status error">${esc(handoffError)}</p>` : ''}
        ${
          shopClaims.length === 0
            ? '<p class="status">No claimed orders for this shop yet.</p>'
            : shopClaims
                .map((c) => {
                  const codeVal = handoffCodes.get(c.orderId) ?? '';
                  const buyerBadge = c.buyerBadge
                    ? ` <span class="badge" style="background:#fff4db; color:#7a4f00;">${esc(c.buyerBadge)}</span>`
                    : '';
                  const paidBadge =
                    c.escrowState === 'Released'
                      ? ' <span class="badge" style="background:#e8f5e9; color:#0f5132;">Paid</span>'
                      : '';
                  const releaseLink = c.hashscan.releaseTxUrl
                    ? ` · <a href="${esc(c.hashscan.releaseTxUrl)}" target="_blank" rel="noopener noreferrer">Release HashScan</a>`
                    : '';
                  const refundLink = c.hashscan.refundTxUrl
                    ? ` · <a href="${esc(c.hashscan.refundTxUrl)}" target="_blank" rel="noopener noreferrer">Refund HashScan</a>`
                    : '';
                  const fundLink = c.hashscan.fundingTxUrl
                    ? ` · <a href="${esc(c.hashscan.fundingTxUrl)}" target="_blank" rel="noopener noreferrer">Fund HashScan</a>`
                    : '';
                  const escrowLink = c.hashscan.escrowAccountUrl
                    ? `<a href="${esc(c.hashscan.escrowAccountUrl)}" target="_blank" rel="noopener noreferrer">Escrow</a>`
                    : '';
                  return `<div style="border-top:1px solid #e6ece8; padding-top:10px; margin-top:10px;">
                    <strong>${esc(c.productName)}</strong> × ${String(c.qty)} (${esc(formatInr(c.totalPaise))})${paidBadge}<br/>
                    <small>Buyer: ${esc(c.buyerName)}${buyerBadge} · Escrow: <strong>${esc(c.escrowState ?? c.orderStatus)}</strong> · Deadline ${esc(c.deadlineIst)} ${escrowLink ? `· ${escrowLink}` : ''}${fundLink}${releaseLink}${refundLink}</small>
                    ${
                      c.escrowState === 'Claimed'
                        ? `<div class="row" style="margin-top:8px;">
                            <input class="handoff-code-input" data-order-id="${esc(c.orderId)}" value="${esc(codeVal)}" placeholder="Enter pickup code (6 digits)" inputmode="numeric" />
                            <button type="button" class="confirm-handoff-btn" data-order-id="${esc(c.orderId)}" ${busy ? 'disabled' : ''}>Confirm Handoff &amp; Release</button>
                          </div>`
                        : ''
                    }
                  </div>`;
                })
                .join('')
        }
      </section>

      <section class="card">
        <h2 style="margin:0 0 8px; font-size:16px;">Your Shop's Batches &amp; Listings</h2>
        ${batchesHtml}
      </section>
    `;
  }

  function render(): void {
    root.innerHTML = `
      <main class="shell">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
          <span class="badge">Hedera testnet · Sepolia testnet</span>
          <a href="/" style="font-size:13px; color:#1f6f43;">Public Dashboard →</a>
        </div>
        <h1 style="margin:8px 0 4px;">ShelfLife Shop Portal</h1>
        <p class="status" style="margin-top:0;">Onboard your kirana shop, sign in with your PIN, and list near-expiry stock with policy &amp; price-curve verification.</p>

        ${session ? renderAuthenticated(session) : renderUnauthenticated()}

        <p class="footer">Prototype only — not a certified food-safety system. No personal data on-chain.</p>
      </main>
    `;

    if (!session) {
      root.querySelector('#tab-login')?.addEventListener('click', () => {
        authView = 'login';
        errorText = '';
        render();
      });
      root.querySelector('#tab-register')?.addEventListener('click', () => {
        authView = 'register';
        errorText = '';
        render();
      });
      root.querySelector<HTMLSelectElement>('#loginShopSelect')?.addEventListener('change', (e) => {
        loginShopId = (e.target as HTMLSelectElement).value;
        render();
      });
      root.querySelector<HTMLInputElement>('#loginShopIdInput')?.addEventListener('input', (e) => {
        loginShopId = (e.target as HTMLInputElement).value;
      });
      root.querySelector<HTMLInputElement>('#loginPin')?.addEventListener('input', (e) => {
        loginPin = (e.target as HTMLInputElement).value;
      });
      root.querySelector('#login-btn')?.addEventListener('click', () => {
        void (async () => {
          busy = true;
          errorText = '';
          render();
          try {
            const nextSession = await loginShop(loginShopId, loginPin, API_BASE);
            session = nextSession;
            saveStoredSession(nextSession);
            loginPin = '';
            draft = createEmptyCaptureDraft(nextSession.shop.id, draft.capturedBy);
            statusText = `Signed in to ${nextSession.shop.name}. Ready to capture stock.`;
            await Promise.all([loadBatches(), loadShopClaims()]);
          } catch (err: unknown) {
            errorText = err instanceof Error ? err.message : 'Login failed';
          } finally {
            busy = false;
            render();
          }
        })();
      });

      root.querySelector<HTMLInputElement>('#regName')?.addEventListener('input', (e) => {
        regName = (e.target as HTMLInputElement).value;
      });
      root.querySelector<HTMLSelectElement>('#regShopType')?.addEventListener('change', (e) => {
        regShopType = (e.target as HTMLSelectElement).value as ShopType;
        render();
      });
      root.querySelector<HTMLInputElement>('#regFssai')?.addEventListener('input', (e) => {
        regFssai = (e.target as HTMLInputElement).value;
      });
      root.querySelector<HTMLInputElement>('#regUpi')?.addEventListener('input', (e) => {
        regUpi = (e.target as HTMLInputElement).value;
      });
      root.querySelector<HTMLInputElement>('#regFloorPct')?.addEventListener('input', (e) => {
        regFloorPct = (e.target as HTMLInputElement).value;
      });
      root.querySelector<HTMLInputElement>('#regMinFloorInr')?.addEventListener('input', (e) => {
        regMinFloorInr = (e.target as HTMLInputElement).value;
      });
      root.querySelector<HTMLInputElement>('#regDiscountPct')?.addEventListener('input', (e) => {
        regDiscountPct = (e.target as HTMLInputElement).value;
      });
      root.querySelector<HTMLInputElement>('#regExcluded')?.addEventListener('input', (e) => {
        regExcluded = (e.target as HTMLInputElement).value;
      });
      root.querySelector<HTMLInputElement>('#regColdChain')?.addEventListener('change', (e) => {
        regColdChain = (e.target as HTMLInputElement).checked;
      });
      root.querySelector('#register-btn')?.addEventListener('click', () => {
        void (async () => {
          busy = true;
          errorText = '';
          registrationNotice = '';
          render();
          try {
            const minFloorPaise = Math.max(100, Math.round(Number(regMinFloorInr || '5') * 100));
            const defaultFloorBps = Math.min(
              9000,
              Math.max(1000, Math.round(Number(regFloorPct || '50') * 100)),
            );
            const discountBps = Math.max(1000, Math.round(Number(regDiscountPct || '10') * 100));
            const created = await registerPendingShop(
              {
                shopName: regName,
                shopType: regShopType,
                fssaiLicence: regFssai,
                upiId: regUpi,
                coldChainApproved: regColdChain,
                minFloorPaise,
                defaultFloorBps,
                defaultStartDiscountBps: discountBps,
                excludedCategories: regExcluded
                  .split(',')
                  .map((s) => s.trim().toLowerCase())
                  .filter(Boolean),
              },
              API_BASE,
            );
            loginShopId = created.id;
            registrationNotice = `Application submitted (status: ${created.status}, Shop ID: ${created.id}). Ask the operator to approve it on the Dashboard (/) and share your one-time PIN.`;
            regName = '';
            regFssai = '';
            regUpi = '';
            regExcluded = '';
          } catch (err: unknown) {
            errorText = err instanceof Error ? err.message : 'Shop registration failed';
          } finally {
            busy = false;
            render();
          }
        })();
      });
      return;
    }

    root.querySelector('#logout-btn')?.addEventListener('click', () => {
      clearSession();
      statusText = 'Signed out.';
      render();
    });
    root.querySelector('#mode-scan')?.addEventListener('click', () => {
      mode = 'scan';
      render();
    });
    root.querySelector('#mode-manual')?.addEventListener('click', () => {
      mode = 'manual';
      render();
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
    root.querySelector<HTMLInputElement>('#listPriceInr')?.addEventListener('input', (e) => {
      listPriceInrText = (e.target as HTMLInputElement).value;
      const num = Number(listPriceInrText);
      draft.listPricePaise = Number.isFinite(num) && num > 0 ? Math.round(num * 100) : 0;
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
      if (!session) return;
      const activeSession = session;
      void (async () => {
        busy = true;
        errorText = '';
        render();
        try {
          draft.shopId = activeSession.shop.id;
          const saved = await submitBatchCapture(draft, API_BASE, activeSession.token);
          statusText = saved.listing
            ? `Saved batch ${saved.id} & listed live at ${formatInr(saved.listing.currentPricePaise)} (delists ${saved.listing.delistAtIst}).`
            : `Saved batch ${saved.id}.`;
          draft = createEmptyCaptureDraft(activeSession.shop.id, draft.capturedBy);
          listPriceInrText = '';
          photoBytesLabel = '';
          productFoundInDb = false;
          await Promise.all([loadBatches(), loadShopClaims()]);
        } catch (err: unknown) {
          errorText = err instanceof Error ? err.message : 'Failed to save batch';
        } finally {
          busy = false;
          render();
        }
      })();
    });

    root.querySelector('#refresh-claims-btn')?.addEventListener('click', () => {
      void loadShopClaims();
    });
    root.querySelectorAll<HTMLInputElement>('.handoff-code-input').forEach((inp) => {
      inp.addEventListener('input', () => {
        const orderId = inp.getAttribute('data-order-id') ?? '';
        if (orderId) handoffCodes.set(orderId, inp.value);
      });
    });
    root.querySelectorAll<HTMLButtonElement>('.confirm-handoff-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!session) return;
        const activeSession = session;
        const orderId = btn.getAttribute('data-order-id') ?? '';
        const pickupCode = (handoffCodes.get(orderId) ?? '').trim();
        if (!orderId || !pickupCode) {
          handoffError = 'Enter the buyer 6-digit pickup code first.';
          render();
          return;
        }
        void (async () => {
          busy = true;
          handoffError = '';
          handoffNotice = '';
          render();
          try {
            const res = await fetch(apiUrl(`/orders/${encodeURIComponent(orderId)}/handoff`), {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${activeSession.token}`,
              },
              body: JSON.stringify({ pickupCode, buyerConfirmed: true }),
            });
            const body = (await res.json()) as {
              escrowState?: string;
              releaseTxId?: string | null;
              error?: string;
            };
            if (!res.ok) {
              throw new Error(body.error ?? `Handoff failed (HTTP ${String(res.status)})`);
            }
            handoffCodes.delete(orderId);
            handoffNotice = `Paid · Escrow ${body.escrowState ?? 'Released'}${body.releaseTxId ? ` (Release tx ${body.releaseTxId})` : ''}.`;
            await Promise.all([loadBatches(), loadShopClaims()]);
          } catch (err: unknown) {
            handoffError = err instanceof Error ? err.message : 'Handoff failed';
          } finally {
            busy = false;
            render();
          }
        })();
      });
    });
  }

  render();
  void loadShops();
  if (session) {
    void Promise.all([loadBatches(), loadShopClaims()]);
  }
}

initApp();
