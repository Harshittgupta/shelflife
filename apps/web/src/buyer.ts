import './styles.css';

interface BuyerView {
  id: string;
  name: string;
  type: 'hostel' | 'ngo' | 'household';
  buyerType: 'pilot' | 'team_demo';
  badge: string | null;
  status: string;
  hederaAccount: string | null;
  dailyLimitPaise: number;
  spentTodayPaise: number;
  rules: {
    categories: string[];
    maxPricePerUnitPaise: number;
    minQty: number;
    maxQty?: number;
    dailyBudgetPaise: number;
  };
}

interface BuyerOrderView {
  orderId: string;
  listingId: string;
  productName: string;
  category: string;
  qty: number;
  pricePaise: number;
  totalPaise: number;
  amountTinybars: string;
  asset: string;
  orderStatus: string;
  escrowAccount: string | null;
  escrowState: string | null;
  shopName: string;
  shopBadge: string | null;
  buyerName: string;
  buyerBadge: string | null;
  deadlineIst: string;
  pickupCode: string | null;
  hashscan: {
    escrowAccountUrl: string | null;
    createTxUrl: string | null;
    associateTxUrl: string | null;
    fundingTxUrl: string | null;
    releaseTxUrl: string | null;
    refundTxUrl: string | null;
  };
}

interface BuyerListingVerdictView {
  listingId: string;
  shopName: string;
  shopBadge: string | null;
  productName: string;
  category: string;
  qty: number;
  currentPricePaise: number;
  listPricePaise: number;
  totalLotPaise: number;
  eligible: boolean;
  matchQty: number;
  lotValuePaise: number;
  reason: string;
}

const API_BASE =
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.['VITE_API_URL'] ??
  '';

const apiUrl = (path: string): string => `${API_BASE.replace(/\/+$/, '')}${path}`;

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

function formatHbar(tinybars: string): string {
  const v = BigInt(tinybars || '0');
  const whole = v / 100_000_000n;
  const frac = (v % 100_000_000n).toString().padStart(8, '0').replace(/0+$/, '');
  return frac ? `${whole.toString()}.${frac} HBAR` : `${whole.toString()} HBAR`;
}

function initBuyerApp(): void {
  const foundRoot = document.querySelector<HTMLDivElement>('#app');
  if (!foundRoot) return;
  const root: HTMLDivElement = foundRoot;

  let buyers: BuyerView[] = [];
  let selectedBuyerId = '';
  let orders: BuyerOrderView[] = [];
  let availableListings: BuyerListingVerdictView[] = [];
  let viewTab: 'orders' | 'register' = 'orders';
  let busy = false;
  let errorText = '';
  let statusNotice = '';

  // Registration state
  let regName = '';
  let regType: 'hostel' | 'ngo' | 'household' = 'hostel';
  let regBuyerType: 'pilot' | 'team_demo' = 'pilot';
  let regHederaAccount = '';
  let regCategories = 'staples, bakery, biscuits';
  let regMaxPriceInr = '500';
  let regMinQty = '1';
  let regDailyBudgetInr = '5000';

  async function loadBuyers(): Promise<void> {
    try {
      const res = await fetch(apiUrl('/buyers'), { cache: 'no-store' });
      const data = (await res.json()) as { buyers?: BuyerView[] };
      buyers = data.buyers ?? [];
      if (!selectedBuyerId && buyers[0]) {
        selectedBuyerId = buyers[0].id;
      }
      if (selectedBuyerId) {
        await Promise.all([loadOrders(selectedBuyerId), loadMatches(selectedBuyerId)]);
      }
    } catch {
      buyers = [];
    }
    render();
  }

  async function loadMatches(buyerId: string): Promise<void> {
    if (!buyerId) {
      availableListings = [];
      return;
    }
    try {
      const res = await fetch(apiUrl(`/buyers/${encodeURIComponent(buyerId)}/matches`), {
        cache: 'no-store',
      });
      const data = (await res.json()) as { listings?: BuyerListingVerdictView[] };
      availableListings = data.listings ?? [];
    } catch {
      availableListings = [];
    }
    render();
  }

  async function loadOrders(buyerId: string): Promise<void> {
    if (!buyerId) {
      orders = [];
      return;
    }
    try {
      const res = await fetch(apiUrl(`/buyers/${encodeURIComponent(buyerId)}/orders`), {
        cache: 'no-store',
      });
      const data = (await res.json()) as { orders?: BuyerOrderView[] };
      orders = data.orders ?? [];
    } catch {
      orders = [];
    }
    render();
  }

  async function runBuyerAgentNow(buyerId: string): Promise<void> {
    if (!buyerId || busy) return;
    busy = true;
    errorText = '';
    statusNotice = 'Evaluating active listings and creating/funding Hedera escrow if eligible...';
    render();
    try {
      const res = await fetch(apiUrl(`/buyers/${encodeURIComponent(buyerId)}/run`), {
        method: 'POST',
      });
      const data = (await res.json()) as {
        createdClaims?: Array<{
          orderId: string;
          qty: number;
          totalPaise: number;
          escrowAccount: string | null;
          escrowState: string;
        }>;
        errors?: Array<{ message: string }>;
        listings?: BuyerListingVerdictView[];
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error ?? `Agent run failed (HTTP ${String(res.status)})`);
      }
      if (data.listings) {
        availableListings = data.listings;
      }
      const errs = data.errors ?? [];
      const created = data.createdClaims ?? [];
      if (errs.length > 0) {
        errorText = errs.map((e) => e.message).join('; ');
      }
      const firstClaim = created[0];
      if (firstClaim) {
        statusNotice = `Claimed ${String(firstClaim.qty)} units (${formatInr(firstClaim.totalPaise)}) -> Escrow ${firstClaim.escrowAccount ?? ''} (${firstClaim.escrowState}).`;
      } else if (!errorText) {
        statusNotice = 'No eligible listings matched this buyer yet (see verdicts below).';
      }
      await loadOrders(buyerId);
    } catch (err: unknown) {
      errorText = err instanceof Error ? err.message : 'Run my agent failed';
    } finally {
      busy = false;
      render();
    }
  }

  function render(): void {
    const selected = buyers.find((b) => b.id === selectedBuyerId) ?? null;
    const buyerOptionsHtml =
      buyers.length === 0
        ? '<option value="">No approved active buyers yet — onboard below</option>'
        : buyers
            .map(
              (b) =>
                `<option value="${esc(b.id)}" ${b.id === selectedBuyerId ? 'selected' : ''}>${esc(
                  b.name,
                )} (${esc(b.type)})${b.badge ? ` — ${esc(b.badge)}` : ''}</option>`,
            )
            .join('');

    const ordersHtml =
      orders.length === 0
        ? '<p class="status">No orders claimed yet for this buyer.</p>'
        : orders
            .map((o) => {
              const links = [
                o.hashscan.escrowAccountUrl
                  ? `<a href="${esc(o.hashscan.escrowAccountUrl)}" target="_blank" rel="noopener noreferrer">Escrow</a>`
                  : '',
                o.hashscan.createTxUrl
                  ? `<a href="${esc(o.hashscan.createTxUrl)}" target="_blank" rel="noopener noreferrer">Create</a>`
                  : '',
                o.hashscan.fundingTxUrl
                  ? `<a href="${esc(o.hashscan.fundingTxUrl)}" target="_blank" rel="noopener noreferrer">Fund</a>`
                  : '',
                o.hashscan.releaseTxUrl
                  ? `<a href="${esc(o.hashscan.releaseTxUrl)}" target="_blank" rel="noopener noreferrer">Release</a>`
                  : '',
                o.hashscan.refundTxUrl
                  ? `<a href="${esc(o.hashscan.refundTxUrl)}" target="_blank" rel="noopener noreferrer">Refund</a>`
                  : '',
              ]
                .filter(Boolean)
                .join(' · ');

              return `<div style="border-top:1px solid #e6ece8; padding-top:10px; margin-top:10px;">
                <div>
                  <strong>${esc(o.productName)}</strong> × ${String(o.qty)} — ${esc(formatInr(o.totalPaise))} (${esc(formatHbar(o.amountTinybars))})
                </div>
                <div class="status" style="margin:4px 0 0;">
                  Shop: ${esc(o.shopName)}${o.shopBadge ? ` <span class="badge" style="background:#fff4db; color:#7a4f00;">${esc(o.shopBadge)}</span>` : ''} · Escrow state: <strong>${esc(o.escrowState ?? o.orderStatus)}</strong> · Deadline: <code>${esc(o.deadlineIst)}</code>
                </div>
                ${
                  o.pickupCode
                    ? `<div style="margin:8px 0; padding:8px 12px; background:#eaf6ee; border:1px solid #1f6f43; border-radius:8px;">
                        Pickup Code (give to shop on collection): <strong style="font-size:18px; letter-spacing:2px;"><code>${esc(o.pickupCode)}</code></strong>
                      </div>`
                    : ''
                }
                ${links ? `<div class="status" style="margin-top:4px;">HashScan: ${links}</div>` : ''}
              </div>`;
            })
            .join('');

    root.innerHTML = `
      <main class="shell">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
          <span class="badge">Hedera testnet · Rail B Escrow</span>
          <div style="display:flex; gap:12px;">
            <a href="/" style="font-size:13px; color:#1f6f43;">Dashboard →</a>
            <a href="/shop" style="font-size:13px; color:#1f6f43;">Shop Portal →</a>
          </div>
        </div>
        <h1 style="margin:8px 0 4px;">ShelfLife Buyer Portal</h1>
        <p class="status" style="margin-top:0;">Autonomous Rail B buyers claim discounted stock above ₹1,000 through Hedera 2-of-3 escrow and receive one-time pickup codes.</p>

        <section class="card">
          <div class="row">
            <button type="button" id="tab-orders" class="${viewTab === 'orders' ? '' : 'secondary'}">My orders &amp; agent</button>
            <button type="button" id="tab-register" class="${viewTab === 'register' ? '' : 'secondary'}">Onboard New Buyer</button>
          </div>

          ${
            viewTab === 'orders'
              ? `
            <label for="buyerSelect">Active Approved Buyer</label>
            <select id="buyerSelect">${buyerOptionsHtml}</select>
            ${
              selected
                ? `<div class="status" style="margin-top:8px;">
                    <strong>${esc(selected.name)}</strong>
                    ${selected.badge ? `<span class="badge" style="background:#fff4db; color:#7a4f00; margin-left:6px;">${esc(selected.badge)}</span>` : ''}
                    <br/>Categories: <code>${esc(selected.rules.categories.join(', ') || '*')}</code> · Max/unit: ${esc(formatInr(selected.rules.maxPricePerUnitPaise))} · Min qty: ${String(selected.rules.minQty)}
                    <br/>Daily budget: ${esc(formatInr(selected.rules.dailyBudgetPaise))} (Spent today: ${esc(formatInr(selected.spentTodayPaise))})${selected.hederaAccount ? ` · Hedera: <code>${esc(selected.hederaAccount)}</code>` : ''}
                  </div>`
                : ''
            }
            <div class="row" style="margin-top:12px;">
              <button type="button" id="run-buyer-agent-btn" ${!selectedBuyerId || busy ? 'disabled' : ''}>Run my agent now</button>
              <button type="button" id="refresh-orders-btn" class="secondary" ${busy ? 'disabled' : ''}>Refresh</button>
            </div>
            <h2 style="margin:16px 0 6px; font-size:16px;">My orders</h2>
            ${ordersHtml}
            <h2 style="margin:18px 0 6px; font-size:16px;">Available listings</h2>
            ${
              availableListings.length === 0
                ? '<p class="status">No active listings right now.</p>'
                : availableListings
                    .map((item) => {
                      const shopBadge = item.shopBadge
                        ? ` <span class="badge" style="background:#fff4db; color:#7a4f00;">${esc(item.shopBadge)}</span>`
                        : '';
                      const verdictBadge = item.eligible
                        ? '<span class="badge" style="background:#e8f5e9; color:#0f5132;">Eligible now</span>'
                        : '<span class="badge" style="background:#f1f3f5; color:#495057;">Not matched</span>';
                      return `<div style="border-top:1px solid #e6ece8; padding-top:8px; margin-top:8px;">
                        <strong>${esc(item.productName)}</strong> (${esc(item.category)}) · ${esc(item.shopName)}${shopBadge} ${verdictBadge}<br/>
                        <small>Qty ${String(item.qty)} · Live ${esc(formatInr(item.currentPricePaise))}/unit (Lot ${esc(formatInr(item.totalLotPaise))})</small><br/>
                        <small style="color:${item.eligible ? '#0f5132' : '#6c757d'};">${esc(item.reason)}</small>
                      </div>`;
                    })
                    .join('')
            }
          `
              : `
            <label for="regName">Buyer Name</label>
            <input id="regName" value="${esc(regName)}" placeholder="e.g. St. Xavier Hostel Kitchen" />

            <div class="row">
              <div>
                <label for="regType">Category Type</label>
                <select id="regType">
                  <option value="hostel" ${regType === 'hostel' ? 'selected' : ''}>Hostel</option>
                  <option value="ngo" ${regType === 'ngo' ? 'selected' : ''}>NGO</option>
                  <option value="household" ${regType === 'household' ? 'selected' : ''}>Household</option>
                </select>
              </div>
              <div>
                <label for="regBuyerType">Buyer Ownership</label>
                <select id="regBuyerType">
                  <option value="pilot" ${regBuyerType === 'pilot' ? 'selected' : ''}>Pilot buyer</option>
                  <option value="team_demo" ${regBuyerType === 'team_demo' ? 'selected' : ''}>Team demo buyer (internal)</option>
                </select>
              </div>
            </div>

            <label for="regHederaAccount">Buyer Hedera Account ID (optional)</label>
            <input id="regHederaAccount" value="${esc(regHederaAccount)}" placeholder="e.g. 0.0.11747967" />

            <label for="regCategories">Allowed Categories (comma-separated)</label>
            <input id="regCategories" value="${esc(regCategories)}" />

            <div class="row">
              <div>
                <label for="regMaxPriceInr">Max Price per Unit (₹)</label>
                <input id="regMaxPriceInr" type="number" min="1" step="1" value="${esc(regMaxPriceInr)}" />
              </div>
              <div>
                <label for="regMinQty">Min Qty</label>
                <input id="regMinQty" type="number" min="1" step="1" value="${esc(regMinQty)}" />
              </div>
            </div>

            <label for="regDailyBudgetInr">Daily Budget Cap (₹)</label>
            <input id="regDailyBudgetInr" type="number" min="1" step="1" value="${esc(regDailyBudgetInr)}" />

            <div style="margin-top:14px;">
              <button type="button" id="register-buyer-btn" ${busy ? 'disabled' : ''}>Submit Buyer Application</button>
            </div>
          `
          }
          ${statusNotice ? `<p class="status">${esc(statusNotice)}</p>` : ''}
          ${errorText ? `<p class="status error">${esc(errorText)}</p>` : ''}
        </section>

        <p class="footer">Prototype only — Hedera testnet escrow. Only code hashes are persisted in DB/HCS.</p>
      </main>
    `;

    root.querySelector('#tab-orders')?.addEventListener('click', () => {
      viewTab = 'orders';
      errorText = '';
      render();
    });
    root.querySelector('#tab-register')?.addEventListener('click', () => {
      viewTab = 'register';
      errorText = '';
      render();
    });
    root.querySelector<HTMLSelectElement>('#buyerSelect')?.addEventListener('change', (e) => {
      selectedBuyerId = (e.target as HTMLSelectElement).value;
      void Promise.all([loadOrders(selectedBuyerId), loadMatches(selectedBuyerId)]);
    });
    root.querySelector('#run-buyer-agent-btn')?.addEventListener('click', () => {
      void runBuyerAgentNow(selectedBuyerId);
    });
    root.querySelector('#refresh-orders-btn')?.addEventListener('click', () => {
      void loadBuyers();
    });

    root.querySelector<HTMLInputElement>('#regName')?.addEventListener('input', (e) => {
      regName = (e.target as HTMLInputElement).value;
    });
    root.querySelector<HTMLSelectElement>('#regType')?.addEventListener('change', (e) => {
      regType = (e.target as HTMLSelectElement).value as 'hostel' | 'ngo' | 'household';
    });
    root.querySelector<HTMLSelectElement>('#regBuyerType')?.addEventListener('change', (e) => {
      regBuyerType = (e.target as HTMLSelectElement).value as 'pilot' | 'team_demo';
    });
    root.querySelector<HTMLInputElement>('#regHederaAccount')?.addEventListener('input', (e) => {
      regHederaAccount = (e.target as HTMLInputElement).value;
    });
    root.querySelector<HTMLInputElement>('#regCategories')?.addEventListener('input', (e) => {
      regCategories = (e.target as HTMLInputElement).value;
    });
    root.querySelector<HTMLInputElement>('#regMaxPriceInr')?.addEventListener('input', (e) => {
      regMaxPriceInr = (e.target as HTMLInputElement).value;
    });
    root.querySelector<HTMLInputElement>('#regMinQty')?.addEventListener('input', (e) => {
      regMinQty = (e.target as HTMLInputElement).value;
    });
    root.querySelector<HTMLInputElement>('#regDailyBudgetInr')?.addEventListener('input', (e) => {
      regDailyBudgetInr = (e.target as HTMLInputElement).value;
    });
    root.querySelector('#register-buyer-btn')?.addEventListener('click', () => {
      void (async () => {
        busy = true;
        errorText = '';
        statusNotice = '';
        render();
        try {
          const res = await fetch(apiUrl('/buyers'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: regName.trim(),
              type: regType,
              buyerType: regBuyerType,
              hederaAccount: regHederaAccount.trim() || undefined,
              rules: {
                categories: regCategories
                  .split(',')
                  .map((s) => s.trim().toLowerCase())
                  .filter(Boolean),
                maxPricePerUnitPaise: Math.round(Number(regMaxPriceInr) * 100),
                minQty: Number(regMinQty),
                dailyBudgetPaise: Math.round(Number(regDailyBudgetInr) * 100),
              },
            }),
          });
          const body = (await res.json()) as { buyer?: BuyerView; error?: string };
          if (!res.ok || !body.buyer) {
            throw new Error(body.error ?? `Registration failed (HTTP ${String(res.status)})`);
          }
          statusNotice = `Buyer "${body.buyer.name}" submitted (status: ${body.buyer.status}, ID: ${body.buyer.id}). Ask the operator to approve on Dashboard (/).`;
          regName = '';
          regHederaAccount = '';
        } catch (err: unknown) {
          errorText = err instanceof Error ? err.message : 'Buyer registration failed';
        } finally {
          busy = false;
          render();
        }
      })();
    });
  }

  render();
  void loadBuyers();
}

initBuyerApp();
