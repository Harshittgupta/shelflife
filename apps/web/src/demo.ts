interface AgentDecisionEntry {
  topic?: string;
  topicId?: string;
  sequenceNumber?: number;
  hashscanTxUrl?: string | null;
  hashscanTopicUrl?: string | null;
  record?: {
    type?: string;
    ts?: string;
    event?: string;
    outcome?: string;
    reason?: string;
  };
}

interface LedgerResponse {
  network?: string;
  marketAccount?: {
    accountId: string;
    balanceTinybars: string;
    usdcUnits?: string;
    hashscanUrl?: string;
  };
  totals?: {
    revenueByAsset?: Record<string, string>;
  };
  demoPeriod?: {
    paidCallsCount?: number;
    revenueByAsset?: Record<string, string>;
  };
  recentEntries?: AgentDecisionEntry[];
}

interface AgentsResponse {
  agents?: Array<{
    role: string;
    ensName: string;
    ensAppUrl?: string;
    hederaAccountId?: string | null;
  }>;
}

interface LiveEventItem {
  id: string;
  ts: string;
  istTime: string;
  actor: 'SHOP' | 'BUYER' | 'MARKET' | 'ESCROW' | 'EXTERNAL';
  message: string;
  hashscanUrl: string | null;
}

interface EventsResponse {
  events: LiveEventItem[];
}

function esc(value: unknown): string {
  const s = typeof value === 'string' ? value : value == null ? '' : String(value);
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatHbar(tinybarsRaw: string | undefined): string {
  const n = BigInt(tinybarsRaw ?? '0');
  const sign = n < 0n ? '-' : '';
  const abs = n < 0n ? -n : n;
  const whole = abs / 100_000_000n;
  const frac = (abs % 100_000_000n).toString().padStart(8, '0').slice(0, 4);
  return `${sign}${whole.toString()}.${frac} HBAR`;
}

function formatUsdc(unitsRaw: string | undefined): string {
  const n = BigInt(unitsRaw ?? '0');
  const whole = n / 1_000_000n;
  const frac = (n % 1_000_000n).toString().padStart(6, '0').slice(0, 2);
  return `${whole.toString()}.${frac} USDC`;
}

function renderShell(root: HTMLElement): void {
  root.innerHTML = `
    <style>
      :root { color-scheme: dark; }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        background: #0b101b;
        color: #e5e7eb;
        font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      }
      .demo-topbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 10px 18px;
        background: #0f172a;
        border-bottom: 1px solid #1e293b;
        font-size: 14px;
        font-weight: 700;
        color: #f8fafc;
      }
      .demo-topbar a {
        color: #86efac;
        text-decoration: none;
        font-size: 12px;
        font-weight: 600;
        border: 1px solid #14532d;
        background: #052e16;
        padding: 4px 10px;
        border-radius: 999px;
      }
      .demo-wrap {
        max-width: 1320px;
        margin: 0 auto;
        padding: 12px 16px 20px;
      }
      .phones-grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 18px;
        align-items: start;
        justify-items: center;
      }
      @media (max-width: 980px) {
        .phones-grid {
          grid-template-columns: 1fr;
        }
      }
      .phone-col {
        display: flex;
        flex-direction: column;
        align-items: center;
        width: 100%;
      }
      .phone-label {
        font-size: 13px;
        font-weight: 700;
        color: #cbd5e1;
        margin-bottom: 8px;
        letter-spacing: 0.01em;
      }
      .phone-scale-box {
        width: 300px;
        height: 590px;
        position: relative;
      }
      @media (min-width: 1280px) {
        .phone-scale-box {
          width: 330px;
          height: 646px;
        }
      }
      .phone-bezel {
        width: 414px;
        height: 804px;
        padding: 12px;
        border-radius: 36px;
        background: #111827;
        border: 2px solid #334155;
        box-shadow: 0 20px 50px rgba(0, 0, 0, 0.55);
        transform-origin: top left;
        transform: scale(0.725);
        display: flex;
        flex-direction: column;
      }
      @media (min-width: 1280px) {
        .phone-bezel {
          transform: scale(0.797);
        }
      }
      .phone-notch {
        width: 110px;
        height: 6px;
        border-radius: 999px;
        background: #334155;
        margin: 0 auto 8px;
        flex: none;
      }
      .phone-screen {
        width: 390px;
        height: 766px;
        border-radius: 26px;
        overflow: hidden;
        background: #ffffff;
        color: #111827;
        border: 1px solid #1e293b;
        flex: 1;
        display: flex;
        flex-direction: column;
      }
      .phone-screen iframe {
        width: 100%;
        height: 100%;
        border: 0;
        background: #ffffff;
      }
      .market-screen {
        background: #f8fafc;
        color: #0f172a;
        padding: 16px;
        overflow-y: auto;
        font-size: 14px;
      }
      .m-head {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 12px;
      }
      .m-title {
        font-size: 18px;
        font-weight: 800;
        color: #0f5132;
      }
      .m-pill {
        font-size: 11px;
        font-weight: 700;
        background: #dcfce7;
        color: #166534;
        padding: 3px 8px;
        border-radius: 999px;
      }
      .m-card {
        background: #ffffff;
        border: 1px solid #e2e8f0;
        border-radius: 12px;
        padding: 12px;
        margin-bottom: 10px;
      }
      .m-k {
        font-size: 11px;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: #64748b;
        font-weight: 700;
      }
      .m-v {
        font-size: 18px;
        font-weight: 800;
        margin-top: 2px;
        color: #0f172a;
      }
      .m-sub {
        font-size: 12px;
        color: #475569;
        margin-top: 2px;
        word-break: break-word;
      }
      .m-decision {
        border-top: 1px solid #f1f5f9;
        padding-top: 8px;
        margin-top: 8px;
      }
      .m-decision:first-child {
        border-top: 0;
        padding-top: 0;
        margin-top: 4px;
      }
      .activity-card {
        margin-top: 14px;
        background: #070b14;
        border: 1px solid #1e293b;
        border-radius: 12px;
        overflow: hidden;
      }
      .activity-head {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 8px 14px;
        background: #0f172a;
        border-bottom: 1px solid #1e293b;
        font-size: 12px;
        font-weight: 700;
        color: #94a3b8;
      }
      .activity-log {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 12px;
        line-height: 1.55;
        padding: 10px 14px;
        height: 190px;
        overflow-y: auto;
        color: #e2e8f0;
      }
      .ev-row {
        display: flex;
        gap: 8px;
        align-items: baseline;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .ev-ts { color: #64748b; flex: none; }
      .ev-actor { font-weight: 700; flex: none; min-width: 72px; }
      .actor-SHOP { color: #38bdf8; }
      .actor-BUYER { color: #a78bfa; }
      .actor-MARKET { color: #4ade80; }
      .actor-ESCROW { color: #fbbf24; }
      .actor-EXTERNAL { color: #f472b6; }
      .ev-msg { overflow: hidden; text-overflow: ellipsis; }
      .ev-link { color: #60a5fa; text-decoration: none; flex: none; margin-left: auto; }
      .ev-link:hover { text-decoration: underline; }
    </style>

    <header class="demo-topbar">
      <div>ShelfLife: live demo · Hedera testnet · ENS on Sepolia</div>
      <a href="/">Public Dashboard ↗</a>
    </header>

    <main class="demo-wrap">
      <section class="phones-grid" aria-label="Three agent views">
        <div class="phone-col">
          <div class="phone-label">Person A: Shopkeeper</div>
          <div class="phone-scale-box">
            <div class="phone-bezel">
              <div class="phone-notch"></div>
              <div class="phone-screen">
                <iframe src="/shop" title="Person A: Shopkeeper"></iframe>
              </div>
            </div>
          </div>
        </div>

        <div class="phone-col">
          <div class="phone-label">Person B: Hostel's agent</div>
          <div class="phone-scale-box">
            <div class="phone-bezel">
              <div class="phone-notch"></div>
              <div class="phone-screen">
                <iframe src="/buyer" title="Person B: Hostel's agent"></iframe>
              </div>
            </div>
          </div>
        </div>

        <div class="phone-col">
          <div class="phone-label">Market agent</div>
          <div class="phone-scale-box">
            <div class="phone-bezel">
              <div class="phone-notch"></div>
              <div class="phone-screen market-screen" id="market-phone">
                <div class="m-head">
                  <div class="m-title">Market Agent</div>
                  <span class="m-pill">5s live sync</span>
                </div>
                <div id="market-phone-body" class="m-sub">Loading live Hedera &amp; ENS state...</div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section class="activity-card" aria-label="Live activity">
        <div class="activity-head">
          <span>Live activity (polling every 3s · IST)</span>
          <span id="activity-count">0 events</span>
        </div>
        <div class="activity-log" id="activity-log">Loading events...</div>
      </section>
    </main>
  `;
}

async function refreshMarketPhone(): Promise<void> {
  const container = document.getElementById('market-phone-body');
  if (!container) return;

  try {
    const [ledgerRes, agentsRes] = await Promise.all([
      fetch('/agent/ledger', { cache: 'no-store' }),
      fetch('/agents', { cache: 'no-store' }),
    ]);
    if (!ledgerRes.ok) throw new Error(`HTTP ${String(ledgerRes.status)}`);
    const ledger = (await ledgerRes.json()) as LedgerResponse;
    const agents = agentsRes.ok ? ((await agentsRes.json()) as AgentsResponse) : { agents: [] };

    const marketEns = agents.agents?.find((a) => a.role === 'market');
    const ensName = marketEns?.ensName ?? 'market.shelflife-agents.eth';
    const accountId =
      ledger.marketAccount?.accountId ?? marketEns?.hederaAccountId ?? '0.0.11747969';
    const balanceHbar = formatHbar(ledger.marketAccount?.balanceTinybars);
    const balanceUsdc = formatUsdc(ledger.marketAccount?.usdcUnits);
    const revHbar = formatHbar(ledger.totals?.revenueByAsset?.['HBAR']);
    const revUsdc = formatUsdc(ledger.totals?.revenueByAsset?.['USDC']);
    const paidCalls = ledger.demoPeriod?.paidCallsCount ?? 0;

    const decisions = (ledger.recentEntries ?? [])
      .filter((e) => e.topic === 'agent-decisions' || e.record?.type === 'agent_decision')
      .slice(0, 3);

    container.innerHTML = `
      <div class="m-card">
        <div class="m-k">Sepolia ENSv2 Identity</div>
        <div class="m-v" style="font-size:15px;">
          <a href="${esc(marketEns?.ensAppUrl ?? `https://sepolia.app.ens.domains/${ensName}`)}" target="_blank" rel="noopener noreferrer" style="color:#0f5132; text-decoration:none;">
            ${esc(ensName)} ↗
          </a>
        </div>
        <div class="m-sub">
          Hedera account:
          <a href="${esc(ledger.marketAccount?.hashscanUrl ?? `https://hashscan.io/testnet/account/${accountId}`)}" target="_blank" rel="noopener noreferrer" style="color:#0369a1;">
            ${esc(accountId)}
          </a>
        </div>
      </div>

      <div class="m-card">
        <div class="m-k">Agent Balance</div>
        <div class="m-v">${esc(balanceHbar)}</div>
        <div class="m-sub">USDC: <strong>${esc(balanceUsdc)}</strong></div>
      </div>

      <div class="m-card">
        <div class="m-k">Outside Revenue (${String(paidCalls)} paid calls)</div>
        <div class="m-v">${esc(revHbar)} + ${esc(revUsdc)}</div>
        <div class="m-sub">Excludes OUR_ACCOUNTS self-tests</div>
      </div>

      <div class="m-card">
        <div class="m-k">Latest 3 Decisions (HCS)</div>
        ${
          decisions.length === 0
            ? '<div class="m-sub">No decisions yet.</div>'
            : decisions
                .map((d) => {
                  const outcome = d.record?.outcome ?? d.record?.event ?? 'decision';
                  const reason = d.record?.reason ?? '';
                  const seq = d.sequenceNumber != null ? `#${String(d.sequenceNumber)}` : '';
                  const link = d.hashscanTxUrl ?? d.hashscanTopicUrl;
                  return `<div class="m-decision">
                    <div style="display:flex; justify-content:space-between; font-size:12px; font-weight:700;">
                      <span>${esc(outcome)} ${esc(seq)}</span>
                      ${
                        link
                          ? `<a href="${esc(link)}" target="_blank" rel="noopener noreferrer" style="color:#0369a1; text-decoration:none;">HCS ↗</a>`
                          : ''
                      }
                    </div>
                    <div class="m-sub">${esc(reason)}</div>
                  </div>`;
                })
                .join('')
        }
      </div>
    `;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Unable to refresh market state';
    container.innerHTML = `<div class="m-card"><div class="m-sub" style="color:#b91c1c;">${esc(msg)}</div></div>`;
  }
}

async function refreshLiveActivity(): Promise<void> {
  const logEl = document.getElementById('activity-log');
  const countEl = document.getElementById('activity-count');
  if (!logEl) return;

  try {
    const res = await fetch('/events', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
    const data = (await res.json()) as EventsResponse;
    const events = data.events ?? [];
    if (countEl) countEl.textContent = `${String(events.length)} events`;

    if (events.length === 0) {
      logEl.textContent = 'Waiting for events...';
      return;
    }

    logEl.innerHTML = events
      .map(
        (ev) => `<div class="ev-row">
          <span class="ev-ts">[${esc(ev.istTime)}]</span>
          <span class="ev-actor actor-${esc(ev.actor)}">[${esc(ev.actor)}]</span>
          <span class="ev-msg" title="${esc(ev.message)}">${esc(ev.message)}</span>
          ${
            ev.hashscanUrl
              ? `<a class="ev-link" href="${esc(ev.hashscanUrl)}" target="_blank" rel="noopener noreferrer">HashScan ↗</a>`
              : ''
          }
        </div>`,
      )
      .join('');
    logEl.scrollTop = logEl.scrollHeight;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Error loading /events';
    logEl.textContent = msg;
  }
}

function bootstrap(): void {
  const app = document.getElementById('app');
  if (!app) return;
  renderShell(app);
  void refreshMarketPhone();
  void refreshLiveActivity();
  setInterval(() => {
    void refreshMarketPhone();
  }, 5000);
  setInterval(() => {
    void refreshLiveActivity();
  }, 3000);
}

bootstrap();
