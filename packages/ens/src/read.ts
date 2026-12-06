import { addEnsContracts } from '@ensdomains/ensjs';
import {
  createPublicClient,
  decodeAbiParameters,
  encodeFunctionData,
  http,
  namehash,
  toHex,
  type Address,
  type Hex,
} from 'viem';
import { sepolia } from 'viem/chains';
import { packetToBytes } from 'viem/ens';
import { canReadEns, getAgentEnsNames, type EnsAgentRole, type EnsConfig } from './config.js';
import {
  ENSIP31_DATA_KEY,
  HEDERA_COIN_TYPE,
  MARKET_LEDGER_TEXT_KEYS,
  STATIC_ENS_TEXT_KEYS,
  decodeEnsip31Entries,
  hederaHexToAccountId,
  type Erc7930Entry,
} from './records.js';

const I_DATA_RESOLVER_ABI = [
  {
    name: 'data',
    type: 'function',
    stateMutability: 'view',
    inputs: [
      { name: 'node', type: 'bytes32' },
      { name: 'key', type: 'string' },
    ],
    outputs: [{ name: '', type: 'bytes' }],
  },
] as const;

const UNIVERSAL_RESOLVER_RESOLVE_ABI = [
  {
    name: 'resolve',
    type: 'function',
    stateMutability: 'view',
    inputs: [
      { name: 'name', type: 'bytes' },
      { name: 'data', type: 'bytes' },
    ],
    outputs: [
      { name: '', type: 'bytes' },
      { name: 'resolver', type: 'address' },
    ],
  },
] as const;

export interface EnsReadClient {
  chain: { contracts: { ensUniversalResolver: { address: Address } } };
  getEnsAddress: (args: { name: string; coinType?: number }) => Promise<string | null>;
  getEnsText: (args: { name: string; key: string }) => Promise<string | null>;
  getEnsResolver?: ((args: { name: string }) => Promise<Address | null>) | undefined;
  readContract: (args: {
    address: Address;
    abi: typeof UNIVERSAL_RESOLVER_RESOLVE_ABI;
    functionName: 'resolve';
    args: readonly [Hex, Hex];
  }) => Promise<readonly [Hex, Address]>;
}

export interface ResolvedEnsAgent {
  role: EnsAgentRole | 'discovered';
  ensName: string;
  ensAppUrl: string;
  resolverAddress: string | null;
  hederaAddressHex: string | null;
  hederaAccountId: string | null;
  texts: Record<string, string | null>;
  paymentPreferencesHex: Hex | null;
  paymentPreferences: Erc7930Entry[];
}

export interface X402PaymentAcceptEntry {
  scheme?: string | undefined;
  network: string;
  asset: string;
  amount: string;
  payTo: string;
  extra?: Record<string, unknown> | undefined;
}

export interface EnsX402AcceptVerification {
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

export interface EnsX402VerificationSummary {
  verified: boolean;
  payToMatchesEns: boolean;
  assetMatchesEns: boolean;
  badgeText: string;
  reasons: string[];
  checks: EnsX402AcceptVerification[];
}

export interface EnsX402DiscoveryResult {
  configured: boolean;
  network: 'sepolia';
  ensName: string;
  ensAppUrl: string;
  resolverAddress: string | null;
  hederaAccountId: string | null;
  hederaAddressHex: string | null;
  endpoint: string | null;
  probeUrl: string | null;
  texts: Record<string, string | null>;
  paymentPreferencesHex: Hex | null;
  paymentPreferences: Erc7930Entry[];
  probe: {
    ok: boolean;
    httpStatus: number | null;
    accepts: X402PaymentAcceptEntry[];
    error: string | null;
  };
  verification: EnsX402VerificationSummary;
}

export interface ResolvedEnsAgentsResult {
  configured: boolean;
  network: 'sepolia';
  parentName: string | null;
  agents: ResolvedEnsAgent[];
}

export function createSepoliaEnsPublicClient(rpcUrl: string): EnsReadClient {
  return createPublicClient({
    chain: addEnsContracts(sepolia),
    transport: http(rpcUrl),
  }) as unknown as EnsReadClient;
}

/** Read an ENSIP-24 `data(bytes32,string)` record through Sepolia's ENSv2 `UniversalResolver`. */
export async function readEnsDataRecord(
  client: Pick<EnsReadClient, 'chain' | 'readContract'>,
  ensName: string,
  key: string,
): Promise<{ dataHex: Hex | null; resolverAddress: Address | null }> {
  try {
    const dnsName = toHex(packetToBytes(ensName));
    const inner = encodeFunctionData({
      abi: I_DATA_RESOLVER_ABI,
      functionName: 'data',
      args: [namehash(ensName), key],
    });
    const [encodedResult, resolver] = await client.readContract({
      address: client.chain.contracts.ensUniversalResolver.address,
      abi: UNIVERSAL_RESOLVER_RESOLVE_ABI,
      functionName: 'resolve',
      args: [dnsName, inner],
    });
    const [decoded] = decodeAbiParameters([{ type: 'bytes' }], encodedResult);
    return {
      dataHex: decoded === '0x' ? null : decoded,
      resolverAddress: resolver,
    };
  } catch {
    return { dataHex: null, resolverAddress: null };
  }
}

/** Resolve one ShelfLife or arbitrary agent ENS name live on Sepolia using `viem`. */
export async function resolveSingleEnsAgent(
  client: EnsReadClient,
  ensName: string,
  role: EnsAgentRole | 'discovered' = 'discovered',
): Promise<ResolvedEnsAgent> {
  const keys =
    role === 'market'
      ? [...STATIC_ENS_TEXT_KEYS, ...MARKET_LEDGER_TEXT_KEYS]
      : [...STATIC_ENS_TEXT_KEYS];

  const [hederaAddressHex, resolverFromViem, dataResult, ...textValues] = await Promise.all([
    client.getEnsAddress({ name: ensName, coinType: HEDERA_COIN_TYPE }).catch(() => null),
    client.getEnsResolver
      ? client.getEnsResolver({ name: ensName }).catch(() => null)
      : Promise.resolve(null),
    readEnsDataRecord(client, ensName, ENSIP31_DATA_KEY),
    ...keys.map((key) => client.getEnsText({ name: ensName, key }).catch(() => null)),
  ]);

  const texts: Record<string, string | null> = {};
  keys.forEach((key, idx) => {
    texts[key] = textValues[idx] ?? null;
  });

  return {
    role,
    ensName,
    ensAppUrl: `https://sepolia.app.ens.domains/${ensName}`,
    resolverAddress: resolverFromViem ?? dataResult.resolverAddress ?? null,
    hederaAddressHex,
    hederaAccountId: hederaHexToAccountId(hederaAddressHex),
    texts,
    paymentPreferencesHex: dataResult.dataHex,
    paymentPreferences: decodeEnsip31Entries(dataResult.dataHex),
  };
}

/** Resolve any ENS agent name live on Sepolia, inferring role text keys cleanly without hardcoding values. */
export async function resolveEnsAgentByName(
  client: EnsReadClient,
  ensName: string,
): Promise<ResolvedEnsAgent> {
  const cleanName = ensName.trim().toLowerCase();
  const inferredRole: EnsAgentRole | 'discovered' = cleanName.startsWith('market.')
    ? 'market'
    : cleanName.startsWith('forecast.')
      ? 'forecast'
      : 'discovered';
  return resolveSingleEnsAgent(client, cleanName, inferredRole);
}

/** Normalize an x402 Hedera asset identifier (`HBAR` -> `0.0.0`). */
export function normalizeHederaAssetId(asset: string): string {
  const clean = asset.trim();
  return clean.toUpperCase() === 'HBAR' ? '0.0.0' : clean;
}

function hederaNetworkToChainId(network: string): number | null {
  const clean = network.trim().toLowerCase();
  if (clean === 'hedera:testnet' || clean === 'eip155:296') return 296;
  if (clean === 'hedera:mainnet' || clean === 'eip155:295') return 295;
  const eip = /^eip155:(\d+)$/.exec(clean);
  return eip?.[1] ? Number(eip[1]) : null;
}

/** Extract a valid HTTP(S) x402 endpoint URL from ENSIP-26 text records (`agent-endpoint[x402]` or `agent-context`). */
export function extractEnsX402Endpoint(texts: Record<string, string | null>): string | null {
  const direct = texts['agent-endpoint[x402]']?.trim();
  if (direct && /^https?:\/\//i.test(direct)) {
    return direct;
  }
  const rawCtx = texts['agent-context']?.trim();
  if (rawCtx?.startsWith('{')) {
    try {
      const parsed = JSON.parse(rawCtx) as { x402Endpoint?: unknown };
      if (
        typeof parsed.x402Endpoint === 'string' &&
        /^https?:\/\//i.test(parsed.x402Endpoint.trim())
      ) {
        return parsed.x402Endpoint.trim();
      }
    } catch {
      return null;
    }
  }
  return null;
}

function withDefaultQuoteQuery(url: URL, expiryDateYmd?: string): URL {
  const next = new URL(url.toString());
  const futureDate =
    expiryDateYmd?.trim() || new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  if (!next.searchParams.has('listPricePaise')) next.searchParams.set('listPricePaise', '10000');
  if (!next.searchParams.has('category')) next.searchParams.set('category', 'staples');
  if (!next.searchParams.has('dateType')) next.searchParams.set('dateType', 'best_before');
  if (!next.searchParams.has('expiryDate')) next.searchParams.set('expiryDate', futureDate);
  return next;
}

/** Parse x402 `accepts` array from a `PAYMENT-REQUIRED` header or JSON body. */
export function parseX402PaymentRequired(
  headers: { get: (name: string) => string | null },
  bodyText: string,
): X402PaymentAcceptEntry[] {
  const sanitize = (raw: unknown): X402PaymentAcceptEntry[] => {
    if (!Array.isArray(raw)) return [];
    const out: X402PaymentAcceptEntry[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      if (
        typeof obj['network'] === 'string' &&
        typeof obj['asset'] === 'string' &&
        typeof obj['amount'] === 'string' &&
        typeof obj['payTo'] === 'string'
      ) {
        out.push({
          scheme: typeof obj['scheme'] === 'string' ? obj['scheme'] : undefined,
          network: obj['network'],
          asset: obj['asset'],
          amount: obj['amount'],
          payTo: obj['payTo'],
          extra:
            obj['extra'] && typeof obj['extra'] === 'object' && !Array.isArray(obj['extra'])
              ? (obj['extra'] as Record<string, unknown>)
              : undefined,
        });
      }
    }
    return out;
  };

  const hdr = headers.get('PAYMENT-REQUIRED') ?? headers.get('payment-required');
  if (hdr) {
    try {
      const decoded = JSON.parse(Buffer.from(hdr, 'base64').toString('utf8')) as {
        accepts?: unknown;
      };
      const fromHdr = sanitize(decoded.accepts);
      if (fromHdr.length > 0) return fromHdr;
    } catch {
      // fall back to response body
    }
  }

  try {
    const body = JSON.parse(bodyText) as {
      accepts?: unknown;
      paymentRequired?: { accepts?: unknown };
    };
    const nested = sanitize(body.paymentRequired?.accepts);
    if (nested.length > 0) return nested;
    return sanitize(body.accepts);
  } catch {
    return [];
  }
}

/**
 * Verify that every HTTP 402 `payTo` account matches the resolved ENS coin-3030 Hedera account
 * and at least one offered payment asset appears in the resolved ENSIP-31 `payment-preference`.
 */
export function verifyEns402Accepts(params: {
  ensAgent: ResolvedEnsAgent;
  accepts: readonly X402PaymentAcceptEntry[];
  httpStatus?: number | null | undefined;
  probeError?: string | null | undefined;
}): EnsX402VerificationSummary {
  const { ensAgent, accepts, httpStatus, probeError } = params;
  const checks: EnsX402AcceptVerification[] = accepts.map((req) => {
    const payToMatches = Boolean(
      ensAgent.hederaAccountId && req.payTo.trim() === ensAgent.hederaAccountId,
    );
    const normalizedHederaAsset = normalizeHederaAssetId(req.asset);
    const expectedChainId = hederaNetworkToChainId(req.network);
    const assetInPreferences =
      ensAgent.paymentPreferences.length > 0 &&
      ensAgent.paymentPreferences.some(
        (pref) =>
          (expectedChainId === null || pref.chainId === expectedChainId) &&
          pref.hederaId === normalizedHederaAsset,
      );
    return {
      scheme: req.scheme ?? null,
      network: req.network,
      asset: req.asset,
      normalizedHederaAsset,
      amount: req.amount,
      payTo: req.payTo,
      payToMatches,
      assetInPreferences,
      verified: payToMatches && assetInPreferences,
    };
  });

  const reasons: string[] = [];
  if (!ensAgent.hederaAccountId) {
    reasons.push(`ENS name "${ensAgent.ensName}" has no coin-3030 Hedera account resolved`);
  }
  if (ensAgent.paymentPreferences.length === 0) {
    reasons.push(`ENS name "${ensAgent.ensName}" has no ENSIP-31 payment preferences`);
  }
  if (probeError) {
    reasons.push(probeError);
  } else if (httpStatus !== undefined && httpStatus !== null && httpStatus !== 402) {
    reasons.push(`Expected HTTP 402 from endpoint, got HTTP ${String(httpStatus)}`);
  }
  if (checks.length === 0 && !probeError) {
    reasons.push('Endpoint returned no HTTP 402 payment requirements');
  }
  for (const c of checks) {
    if (!c.payToMatches && ensAgent.hederaAccountId) {
      reasons.push(
        `402 payTo (${c.payTo}) does not match ENS coin-3030 account (${ensAgent.hederaAccountId})`,
      );
    }
    if (!c.assetInPreferences && ensAgent.paymentPreferences.length > 0) {
      reasons.push(
        `402 asset (${c.asset} on ${c.network}) is not listed in ENSIP-31 payment preferences`,
      );
    }
  }

  const payToMatchesEns =
    Boolean(ensAgent.hederaAccountId) && checks.length > 0 && checks.every((c) => c.payToMatches);
  const assetMatchesEns = checks.some((c) => c.assetInPreferences);
  const verified =
    (httpStatus === undefined || httpStatus === null || httpStatus === 402) &&
    !probeError &&
    payToMatchesEns &&
    checks.some((c) => c.verified);

  return {
    verified,
    payToMatchesEns,
    assetMatchesEns,
    badgeText: verified ? 'verified: 402 pay-to matches ENS' : 'verification failed',
    reasons: Array.from(new Set(reasons)),
    checks,
  };
}

/**
 * Given only an ENS name, resolve its ENSIP-26 endpoint, ENSIP-31 payment preferences, and
 * coin-3030 Hedera address live on Sepolia, probe the endpoint for HTTP 402 requirements, and
 * verify pay-to & asset consistency without making any payment.
 */
export async function discoverAndVerifyAgentByEns(params: {
  client: EnsReadClient;
  ensName: string;
  fetchImpl?: typeof fetch | undefined;
  expiryDateYmd?: string | undefined;
}): Promise<EnsX402DiscoveryResult> {
  const ensAgent = await resolveEnsAgentByName(params.client, params.ensName);
  const endpoint = extractEnsX402Endpoint(ensAgent.texts);

  if (!endpoint) {
    const verification = verifyEns402Accepts({
      ensAgent,
      accepts: [],
      probeError: `ENS name "${ensAgent.ensName}" has no ENSIP-26 agent-endpoint[x402] text record`,
    });
    return {
      configured: true,
      network: 'sepolia',
      ensName: ensAgent.ensName,
      ensAppUrl: ensAgent.ensAppUrl,
      resolverAddress: ensAgent.resolverAddress,
      hederaAccountId: ensAgent.hederaAccountId,
      hederaAddressHex: ensAgent.hederaAddressHex,
      endpoint: null,
      probeUrl: null,
      texts: ensAgent.texts,
      paymentPreferencesHex: ensAgent.paymentPreferencesHex,
      paymentPreferences: ensAgent.paymentPreferences,
      probe: {
        ok: false,
        httpStatus: null,
        accepts: [],
        error: verification.reasons[0] ?? 'Missing ENSIP-26 x402 endpoint',
      },
      verification,
    };
  }

  const fetchFn = params.fetchImpl ?? fetch;
  const parsedUrl = new URL(endpoint);
  let targetUrl =
    parsedUrl.pathname.endsWith('/quote') && !parsedUrl.searchParams.has('listPricePaise')
      ? withDefaultQuoteQuery(parsedUrl, params.expiryDateYmd).toString()
      : parsedUrl.toString();

  let httpStatus: number | null = null;
  let accepts: X402PaymentAcceptEntry[] = [];
  let probeError: string | null = null;

  try {
    let response = await fetchFn(targetUrl, { method: 'GET' });
    if (response.status === 400 && !new URL(targetUrl).searchParams.has('listPricePaise')) {
      targetUrl = withDefaultQuoteQuery(new URL(targetUrl), params.expiryDateYmd).toString();
      response = await fetchFn(targetUrl, { method: 'GET' });
    }
    httpStatus = response.status;
    const bodyText = await response.text();
    accepts = parseX402PaymentRequired(response.headers, bodyText);
    if (httpStatus !== 402) {
      probeError = `Expected HTTP 402 from ${targetUrl}, received HTTP ${String(httpStatus)}`;
    }
  } catch (err: unknown) {
    probeError = err instanceof Error ? err.message : 'Endpoint probe failed';
  }

  const verification = verifyEns402Accepts({
    ensAgent,
    accepts,
    httpStatus,
    probeError,
  });

  return {
    configured: true,
    network: 'sepolia',
    ensName: ensAgent.ensName,
    ensAppUrl: ensAgent.ensAppUrl,
    resolverAddress: ensAgent.resolverAddress,
    hederaAccountId: ensAgent.hederaAccountId,
    hederaAddressHex: ensAgent.hederaAddressHex,
    endpoint,
    probeUrl: targetUrl,
    texts: ensAgent.texts,
    paymentPreferencesHex: ensAgent.paymentPreferencesHex,
    paymentPreferences: ensAgent.paymentPreferences,
    probe: {
      ok: httpStatus === 402 && accepts.length > 0,
      httpStatus,
      accepts,
      error: probeError,
    },
    verification,
  };
}

/**
 * Resolve `market.<parent>` and `forecast.<parent>` live on Sepolia via `viem`.
 * Returns an empty `agents` array cleanly when ENS env vars are not configured.
 */
export async function resolveConfiguredEnsAgents(
  config: EnsConfig,
  clientOverride?: EnsReadClient,
): Promise<ResolvedEnsAgentsResult> {
  if (!canReadEns(config)) {
    return {
      configured: false,
      network: 'sepolia',
      parentName: null,
      agents: [],
    };
  }
  const client = clientOverride ?? createSepoliaEnsPublicClient(config.rpcUrl);
  const names = getAgentEnsNames(config.parentName);
  const [market, forecast] = await Promise.all([
    resolveSingleEnsAgent(client, names.market, 'market'),
    resolveSingleEnsAgent(client, names.forecast, 'forecast'),
  ]);
  return {
    configured: true,
    network: 'sepolia',
    parentName: config.parentName,
    agents: [market, forecast],
  };
}
