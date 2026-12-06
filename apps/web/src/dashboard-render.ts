export const GITHUB_REPO_URL = 'https://github.com/Harshittgupta/shelflife';

export interface LedgerEntryView {
  topic: string;
  topicId: string;
  sequenceNumber: number;
  consensusTimestamp: string;
  hashscanTopicUrl: string;
  hashscanTxUrl: string | null;
  isExcluded: boolean;
  record: Record<string, unknown>;
}

export interface MirrorInflowTransferView {
  txId: string;
  hashscanUrl: string;
  consensusTimestamp: string;
  txType: string;
  category: string;
  fromAccounts: string[];
  amountTinybars: string;
  afterDemoStart?: boolean | undefined;
}

export interface InternalDemoOrdersView {
  orderCount: number;
  feesByAsset: Record<string, string>;
  costsByAsset: Record<string, string>;
  netByAsset: Record<string, string>;
}

export interface AgentLedgerResponse {
  network: string;
  source: string;
  marketAccount: {
    accountId: string;
    balanceTinybars: string;
    usdcUnits: string;
    hashscanUrl: string;
  };
  treasuryAccount: {
    accountId: string;
    balanceTinybars: string;
    hashscanUrl: string;
  } | null;
  totals: {
    countedRecords: number;
    excludedVerificationRecords: number;
    excludedInternalRecords: number;
    revenueByAsset: Record<string, string>;
    costsByAsset: Record<string, string>;
    setupTestingCostsByAsset?: Record<string, string> | undefined;
    operatingCostsByAsset?: Record<string, string> | undefined;
    trailing7dRevenueByAsset: Record<string, string>;
    trailing7dCostsByAsset: Record<string, string>;
  };
  internalDemoOrders?: InternalDemoOrdersView | undefined;
  demoPeriod?:
    | {
        demoPeriodStart: string;
        paidCallsCount: number;
        revenueByAsset: Record<string, string>;
        operatingCostsByAsset: Record<string, string>;
        operatingNetByAsset: Record<string, string>;
      }
    | undefined;
  capital?:
    | {
        capitalTinybars: string;
        internalSelfTestTinybars: string;
        internalDemoFeesTinybars?: string | undefined;
        escrowReturnsTinybars: string;
        postDemoTopUpTinybars?: string | undefined;
        postDemoTopUpsDetected?: boolean | undefined;
        postDemoTopUpTxIds?: string[] | undefined;
        transfers: MirrorInflowTransferView[];
      }
    | undefined;
  reconciliation?:
    | {
        startingBalanceTinybars: string;
        capitalTinybars: string;
        internalSelfTestTinybars: string;
        internalDemoFeesTinybars?: string | undefined;
        escrowReturnsTinybars: string;
        outsideRevenueTinybars: string;
        costsTinybars: string;
        treasurySweepsTinybars: string;
        expectedBalanceTinybars: string;
        actualBalanceTinybars: string;
        differenceTinybars: string;
        reconciled: boolean;
      }
    | undefined;
  usdEstimate?:
    | {
        isEstimate: boolean;
        usdcAssumedUsd: string;
        hbarPriceUsd: string;
        rateTimestamp: string;
        outsideRevenueMicroUsd: string;
        costsMicroUsd: string;
        netMicroUsd: string;
        outsideRevenueUsd: string;
        costsUsd: string;
        netUsd: string;
        demoOperatingRevenueUsd?: string | undefined;
        demoOperatingCostsUsd?: string | undefined;
        demoOperatingNetUsd?: string | undefined;
        revenuePerPaidCallUsd?: string | null | undefined;
        operatingCostPerPaidCallUsd?: string | null | undefined;
      }
    | null
    | undefined;
  recentEntries: LedgerEntryView[];
}

export interface EnsPaymentPreferenceView {
  version: number;
  chainId: number | null;
  addressHex: string | null;
  hederaId: string | null;
}

export interface ResolvedEnsAgentView {
  role: string;
  ensName: string;
  ensAppUrl: string;
  resolverAddress: string | null;
  hederaAddressHex: string | null;
  hederaAccountId: string | null;
  texts: Record<string, string | null>;
  paymentPreferencesHex: string | null;
  paymentPreferences: EnsPaymentPreferenceView[];
}

export interface AgentsResponse {
  configured: boolean;
  network: string;
  parentName: string | null;
  agents: ResolvedEnsAgentView[];
}

export interface QuotePaymentRequirementView {
  scheme: string;
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds?: number | undefined;
}

export interface QuoteProbeView {
  status: 'loading' | 'ready' | 'error';
  probeUrl: string;
  httpStatus?: number | undefined;
  accepts: QuotePaymentRequirementView[];
  errorMessage?: string | undefined;
}

export interface PublicListingView {
  id: string;
  batchId: string;
  shopId: string;
  shopName: string;
  shopType: string;
  badge: string | null;
  productName: string;
  category: string;
  gtin: string | null;
  qty: number;
  dateType: string;
  expiryDate: string;
  listPricePaise: number;
  currentPricePaise: number;
  floorPaise: number;
  nextPriceDropAtIst: string | null;
  delistAtIst: string;
  pickupDeadlineIst: string;
  photoUrl: string;
}

export interface ListingsResponse {
  listings: PublicListingView[];
  pilotListingCount: number;
  teamDemoListingCount: number;
}

export interface AdminShopView {
  id: string;
  name: string;
  shopType: string;
  badge: string | null;
  status: string;
  fssaiStatus: string;
  coldChainApproved: boolean;
  approvedBy: string | null;
  approvedAt: string | null;
  createdAt: string;
}

export interface PublicClaimView {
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
  buyerType: string;
  buyerBadge: string | null;
  internalDemoOrder: boolean;
  deadlineIst: string;
  hashscan: {
    escrowAccountUrl: string | null;
    createTxUrl: string | null;
    associateTxUrl: string | null;
    fundingTxUrl: string | null;
    releaseTxUrl: string | null;
    refundTxUrl: string | null;
  };
}

export interface ClaimsResponse {
  claims: PublicClaimView[];
}

export interface AdminBuyerView {
  id: string;
  name: string;
  type: string;
  buyerType: string;
  badge: string | null;
  status: string;
  hederaAccount: string | null;
  dailyLimitPaise: number;
  createdAt: string;
}

export interface AdminBuyersResponse {
  buyers: AdminBuyerView[];
  pilotCount: number;
  teamDemoCount: number;
}

export interface EnsResolveVerificationCheckView {
  scheme: string | null;
  network: string;
  asset: string;
  normalizedHederaAsset: string;
  amount: string;
  payTo: string;
  payToMatches: boolean;
  assetInPreferences: boolean;
  verified: boolean;
}

export interface EnsResolveResponse {
  configured: boolean;
  network: string;
  ensName: string;
  ensAppUrl: string;
  resolverAddress: string | null;
  hederaAccountId: string | null;
  hederaAddressHex: string | null;
  endpoint: string | null;
  probeUrl: string | null;
  paymentPreferences: EnsPaymentPreferenceView[];
  probe: {
    ok: boolean;
    httpStatus: number | null;
    accepts: QuotePaymentRequirementView[];
    error: string | null;
  };
  verification: {
    verified: boolean;
    payToMatchesEns: boolean;
    assetMatchesEns: boolean;
    badgeText: string;
    reasons: string[];
    checks: EnsResolveVerificationCheckView[];
  };
}

export type EnsLookupViewState =
  | { status: 'idle'; query: string }
  | { status: 'loading'; query: string }
  | { status: 'error'; query: string; message: string }
  | { status: 'ready'; query: string; data: EnsResolveResponse };

export interface AdminShopsResponse {
  shops: AdminShopView[];
  pilotCount: number;
  teamDemoCount: number;
  testEntryCount?: number | undefined;
}

export interface PublicParticipantCounts {
  pilotCount: number;
  teamDemoCount: number;
  testEntryCount?: number | undefined;
}

export interface DashboardViewState {
  ledgerState:
    | { status: 'loading' }
    | { status: 'error'; message: string }
    | { status: 'ready'; data: AgentLedgerResponse };
  agentsState:
    | { status: 'loading' }
    | { status: 'error'; message: string }
    | { status: 'ready'; data: AgentsResponse };
  shopsCountsState?: PublicParticipantCounts | undefined;
  buyersCountsState?: PublicParticipantCounts | undefined;
  ensLookup?: EnsLookupViewState | undefined;
  listingsState?:
    | { status: 'loading' }
    | { status: 'error'; message: string }
    | { status: 'ready'; data: ListingsResponse }
    | undefined;
  claimsState?:
    | { status: 'loading' }
    | { status: 'error'; message: string }
    | { status: 'ready'; data: ClaimsResponse }
    | undefined;
  adminShopsState?: AdminShopsResponse | undefined;
  adminBuyersState?: AdminBuyersResponse | undefined;
  quoteProbe: QuoteProbeView;
  hasAdminToken: boolean;
  adminBusy: boolean;
  adminStatusMessage: string;
}

export function escHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function asText(val: unknown, fallback = ''): string {
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean' || typeof val === 'bigint') {
    return String(val);
  }
  return fallback;
}

export function formatFixedUnits(rawUnits: string, decimals: number): string {
  const value = BigInt(rawUnits);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const divisor = 10n ** BigInt(decimals);
  const whole = abs / divisor;
  const frac = (abs % divisor).toString().padStart(decimals, '0').replace(/0+$/, '');
  const prefix = negative ? '-' : '';
  return frac ? `${prefix}${whole.toString()}.${frac}` : `${prefix}${whole.toString()}`;
}

function formatAssetSummary(map: Record<string, string>): string {
  const keys = Object.keys(map).sort();
  if (keys.length === 0) return 'None recorded';
  return keys
    .map((asset) => {
      const raw = map[asset] ?? '0';
      if (asset === 'HBAR') return `${formatFixedUnits(raw, 8)} HBAR (${raw} tinybars)`;
      if (asset === 'USDC') return `${formatFixedUnits(raw, 6)} USDC (${raw} units)`;
      return `${raw} ${asset}`;
    })
    .join(' · ');
}

function formatNetSummary(revenue: Record<string, string>, costs: Record<string, string>): string {
  const assets = [...new Set([...Object.keys(revenue), ...Object.keys(costs)])].sort();
  if (assets.length === 0) return 'None recorded';
  return assets
    .map((asset) => {
      const net = BigInt(revenue[asset] ?? '0') - BigInt(costs[asset] ?? '0');
      const raw = net.toString();
      if (asset === 'HBAR') return `${formatFixedUnits(raw, 8)} HBAR (${raw} tinybars)`;
      if (asset === 'USDC') return `${formatFixedUnits(raw, 6)} USDC (${raw} units)`;
      return `${raw} ${asset}`;
    })
    .join(' · ');
}

function pickLastUpdated(entries: readonly LedgerEntryView[]): string {
  for (const entry of entries) {
    const recTs = entry.record['ts'];
    if (typeof recTs === 'string' && recTs.trim()) return recTs.trim();
    if (entry.consensusTimestamp) return entry.consensusTimestamp;
  }
  return 'Not yet recorded';
}

function formatEntryAmount(rec: Record<string, unknown>): string {
  const raw = rec['amount'] ?? rec['sweepTinybars'];
  const asset = typeof rec['asset'] === 'string' ? rec['asset'] : 'HBAR';
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    if (typeof rec['book'] === 'string') return `snapshot (${rec['book']})`;
    return asText(rec['outcome'] ?? rec['type']);
  }
  const str = String(raw);
  if (asset === 'HBAR') return `${formatFixedUnits(str, 8)} HBAR`;
  if (asset === 'USDC') return `${formatFixedUnits(str, 6)} USDC`;
  return `${str} ${asset}`;
}

function collectHcsTopics(
  ledger: AgentLedgerResponse | null,
  agents: AgentsResponse | null,
): Array<{ name: string; topicId: string; hashscanUrl: string }> {
  const byId = new Map<string, { name: string; topicId: string; hashscanUrl: string }>();
  const base = `https://hashscan.io/${ledger?.network === 'mainnet' ? 'mainnet' : 'testnet'}/topic`;

  if (ledger) {
    for (const entry of ledger.recentEntries) {
      if (entry.topicId && !byId.has(entry.topicId)) {
        byId.set(entry.topicId, {
          name: entry.topic,
          topicId: entry.topicId,
          hashscanUrl: entry.hashscanTopicUrl,
        });
      }
    }
  }
  if (agents) {
    for (const agent of agents.agents) {
      for (const [k, v] of Object.entries(agent.texts)) {
        if (k.startsWith('hcs.topic.') && v && !byId.has(v)) {
          byId.set(v, {
            name: k.replace('hcs.topic.', ''),
            topicId: v,
            hashscanUrl: `${base}/${v}`,
          });
        }
      }
    }
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function renderBooksSection(state: DashboardViewState['ledgerState']): string {
  if (state.status === 'loading') {
    return `<section class="card" aria-label="Market agent books">
      <h2>Market Agent Books</h2>
      <p class="status">Loading live Hedera Mirror Node &amp; HCS ledger (free instance cold starts may take ~30s)...</p>
    </section>`;
  }
  if (state.status === 'error') {
    return `<section class="card" aria-label="Market agent books">
      <h2>Market Agent Books</h2>
      <p class="status error">Failed to load /agent/ledger: ${escHtml(state.message)}</p>
    </section>`;
  }

  const d = state.data;
  const lastUpdated = pickLastUpdated(d.recentEntries);
  const ledgerRows = d.recentEntries.filter((e) => e.topic !== 'agent-decisions').slice(0, 12);

  return `<section class="card" aria-label="Market agent books">
    <h2>Market Agent Books</h2>
    <div class="stat-sub">Last updated (latest HCS record): <strong>${escHtml(lastUpdated)}</strong> · Source: <code>${escHtml(d.source)}</code></div>
    ${
      d.capital?.postDemoTopUpsDetected
        ? `<p class="status error"><strong>Warning — post-demo capital top-up detected:</strong> ${escHtml(formatFixedUnits(d.capital.postDemoTopUpTinybars ?? '0', 8))} HBAR (${escHtml((d.capital.postDemoTopUpTxIds ?? []).join(', '))}) received from OUR_ACCOUNTS after demo start.</p>`
        : d.demoPeriod
          ? `<p class="status">Capital status: pre-demo seed + one-time top-up only — 0 top-ups from OUR_ACCOUNTS since ${escHtml(d.demoPeriod.demoPeriodStart)}.</p>`
          : ''
    }
    <div class="grid-2">
      <div class="stat">
        <div class="stat-label">Market Agent Balance</div>
        <div class="stat-value">${escHtml(formatFixedUnits(d.marketAccount.balanceTinybars, 8))} HBAR</div>
        <div class="stat-sub">${escHtml(d.marketAccount.balanceTinybars)} tinybars · ${escHtml(formatFixedUnits(d.marketAccount.usdcUnits, 6))} USDC · <a href="${escHtml(d.marketAccount.hashscanUrl)}" target="_blank" rel="noopener noreferrer">${escHtml(d.marketAccount.accountId)}</a></div>
      </div>
      <div class="stat">
        <div class="stat-label">Treasury Account</div>
        <div class="stat-value">${d.treasuryAccount ? `${escHtml(formatFixedUnits(d.treasuryAccount.balanceTinybars, 8))} HBAR` : 'Unconfigured'}</div>
        <div class="stat-sub">${d.treasuryAccount ? `${escHtml(d.treasuryAccount.balanceTinybars)} tinybars · <a href="${escHtml(d.treasuryAccount.hashscanUrl)}" target="_blank" rel="noopener noreferrer">${escHtml(d.treasuryAccount.accountId)}</a>` : '—'}</div>
      </div>
      ${
        d.demoPeriod
          ? `<div class="stat">
              <div class="stat-label">Demo-Period Operating P&amp;L (Since ${escHtml(d.demoPeriod.demoPeriodStart)})</div>
              <div class="stat-value">Net: ${escHtml(formatNetSummary(d.demoPeriod.revenueByAsset, d.demoPeriod.operatingCostsByAsset))}</div>
              <div class="stat-sub">Outside Revenue: ${escHtml(formatAssetSummary(d.demoPeriod.revenueByAsset))} · Operating Costs: ${escHtml(formatAssetSummary(d.demoPeriod.operatingCostsByAsset))}${d.usdEstimate?.demoOperatingNetUsd ? ` · Estimated USD Net: <strong>${escHtml(d.usdEstimate.demoOperatingNetUsd)}</strong> (Rev ${escHtml(d.usdEstimate.demoOperatingRevenueUsd ?? '')} − Op Costs ${escHtml(d.usdEstimate.demoOperatingCostsUsd ?? '')})` : ''}</div>
            </div>
            <div class="stat">
              <div class="stat-label">Unit Economics (${escHtml(String(d.demoPeriod.paidCallsCount))} Outside Paid Calls)</div>
              <div class="stat-value">${d.usdEstimate?.revenuePerPaidCallUsd ? `Rev/call ${escHtml(d.usdEstimate.revenuePerPaidCallUsd)} · Op cost/call ${escHtml(d.usdEstimate.operatingCostPerPaidCallUsd ?? '—')}` : `${escHtml(String(d.demoPeriod.paidCallsCount))} calls`}</div>
              <div class="stat-sub">USD estimates (USDC = $${escHtml(d.usdEstimate?.usdcAssumedUsd ?? '1.00')}${d.usdEstimate ? `, HBAR ≈ $${escHtml(d.usdEstimate.hbarPriceUsd)} via Mirror Node` : ''})</div>
            </div>`
          : ''
      }
      <div class="stat">
        <div class="stat-label">All-Time Outside Revenue (Excludes Internal)</div>
        <div class="stat-value">${escHtml(formatAssetSummary(d.totals.revenueByAsset))}</div>
        <div class="stat-sub">Trailing 7d: ${escHtml(formatAssetSummary(d.totals.trailing7dRevenueByAsset))} · Excluded internal calls: ${escHtml(String(d.totals.excludedInternalRecords))}${d.usdEstimate ? ` · Estimate: ${escHtml(d.usdEstimate.outsideRevenueUsd)}` : ''}</div>
      </div>
      <div class="stat">
        <div class="stat-label">All-Time Costs (Setup/Testing + Operating)</div>
        <div class="stat-value">${escHtml(formatAssetSummary(d.totals.costsByAsset))}</div>
        <div class="stat-sub">${d.totals.setupTestingCostsByAsset || d.totals.operatingCostsByAsset ? `Setup/testing: ${escHtml(formatAssetSummary(d.totals.setupTestingCostsByAsset ?? {}))} · Operating: ${escHtml(formatAssetSummary(d.totals.operatingCostsByAsset ?? {}))}` : `Net: ${escHtml(formatNetSummary(d.totals.revenueByAsset, d.totals.costsByAsset))}`}${d.usdEstimate ? ` · All-time USD Net Est: <strong>${escHtml(d.usdEstimate.netUsd)}</strong>` : ''}</div>
      </div>
      ${
        d.internalDemoOrders &&
        (d.internalDemoOrders.orderCount > 0 ||
          Object.keys(d.internalDemoOrders.feesByAsset).length > 0 ||
          Object.keys(d.internalDemoOrders.costsByAsset).length > 0)
          ? `<div class="stat">
              <div class="stat-label">Internal Demo Orders (${String(d.internalDemoOrders.orderCount)} OUR_ACCOUNTS orders)</div>
              <div class="stat-value">Fees: ${escHtml(formatAssetSummary(d.internalDemoOrders.feesByAsset))} · Costs: ${escHtml(formatAssetSummary(d.internalDemoOrders.costsByAsset))}</div>
              <div class="stat-sub">Excluded from outside revenue &amp; operating costs · Net: ${escHtml(formatNetSummary(d.internalDemoOrders.feesByAsset, d.internalDemoOrders.costsByAsset))}</div>
            </div>`
          : ''
      }
      ${
        d.capital
          ? `<div class="stat">
              <div class="stat-label">Capital from Our Accounts (Seed + Top-Up)</div>
              <div class="stat-value">${escHtml(formatFixedUnits(d.capital.capitalTinybars, 8))} HBAR</div>
              <div class="stat-sub">${escHtml(d.capital.capitalTinybars)} tinybars (capital, not revenue) · Internal self-tests: ${escHtml(formatFixedUnits(d.capital.internalSelfTestTinybars, 8))} HBAR · Escrow returns: ${escHtml(formatFixedUnits(d.capital.escrowReturnsTinybars, 8))} HBAR</div>
            </div>`
          : ''
      }
      ${
        d.reconciliation
          ? `<div class="stat">
              <div class="stat-label">HBAR Reconciliation</div>
              <div class="stat-value">${d.reconciliation.reconciled ? 'Reconciled (0 diff)' : `Diff: ${escHtml(formatFixedUnits(d.reconciliation.differenceTinybars, 8))} HBAR (${escHtml(d.reconciliation.differenceTinybars)} tinybars)`}</div>
              <div class="stat-sub">Start ${escHtml(formatFixedUnits(d.reconciliation.startingBalanceTinybars, 8))} + Capital ${escHtml(formatFixedUnits(d.reconciliation.capitalTinybars, 8))} + Internal ${escHtml(formatFixedUnits(d.reconciliation.internalSelfTestTinybars, 8))}${d.reconciliation.internalDemoFeesTinybars && d.reconciliation.internalDemoFeesTinybars !== '0' ? ` + Internal Demo Fees ${escHtml(formatFixedUnits(d.reconciliation.internalDemoFeesTinybars, 8))}` : ''} + Escrow Returns ${escHtml(formatFixedUnits(d.reconciliation.escrowReturnsTinybars, 8))} + Revenue ${escHtml(formatFixedUnits(d.reconciliation.outsideRevenueTinybars, 8))} − Costs ${escHtml(formatFixedUnits(d.reconciliation.costsTinybars, 8))} − Sweeps ${escHtml(formatFixedUnits(d.reconciliation.treasurySweepsTinybars, 8))} = ${escHtml(formatFixedUnits(d.reconciliation.expectedBalanceTinybars, 8))} HBAR (actual ${escHtml(formatFixedUnits(d.reconciliation.actualBalanceTinybars, 8))} HBAR)</div>
            </div>`
          : ''
      }
    </div>
    ${
      d.capital && d.capital.transfers.length > 0
        ? `<div class="table-wrap">
            <table>
              <thead><tr><th>Inflow Category</th><th>From</th><th>Amount</th><th>Tx ID (HashScan)</th></tr></thead>
              <tbody>
                ${d.capital.transfers
                  .map(
                    (t) => `<tr>
                      <td><code>${escHtml(t.category)}</code> (${escHtml(t.txType)})</td>
                      <td><code>${escHtml(t.fromAccounts.join(', ') || 'system')}</code></td>
                      <td>${escHtml(formatFixedUnits(t.amountTinybars, 8))} HBAR (${escHtml(t.amountTinybars)} tinybars)</td>
                      <td><a href="${escHtml(t.hashscanUrl)}" target="_blank" rel="noopener noreferrer">${escHtml(t.txId)}</a></td>
                    </tr>`,
                  )
                  .join('')}
              </tbody>
            </table>
          </div>`
        : ''
    }
    <div class="table-wrap">
      <table>
        <thead><tr><th>Topic / Seq</th><th>Type</th><th>Amount / Details</th><th>Timestamp</th><th>Proof</th></tr></thead>
        <tbody>
          ${
            ledgerRows.length === 0
              ? '<tr><td colspan="5">No ledger entries returned.</td></tr>'
              : ledgerRows
                  .map((entry) => {
                    const recType = asText(entry.record['type'], entry.topic);
                    const ts = asText(entry.record['ts'], entry.consensusTimestamp);
                    const proofHref = entry.hashscanTxUrl ?? entry.hashscanTopicUrl;
                    const proofLabel = entry.hashscanTxUrl ? 'Tx on HashScan' : 'Topic';
                    return `<tr>
                      <td><code>${escHtml(entry.topic)}#${escHtml(String(entry.sequenceNumber))}</code>${entry.isExcluded ? ' (excluded)' : ''}</td>
                      <td>${escHtml(recType)}</td>
                      <td>${escHtml(formatEntryAmount(entry.record))}</td>
                      <td>${escHtml(ts)}</td>
                      <td><a href="${escHtml(proofHref)}" target="_blank" rel="noopener noreferrer">${proofLabel}</a></td>
                    </tr>`;
                  })
                  .join('')
          }
        </tbody>
      </table>
    </div>
  </section>`;
}

function renderDecisionsSection(state: DashboardViewState['ledgerState']): string {
  if (state.status !== 'ready') {
    return `<section class="card" aria-label="Agent decisions">
      <h2>Agent Decisions</h2>
      <p class="status">${state.status === 'loading' ? 'Loading agent decisions from HCS...' : 'Unavailable until ledger loads.'}</p>
    </section>`;
  }
  const decisions = state.data.recentEntries
    .filter((e) => e.topic === 'agent-decisions')
    .slice(0, 8);
  return `<section class="card" aria-label="Agent decisions">
    <h2>Agent Decisions</h2>
    ${
      decisions.length === 0
        ? '<p class="status">No agent decisions recorded yet.</p>'
        : `<div class="table-wrap"><table>
            <thead><tr><th>Seq</th><th>Outcome</th><th>Reason</th><th>Timestamp</th><th>HashScan</th></tr></thead>
            <tbody>
              ${decisions
                .map((entry) => {
                  const outcome = asText(
                    entry.record['outcome'] ?? entry.record['event'],
                    'decision',
                  );
                  const reason = asText(entry.record['reason']);
                  const explanation =
                    typeof entry.record['explanation'] === 'string'
                      ? entry.record['explanation']
                      : '';
                  const ts = asText(entry.record['ts'], entry.consensusTimestamp);
                  const link = entry.hashscanTxUrl ?? entry.hashscanTopicUrl;
                  return `<tr>
                    <td><code>#${escHtml(String(entry.sequenceNumber))}</code></td>
                    <td><strong>${escHtml(outcome)}</strong></td>
                    <td>${escHtml(reason)}${explanation ? `<div class="stat-sub">${escHtml(explanation)}</div>` : ''}</td>
                    <td>${escHtml(ts)}</td>
                    <td><a href="${escHtml(link)}" target="_blank" rel="noopener noreferrer">${entry.hashscanTxUrl ? 'Tx' : 'Topic'}</a></td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table></div>`
    }
  </section>`;
}

function renderPaidApiSection(probe: QuoteProbeView): string {
  const clientSnippet = `import { wrapFetchWithPayment, x402Client } from '@x402/fetch';
import { ExactHederaClient } from '@x402/hedera';

const client = new x402Client().register('hedera:testnet', new ExactHederaClient(hederaSigner));
const paidFetch = wrapFetchWithPayment(fetch, client);
const res = await paidFetch('${probe.probeUrl}');`;

  return `<section class="card" aria-label="Paid API">
    <h2>Paid API (<code>GET /quote</code>)</h2>
    <p class="stat-sub"><strong>Paid endpoint on Hedera testnet (x402 v2, exact scheme):</strong> returns deterministic kirana markdown pricing and food-safety policy verdicts.</p>
    ${
      probe.status === 'loading'
        ? '<p class="status">Fetching live HTTP 402 payment requirements from /quote...</p>'
        : probe.status === 'error'
          ? `<p class="status error">Failed to fetch /quote 402 requirements: ${escHtml(probe.errorMessage ?? 'unknown error')}</p>`
          : `<div class="table-wrap"><table>
              <thead><tr><th>Asset</th><th>Price (Base Units)</th><th>Network</th><th>Pay-To</th></tr></thead>
              <tbody>
                ${probe.accepts
                  .map((req) => {
                    const isHbar = req.asset === '0.0.0' || req.asset.toUpperCase() === 'HBAR';
                    const human = isHbar
                      ? `${formatFixedUnits(req.amount, 8)} HBAR`
                      : `${formatFixedUnits(req.amount, 6)} USDC`;
                    const acctUrl = `https://hashscan.io/testnet/account/${req.payTo}`;
                    return `<tr>
                      <td><code>${escHtml(req.asset)}</code> (${isHbar ? 'HBAR' : 'USDC'})</td>
                      <td><strong>${escHtml(human)}</strong> (${escHtml(req.amount)})</td>
                      <td><code>${escHtml(req.network)}</code></td>
                      <td><a href="${escHtml(acctUrl)}" target="_blank" rel="noopener noreferrer">${escHtml(req.payTo)}</a></td>
                    </tr>`;
                  })
                  .join('')}
              </tbody>
            </table></div>`
    }
    <pre class="snippet"><code>${escHtml(clientSnippet)}</code></pre>
  </section>`;
}

function renderEnsLookupSection(
  lookupState: DashboardViewState['ensLookup'],
  agentsState: DashboardViewState['agentsState'],
): string {
  const lookup = lookupState ?? { status: 'idle' as const, query: '' };
  const quickNames =
    agentsState.status === 'ready' ? agentsState.data.agents.map((a) => a.ensName) : [];

  const renderResult = (): string => {
    if (lookup.status === 'idle') {
      return '';
    }
    if (lookup.status === 'loading') {
      return `<p class="status" style="margin-top:10px;">Resolving <code>${escHtml(lookup.query)}</code> live on Sepolia ENSv2 and verifying 402 pay-to...</p>`;
    }
    if (lookup.status === 'error') {
      return `<p class="status error" style="margin-top:10px;">${escHtml(lookup.message)}</p>`;
    }

    const { data } = lookup;
    const bannerStyle = data.verification.verified
      ? 'background:#e8f5e9; border:1px solid #198754; color:#0f5132; padding:8px 12px; border-radius:6px; font-weight:700; margin-top:10px;'
      : 'background:#fde8e8; border:1px solid #c53030; color:#842029; padding:8px 12px; border-radius:6px; font-weight:700; margin-top:10px;';
    const bannerText = data.verification.verified
      ? 'verified: 402 pay-to matches ENS'
      : `refused (${data.verification.reasons.join('; ') || 'verification failed'})`;

    const ensPrefs =
      data.paymentPreferences.length > 0
        ? data.paymentPreferences
            .map(
              (p) =>
                `${p.hederaId ?? p.addressHex ?? 'unknown'} (chain ${String(p.chainId ?? '?')})`,
            )
            .join(', ')
        : '—';

    const probePayTos =
      data.probe.accepts.length > 0
        ? Array.from(new Set(data.probe.accepts.map((a) => a.payTo)))
            .map((acct) => {
              const url = `https://hashscan.io/testnet/account/${acct}`;
              return `<a href="${escHtml(url)}" target="_blank" rel="noopener noreferrer">${escHtml(acct)}</a>`;
            })
            .join(', ')
        : '—';

    const offeredAssets =
      data.probe.accepts.length > 0
        ? data.probe.accepts
            .map((a) => {
              const isHbar = a.asset === '0.0.0' || a.asset.toUpperCase() === 'HBAR';
              const human = isHbar
                ? `${formatFixedUnits(a.amount, 8)} HBAR`
                : `${formatFixedUnits(a.amount, 6)} USDC`;
              return `${a.asset} (${human} on ${a.network})`;
            })
            .join(' · ')
        : '—';

    return `<div style="margin-top:12px;">
      <div class="ens-verify-banner" style="${bannerStyle}">${escHtml(bannerText)}</div>
      <div class="stat" style="margin-top:10px;">
        <div class="stat-sub">ENS Name: <a href="${escHtml(data.ensAppUrl)}" target="_blank" rel="noopener noreferrer"><strong>${escHtml(data.ensName)}</strong></a></div>
        <div class="stat-sub">Endpoint (ENSIP-26): <code>${escHtml(data.endpoint ?? 'none')}</code></div>
        <div class="stat-sub">Pay-to (ENS coin 3030): ${
          data.hederaAccountId
            ? `<a href="https://hashscan.io/testnet/account/${escHtml(data.hederaAccountId)}" target="_blank" rel="noopener noreferrer"><code>${escHtml(data.hederaAccountId)}</code></a>`
            : 'Unresolved'
        } · 402 Pay-to: ${probePayTos}</div>
        <div class="stat-sub">ENSIP-31 Payment Prefs: <code>${escHtml(ensPrefs)}</code></div>
        <div class="stat-sub">Live 402 Assets: ${escHtml(offeredAssets)}</div>
      </div>
    </div>`;
  };

  return `<section class="card" aria-label="Find agent by ENS name">
    <h2>Find this agent by name</h2>
    <p class="stat-sub">Resolve any Sepolia ENSv2 agent live (endpoint, coin-3030 pay-to, ENSIP-31 assets) and verify HTTP 402 pay-to match. Read-only; no payment from the browser.</p>
    <form id="ens-lookup-form" style="display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin-top:8px;">
      <input
        id="ens-lookup-input"
        type="text"
        value="${escHtml(lookup.query)}"
        placeholder="Enter agent ENS name (e.g. market.shelflife-agents.eth)"
        style="flex:1; min-width:220px; padding:8px 10px; border:1px solid #ced4da; border-radius:6px;"
        ${lookup.status === 'loading' ? 'disabled' : ''}
      />
      <button id="ens-lookup-btn" type="submit" ${lookup.status === 'loading' ? 'disabled' : ''}>
        ${lookup.status === 'loading' ? 'Resolving...' : 'Find & Verify'}
      </button>
    </form>
    ${
      quickNames.length > 0
        ? `<div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:8px;">
            ${quickNames
              .map(
                (n) =>
                  `<button type="button" class="ens-quick-btn link-pill" data-ens-name="${escHtml(n)}">${escHtml(n)}</button>`,
              )
              .join('')}
          </div>`
        : ''
    }
    ${renderResult()}
  </section>`;
}

function renderAgentIdentitiesSection(state: DashboardViewState['agentsState']): string {
  if (state.status !== 'ready' || state.data.agents.length === 0) {
    return '';
  }
  return `<section class="card" aria-label="Agent identities">
    <h2>Agent Identities (ENSv2 on Sepolia)</h2>
    <div class="grid-2">
      ${state.data.agents
        .map((agent) => {
          const prefs =
            agent.paymentPreferences.length > 0
              ? agent.paymentPreferences
                  .map(
                    (p) =>
                      `${p.hederaId ?? p.addressHex ?? 'unknown'} (chain ${String(p.chainId ?? '')})`,
                  )
                  .join(', ')
              : '—';
          const topics = Object.entries(agent.texts)
            .filter(([k, v]) => k.startsWith('hcs.topic.') && Boolean(v))
            .map(([k, v]) => {
              const id = v ?? '';
              return `<a href="https://hashscan.io/testnet/topic/${escHtml(id)}" target="_blank" rel="noopener noreferrer">${escHtml(k.replace('hcs.topic.', ''))}: ${escHtml(id)}</a>`;
            })
            .join(' · ');

          return `<div class="stat">
            <div class="stat-label">${escHtml(agent.role)} agent</div>
            <div class="stat-value"><a href="${escHtml(agent.ensAppUrl)}" target="_blank" rel="noopener noreferrer">${escHtml(agent.ensName)}</a></div>
            <div class="stat-sub">Hedera (coin 3030): ${
              agent.hederaAccountId
                ? `<a href="https://hashscan.io/testnet/account/${escHtml(agent.hederaAccountId)}" target="_blank" rel="noopener noreferrer">${escHtml(agent.hederaAccountId)}</a>`
                : 'Unresolved'
            }</div>
            ${agent.texts['description'] ? `<div class="stat-sub">${escHtml(agent.texts['description'])}</div>` : ''}
            ${agent.texts['agent-endpoint[x402]'] ? `<div class="stat-sub">Endpoint: <code>${escHtml(agent.texts['agent-endpoint[x402]'])}</code></div>` : ''}
            ${agent.texts['agent-capabilities'] ? `<div class="stat-sub">Capabilities: <code>${escHtml(agent.texts['agent-capabilities'])}</code></div>` : ''}
            <div class="stat-sub">ENSIP-31 Payment Prefs: ${escHtml(prefs)}</div>
            ${topics ? `<div class="stat-sub">HCS Topics: ${topics}</div>` : ''}
          </div>`;
        })
        .join('')}
    </div>
  </section>`;
}

function formatInrPaise(paise: number): string {
  return `₹${(paise / 100).toFixed(2)}`;
}

function renderListingsSection(state: DashboardViewState['listingsState']): string {
  if (!state || state.status !== 'ready' || state.data.listings.length === 0) {
    return '';
  }
  const { listings, pilotListingCount, teamDemoListingCount } = state.data;
  return `<section class="card" aria-label="Live listings">
    <h2>Live Listings</h2>
    <p class="stat-sub">
      Pilot listings: <strong>${String(pilotListingCount)}</strong>${
        teamDemoListingCount > 0
          ? ` · Team demo listings: <strong>${String(teamDemoListingCount)}</strong> (excluded from pilot counts)`
          : ''
      }
    </p>
    <div class="table-wrap">
      <table>
        <thead>
          <tr><th>Product</th><th>Shop</th><th>Qty</th><th>Live Price</th><th>Next Drop (IST)</th><th>Delists (IST)</th><th>Photo</th></tr>
        </thead>
        <tbody>
          ${listings
            .map((item) => {
              const badgeHtml = item.badge
                ? ` <span class="badge" style="background:#fff4db; color:#7a4f00;">${escHtml(item.badge)}</span>`
                : '';
              return `<tr>
                <td><strong>${escHtml(item.productName)}</strong><br/><span class="stat-sub">${escHtml(item.category)} · ${escHtml(item.dateType)} ${escHtml(item.expiryDate)}</span></td>
                <td>${escHtml(item.shopName)}${badgeHtml}</td>
                <td>${String(item.qty)}</td>
                <td><strong>${escHtml(formatInrPaise(item.currentPricePaise))}</strong><br/><span class="stat-sub">MRP ${escHtml(formatInrPaise(item.listPricePaise))}</span></td>
                <td><code>${escHtml(item.nextPriceDropAtIst ?? 'At floor')}</code></td>
                <td><code>${escHtml(item.delistAtIst)}</code></td>
                <td><a href="${escHtml(item.photoUrl)}" target="_blank" rel="noopener noreferrer">Evidence</a></td>
              </tr>`;
            })
            .join('')}
        </tbody>
      </table>
    </div>
  </section>`;
}

function renderClaimsSection(state: DashboardViewState['claimsState']): string {
  if (!state || state.status !== 'ready' || state.data.claims.length === 0) {
    return '';
  }
  return `<section class="card" aria-label="Live claims">
    <h2>Live Claims (Rail B Escrow)</h2>
    <div class="table-wrap">
      <table>
        <thead>
          <tr><th>Listing</th><th>Buyer</th><th>Qty / Price Paid</th><th>Escrow Status</th><th>HashScan Proofs</th></tr>
        </thead>
        <tbody>
          ${state.data.claims
            .map((c) => {
              const shopBadge = c.shopBadge
                ? ` <span class="badge" style="background:#fff4db; color:#7a4f00;">${escHtml(c.shopBadge)}</span>`
                : '';
              const buyerBadge = c.buyerBadge
                ? ` <span class="badge" style="background:#fff4db; color:#7a4f00;">${escHtml(c.buyerBadge)}</span>`
                : '';
              const links = [
                c.hashscan.escrowAccountUrl
                  ? `<a href="${escHtml(c.hashscan.escrowAccountUrl)}" target="_blank" rel="noopener noreferrer">Escrow</a>`
                  : '',
                c.hashscan.createTxUrl
                  ? `<a href="${escHtml(c.hashscan.createTxUrl)}" target="_blank" rel="noopener noreferrer">Create</a>`
                  : '',
                c.hashscan.associateTxUrl
                  ? `<a href="${escHtml(c.hashscan.associateTxUrl)}" target="_blank" rel="noopener noreferrer">Assoc</a>`
                  : '',
                c.hashscan.fundingTxUrl
                  ? `<a href="${escHtml(c.hashscan.fundingTxUrl)}" target="_blank" rel="noopener noreferrer">Fund</a>`
                  : '',
                c.hashscan.releaseTxUrl
                  ? `<a href="${escHtml(c.hashscan.releaseTxUrl)}" target="_blank" rel="noopener noreferrer">Release</a>`
                  : '',
                c.hashscan.refundTxUrl
                  ? `<a href="${escHtml(c.hashscan.refundTxUrl)}" target="_blank" rel="noopener noreferrer">Refund</a>`
                  : '',
              ]
                .filter(Boolean)
                .join(' · ');
              return `<tr>
                <td><strong>${escHtml(c.productName)}</strong><br/><span class="stat-sub">${escHtml(c.shopName)}${shopBadge}</span></td>
                <td>${escHtml(c.buyerName)}${buyerBadge}<br/><span class="stat-sub">${escHtml(c.buyerType)}</span></td>
                <td>Qty ${String(c.qty)} · <strong>${escHtml(formatInrPaise(c.totalPaise))}</strong><br/><span class="stat-sub">${escHtml(formatFixedUnits(c.amountTinybars, 8))} ${escHtml(c.asset)}</span></td>
                <td><strong>${escHtml(c.escrowState ?? c.orderStatus)}</strong><br/><span class="stat-sub">Deadline ${escHtml(c.deadlineIst)}</span></td>
                <td>${links || '—'}</td>
              </tr>`;
            })
            .join('')}
        </tbody>
      </table>
    </div>
  </section>`;
}

function renderPendingBuyersAdminBlock(state: DashboardViewState): string {
  if (!state.hasAdminToken) return '';
  const pending = (state.adminBuyersState?.buyers ?? []).filter((b) => b.status === 'pending');
  return `<div class="admin-pending-buyers" style="margin-top:12px;">
    <h3 style="margin:0 0 6px; font-size:14px;">Pending Buyers (${String(pending.length)})</h3>
    ${
      pending.length === 0
        ? '<p class="stat-sub" style="margin:0;">No pending buyer applications.</p>'
        : `<div class="table-wrap"><table>
            <thead><tr><th>Buyer</th><th>Type</th><th>Budget</th><th>Action</th></tr></thead>
            <tbody>
              ${pending
                .map((buyer) => {
                  const badgeHtml = buyer.badge
                    ? ` <span class="badge" style="background:#fff4db; color:#7a4f00;">${escHtml(buyer.badge)}</span>`
                    : '';
                  return `<tr>
                    <td><strong>${escHtml(buyer.name)}</strong><br/><code>${escHtml(buyer.id)}</code></td>
                    <td>${escHtml(buyer.type)}${badgeHtml}</td>
                    <td>${escHtml(formatInrPaise(buyer.dailyLimitPaise))}</td>
                    <td><button type="button" class="approve-buyer-btn" data-approve-buyer-id="${escHtml(buyer.id)}" ${state.adminBusy ? 'disabled' : ''}>Approve</button></td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table></div>`
    }
  </div>`;
}

function renderPendingShopsAdminBlock(state: DashboardViewState): string {
  if (!state.hasAdminToken) return '';
  const pending = (state.adminShopsState?.shops ?? []).filter((s) => s.status === 'pending');
  return `<div class="admin-pending-shops" style="margin-top:12px;">
    <h3 style="margin:0 0 6px; font-size:14px;">Pending Shops (${String(pending.length)})</h3>
    ${
      pending.length === 0
        ? '<p class="stat-sub" style="margin:0;">No pending shop applications.</p>'
        : `<div class="table-wrap"><table>
            <thead><tr><th>Shop</th><th>Type</th><th>FSSAI</th><th>Action</th></tr></thead>
            <tbody>
              ${pending
                .map((shop) => {
                  const badgeHtml = shop.badge
                    ? ` <span class="badge" style="background:#fff4db; color:#7a4f00;">${escHtml(shop.badge)}</span>`
                    : '';
                  return `<tr>
                    <td><strong>${escHtml(shop.name)}</strong><br/><code>${escHtml(shop.id)}</code></td>
                    <td>${escHtml(shop.shopType)}${badgeHtml}</td>
                    <td>${escHtml(shop.fssaiStatus)}${shop.coldChainApproved ? ' · cold-chain' : ''}</td>
                    <td><button type="button" class="approve-shop-btn" data-approve-shop-id="${escHtml(shop.id)}" ${state.adminBusy ? 'disabled' : ''}>Approve</button></td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table></div>`
    }
  </div>`;
}

/** Pure HTML renderer for the public dashboard (`/`). Every numeric figure comes strictly from API state. */
export function renderDashboardHtml(state: DashboardViewState): string {
  const ledger = state.ledgerState.status === 'ready' ? state.ledgerState.data : null;
  const agents = state.agentsState.status === 'ready' ? state.agentsState.data : null;
  const topics = collectHcsTopics(ledger, agents);

  return `<main class="dash-shell">
    <section class="card" aria-label="Overview">
      <div class="badges" style="align-items:center;">
        <span class="badge">Hedera testnet</span>
        <span class="badge badge-sepolia">ENS on Sepolia</span>
        <div style="margin-left:auto; display:flex; gap:8px; flex-wrap:wrap;">
          <a class="link-pill" href="/shop">Shop Capture (/shop)</a>
          <a class="link-pill" href="/buyer">Buyer Portal (/buyer)</a>
          <a class="link-pill" href="/demo">Live Demo (/demo)</a>
        </div>
      </div>
      <h1>ShelfLife</h1>
      <p class="lead">
        ShelfLife coordinates autonomous market and forecast agents to clear near-expiry stock from Indian kirana shops before food spoils.
        Agent books settle on Hedera testnet with verifiable HCS logs, while agent identities and payment preferences resolve from Sepolia ENSv2 records.
      </p>
      <p class="stat-sub">Hackathon prototype on Hedera testnet and Ethereum Sepolia — no mainnet assets.</p>
      ${
        state.shopsCountsState || state.buyersCountsState
          ? `<div class="stat-sub" style="margin-top:8px;">
              <strong>Live Participants:</strong>
              Pilot shops: <strong>${String(state.shopsCountsState?.pilotCount ?? 0)}</strong> ·
              Team demo shops: <strong>${String(state.shopsCountsState?.teamDemoCount ?? 0)}</strong> ·
              Pilot buyers: <strong>${String(state.buyersCountsState?.pilotCount ?? 0)}</strong> ·
              Team demo buyers: <strong>${String(state.buyersCountsState?.teamDemoCount ?? 0)}</strong>
              ${
                (state.shopsCountsState?.testEntryCount ?? 0) > 0 ||
                (state.buyersCountsState?.testEntryCount ?? 0) > 0
                  ? ` · <span class="muted">Test entries excluded: ${String(
                      state.shopsCountsState?.testEntryCount ?? 0,
                    )} shops, ${String(state.buyersCountsState?.testEntryCount ?? 0)} buyers</span>`
                  : ''
              }
            </div>`
          : ''
      }
      ${
        state.hasAdminToken
          ? `<div class="admin-bar">
              <button type="button" id="admin-run-cycle-btn" ${state.adminBusy ? 'disabled' : ''}>
                ${state.adminBusy ? 'Running market cycle...' : 'Run agent cycle'}
              </button>
              ${state.adminStatusMessage ? `<span class="status">${escHtml(state.adminStatusMessage)}</span>` : ''}
            </div>
            ${renderPendingShopsAdminBlock(state)}
            ${renderPendingBuyersAdminBlock(state)}`
          : ''
      }
    </section>

    ${renderListingsSection(state.listingsState)}
    ${renderClaimsSection(state.claimsState)}
    ${renderBooksSection(state.ledgerState)}
    ${renderDecisionsSection(state.ledgerState)}
    ${renderPaidApiSection(state.quoteProbe)}
    ${renderEnsLookupSection(state.ensLookup, state.agentsState)}
    ${renderAgentIdentitiesSection(state.agentsState)}

    <section class="card" aria-label="Links">
      <h2>Links</h2>
      <div class="link-list">
        <a class="link-pill" href="${GITHUB_REPO_URL}" target="_blank" rel="noopener noreferrer">GitHub Repo</a>
        <a class="link-pill" href="/demo">Live Demo (/demo)</a>
        <a class="link-pill" href="/shop">Shop Capture PWA (/shop)</a>
        <a class="link-pill" href="/buyer">Buyer Portal (/buyer)</a>
        ${topics
          .map(
            (t) =>
              `<a class="link-pill" href="${escHtml(t.hashscanUrl)}" target="_blank" rel="noopener noreferrer">HCS ${escHtml(t.name)} (${escHtml(t.topicId)})</a>`,
          )
          .join('')}
      </div>
    </section>
  </main>`;
}
