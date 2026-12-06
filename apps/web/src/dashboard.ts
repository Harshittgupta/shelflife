import './styles.css';
import {
  renderDashboardHtml,
  type AdminBuyersResponse,
  type AdminShopsResponse,
  type AgentLedgerResponse,
  type AgentsResponse,
  type ClaimsResponse,
  type DashboardViewState,
  type EnsResolveResponse,
  type ListingsResponse,
  type PublicParticipantCounts,
  type QuotePaymentRequirementView,
} from './dashboard-render.js';

const API_BASE =
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.['VITE_API_URL'] ??
  '';

function apiUrl(path: string): string {
  return `${API_BASE.replace(/\/+$/, '')}${path}`;
}

function defaultFutureExpiryDate(): string {
  return new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
}

function extractPaymentAccepts(
  payload: Record<string, unknown>,
  response: Response,
): QuotePaymentRequirementView[] {
  const fromBody = payload['paymentRequired'] as
    { accepts?: QuotePaymentRequirementView[] } | undefined;
  if (fromBody && Array.isArray(fromBody.accepts)) {
    return fromBody.accepts;
  }
  const header =
    response.headers.get('PAYMENT-REQUIRED') ?? response.headers.get('payment-required');
  if (!header) return [];
  try {
    const decoded = JSON.parse(atob(header)) as { accepts?: QuotePaymentRequirementView[] };
    return Array.isArray(decoded.accepts) ? decoded.accepts : [];
  } catch {
    return [];
  }
}

function readStoredAdminToken(): string | null {
  try {
    const val = window.localStorage.getItem('ADMIN_TOKEN')?.trim();
    return val || null;
  } catch {
    return null;
  }
}

function initDashboard(): void {
  const foundRoot = document.querySelector<HTMLDivElement>('#app');
  if (!foundRoot) return;
  const root: HTMLDivElement = foundRoot;

  const quotePath = `/quote?listPricePaise=10000&category=staples&dateType=best_before&expiryDate=${defaultFutureExpiryDate()}`;
  const fullQuoteUrl =
    typeof window !== 'undefined' ? `${window.location.origin}${apiUrl(quotePath)}` : quotePath;

  const state: DashboardViewState = {
    ledgerState: { status: 'loading' },
    agentsState: { status: 'loading' },
    listingsState: { status: 'loading' },
    claimsState: { status: 'loading' },
    ensLookup: { status: 'idle', query: '' },
    quoteProbe: { status: 'loading', probeUrl: fullQuoteUrl, accepts: [] },
    hasAdminToken: readStoredAdminToken() !== null,
    adminBusy: false,
    adminStatusMessage: '',
  };

  const render = (): void => {
    state.hasAdminToken = readStoredAdminToken() !== null;
    root.innerHTML = renderDashboardHtml(state);
    const ensForm = root.querySelector<HTMLFormElement>('#ens-lookup-form');
    const ensInput = root.querySelector<HTMLInputElement>('#ens-lookup-input');
    if (ensInput) {
      ensInput.addEventListener('input', () => {
        const q = ensInput.value;
        if (state.ensLookup) {
          state.ensLookup = { ...state.ensLookup, query: q };
        } else {
          state.ensLookup = { status: 'idle', query: q };
        }
      });
    }
    if (ensForm) {
      ensForm.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const name = (ensInput?.value ?? state.ensLookup?.query ?? '').trim();
        if (name) {
          void resolveAgentLookup(name);
        }
      });
    }
    root.querySelectorAll<HTMLButtonElement>('.ens-quick-btn').forEach((quickBtn) => {
      quickBtn.addEventListener('click', () => {
        const ensName = quickBtn.getAttribute('data-ens-name') ?? '';
        if (ensName) {
          void resolveAgentLookup(ensName);
        }
      });
    });
    const btn = root.querySelector<HTMLButtonElement>('#admin-run-cycle-btn');
    if (btn) {
      btn.addEventListener('click', () => {
        void triggerAdminCycle();
      });
    }
    root.querySelectorAll<HTMLButtonElement>('.approve-shop-btn').forEach((approveBtn) => {
      approveBtn.addEventListener('click', () => {
        const shopId = approveBtn.getAttribute('data-approve-shop-id') ?? '';
        if (shopId) {
          void approvePendingShop(shopId);
        }
      });
    });
    root.querySelectorAll<HTMLButtonElement>('.approve-buyer-btn').forEach((approveBtn) => {
      approveBtn.addEventListener('click', () => {
        const buyerId = approveBtn.getAttribute('data-approve-buyer-id') ?? '';
        if (buyerId) {
          void approvePendingBuyer(buyerId);
        }
      });
    });
  };

  async function refreshAll(): Promise<void> {
    const adminToken = readStoredAdminToken();
    const [
      ledgerRes,
      agentsRes,
      quoteRes,
      listingsRes,
      claimsRes,
      shopsRes,
      buyersRes,
      adminShopsRes,
      adminBuyersRes,
    ] = await Promise.allSettled([
      fetch(apiUrl('/agent/ledger'), { cache: 'no-store' }),
      fetch(apiUrl('/agents'), { cache: 'no-store' }),
      fetch(apiUrl(quotePath), { cache: 'no-store' }),
      fetch(apiUrl('/listings'), { cache: 'no-store' }),
      fetch(apiUrl('/claims'), { cache: 'no-store' }),
      fetch(apiUrl('/shops'), { cache: 'no-store' }),
      fetch(apiUrl('/buyers'), { cache: 'no-store' }),
      adminToken
        ? fetch(apiUrl('/admin/shops'), {
            cache: 'no-store',
            headers: { Authorization: `Bearer ${adminToken}` },
          })
        : Promise.resolve(null),
      adminToken
        ? fetch(apiUrl('/admin/buyers'), {
            cache: 'no-store',
            headers: { Authorization: `Bearer ${adminToken}` },
          })
        : Promise.resolve(null),
    ]);

    if (ledgerRes.status === 'fulfilled') {
      if (ledgerRes.value.ok) {
        state.ledgerState = {
          status: 'ready',
          data: (await ledgerRes.value.json()) as AgentLedgerResponse,
        };
      } else {
        state.ledgerState = {
          status: 'error',
          message: `HTTP ${String(ledgerRes.value.status)}`,
        };
      }
    } else {
      state.ledgerState = {
        status: 'error',
        message: ledgerRes.reason instanceof Error ? ledgerRes.reason.message : 'Network error',
      };
    }

    if (agentsRes.status === 'fulfilled' && agentsRes.value.ok) {
      state.agentsState = {
        status: 'ready',
        data: (await agentsRes.value.json()) as AgentsResponse,
      };
    } else {
      state.agentsState = {
        status: 'error',
        message:
          agentsRes.status === 'fulfilled'
            ? `HTTP ${String(agentsRes.value.status)}`
            : 'Network error',
      };
    }

    if (quoteRes.status === 'fulfilled') {
      const body = (await quoteRes.value.json().catch(() => ({}))) as Record<string, unknown>;
      const accepts = extractPaymentAccepts(body, quoteRes.value);
      if (quoteRes.value.status === 402 && accepts.length > 0) {
        state.quoteProbe = {
          status: 'ready',
          probeUrl: fullQuoteUrl,
          httpStatus: quoteRes.value.status,
          accepts,
        };
      } else {
        state.quoteProbe = {
          status: 'error',
          probeUrl: fullQuoteUrl,
          httpStatus: quoteRes.value.status,
          accepts: [],
          errorMessage: `Expected 402 payment requirements, got HTTP ${String(quoteRes.value.status)}`,
        };
      }
    } else {
      state.quoteProbe = {
        status: 'error',
        probeUrl: fullQuoteUrl,
        accepts: [],
        errorMessage: quoteRes.reason instanceof Error ? quoteRes.reason.message : 'Network error',
      };
    }

    if (listingsRes.status === 'fulfilled' && listingsRes.value.ok) {
      state.listingsState = {
        status: 'ready',
        data: (await listingsRes.value.json()) as ListingsResponse,
      };
    } else {
      state.listingsState = { status: 'error', message: 'Unavailable' };
    }

    if (claimsRes.status === 'fulfilled' && claimsRes.value.ok) {
      state.claimsState = {
        status: 'ready',
        data: (await claimsRes.value.json()) as ClaimsResponse,
      };
    } else {
      state.claimsState = { status: 'error', message: 'Unavailable' };
    }

    if (shopsRes.status === 'fulfilled' && shopsRes.value.ok) {
      state.shopsCountsState = (await shopsRes.value.json()) as PublicParticipantCounts;
    }

    if (buyersRes.status === 'fulfilled' && buyersRes.value.ok) {
      state.buyersCountsState = (await buyersRes.value.json()) as PublicParticipantCounts;
    }

    if (
      adminShopsRes.status === 'fulfilled' &&
      adminShopsRes.value !== null &&
      adminShopsRes.value.ok
    ) {
      state.adminShopsState = (await adminShopsRes.value.json()) as AdminShopsResponse;
    } else if (!adminToken) {
      state.adminShopsState = undefined;
    }

    if (
      adminBuyersRes.status === 'fulfilled' &&
      adminBuyersRes.value !== null &&
      adminBuyersRes.value.ok
    ) {
      state.adminBuyersState = (await adminBuyersRes.value.json()) as AdminBuyersResponse;
    } else if (!adminToken) {
      state.adminBuyersState = undefined;
    }

    render();
  }

  async function resolveAgentLookup(rawName: string): Promise<void> {
    const query = rawName.trim().toLowerCase();
    if (!query) return;
    state.ensLookup = { status: 'loading', query };
    render();
    try {
      const res = await fetch(apiUrl(`/agents/resolve?name=${encodeURIComponent(query)}`), {
        cache: 'no-store',
      });
      const body = (await res.json().catch(() => ({}))) as EnsResolveResponse & { error?: string };
      if (!res.ok) {
        state.ensLookup = {
          status: 'error',
          query,
          message: body.error ?? `Lookup failed (HTTP ${String(res.status)})`,
        };
      } else {
        state.ensLookup = { status: 'ready', query, data: body };
      }
    } catch (err: unknown) {
      state.ensLookup = {
        status: 'error',
        query,
        message: err instanceof Error ? err.message : 'ENS lookup request failed',
      };
    }
    render();
  }

  async function approvePendingBuyer(buyerId: string): Promise<void> {
    const token = readStoredAdminToken();
    if (!token || state.adminBusy) return;
    state.adminBusy = true;
    state.adminStatusMessage = '';
    render();
    try {
      const res = await fetch(apiUrl(`/admin/buyers/${encodeURIComponent(buyerId)}/approve`), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ approvedBy: 'operator-ui' }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        buyer?: { name: string; id: string };
        error?: string;
      };
      if (!res.ok || !body.buyer) {
        state.adminStatusMessage = `Approve buyer failed (${String(res.status)}): ${body.error ?? 'error'}`;
      } else {
        state.adminStatusMessage = `Approved buyer ${body.buyer.name} (${body.buyer.id}).`;
        await refreshAll();
      }
    } catch (err: unknown) {
      state.adminStatusMessage = err instanceof Error ? err.message : 'Request failed';
    } finally {
      state.adminBusy = false;
      render();
    }
  }

  async function approvePendingShop(shopId: string): Promise<void> {
    const token = readStoredAdminToken();
    if (!token || state.adminBusy) return;
    state.adminBusy = true;
    state.adminStatusMessage = '';
    render();
    try {
      const res = await fetch(apiUrl(`/admin/shops/${encodeURIComponent(shopId)}/approve`), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ approvedBy: 'operator-ui' }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        shop?: { name: string; id: string };
        pin?: string;
        error?: string;
      };
      if (!res.ok || !body.shop || !body.pin) {
        state.adminStatusMessage = `Approve failed (${String(res.status)}): ${body.error ?? 'error'}`;
      } else {
        state.adminStatusMessage = `Approved ${body.shop.name} (${body.shop.id}). One-time Shop PIN: ${body.pin}`;
        await refreshAll();
      }
    } catch (err: unknown) {
      state.adminStatusMessage = err instanceof Error ? err.message : 'Request failed';
    } finally {
      state.adminBusy = false;
      render();
    }
  }

  async function triggerAdminCycle(): Promise<void> {
    const token = readStoredAdminToken();
    if (!token || state.adminBusy) return;
    state.adminBusy = true;
    state.adminStatusMessage = '';
    render();
    try {
      const res = await fetch(apiUrl('/admin/agent/run-cycle'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = (await res.json().catch(() => ({}))) as {
        status?: string;
        error?: string;
        decision?: { outcome?: string; reason?: string };
      };
      if (!res.ok) {
        state.adminStatusMessage = `Error ${String(res.status)}: ${body.error ?? 'failed'}`;
      } else {
        const summary = body.decision?.reason
          ? `${body.status ?? 'ok'} — ${body.decision.reason}`
          : (body.status ?? 'ok');
        state.adminStatusMessage = `Cycle result: ${summary}`;
        await refreshAll();
      }
    } catch (err: unknown) {
      state.adminStatusMessage = err instanceof Error ? err.message : 'Request failed';
    } finally {
      state.adminBusy = false;
      render();
    }
  }

  render();
  void refreshAll();
}

initDashboard();
