import './styles.css';
import {
  renderDashboardHtml,
  type AgentLedgerResponse,
  type AgentsResponse,
  type DashboardViewState,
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
    quoteProbe: { status: 'loading', probeUrl: fullQuoteUrl, accepts: [] },
    hasAdminToken: readStoredAdminToken() !== null,
    adminBusy: false,
    adminStatusMessage: '',
  };

  const render = (): void => {
    state.hasAdminToken = readStoredAdminToken() !== null;
    root.innerHTML = renderDashboardHtml(state);
    const btn = root.querySelector<HTMLButtonElement>('#admin-run-cycle-btn');
    if (btn) {
      btn.addEventListener('click', () => {
        void triggerAdminCycle();
      });
    }
  };

  async function refreshAll(): Promise<void> {
    const [ledgerRes, agentsRes, quoteRes] = await Promise.allSettled([
      fetch(apiUrl('/agent/ledger'), { cache: 'no-store' }),
      fetch(apiUrl('/agents'), { cache: 'no-store' }),
      fetch(apiUrl(quotePath), { cache: 'no-store' }),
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

    render();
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
