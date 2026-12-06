import { assertNoPiiPayload } from '@shelflife/hedera';
import { bytesToHex, hexToBytes, type Hex } from 'viem';
import type { EnsAgentRole, EnsConfig } from './config.js';

/** SLIP-0044 coin type for Hedera (`HBAR`). */
export const HEDERA_COIN_TYPE = 3030;

/** Hedera Testnet EVM chain ID (`eth_chainId` 0x128 = 296). */
export const HEDERA_TESTNET_EVM_CHAIN_ID = 296n;

/** ENSIP-24 data record key standardized by ENSIP-31. */
export const ENSIP31_DATA_KEY = 'payment-preference';

export const STATIC_ENS_TEXT_KEYS = [
  'description',
  'agent-context',
  'agent-endpoint[x402]',
  'agent-capabilities',
  'shelflife.sold-by',
  'hcs.topic.fees',
  'hcs.topic.costs',
  'hcs.topic.forecast-calls',
  'hcs.topic.agent-decisions',
] as const;

export const MARKET_LEDGER_TEXT_KEYS = [
  'shelflife.revenue.hbar-tinybars',
  'shelflife.revenue.usdc-units',
  'shelflife.cost.hbar-tinybars',
  'shelflife.latest-decision',
  'shelflife.last-updated',
] as const;

export interface EnsTextRecordEntry {
  key: string;
  value: string;
}

export interface EnsAgentStaticSpec {
  role: EnsAgentRole;
  label: string;
  ensName: string;
  hederaAccountId: string;
  texts: EnsTextRecordEntry[];
  paymentPreferenceData: Hex;
}

export interface Erc7930Entry {
  version: number;
  chainTypeHex: Hex;
  chainReferenceHex: Hex;
  chainId: number | null;
  addressHex: Hex | null;
  hederaId: string | null;
}

export interface PublicLedgerSnapshotInput {
  totals: {
    revenueByAsset: Record<string, string>;
    costsByAsset: Record<string, string>;
  };
  recentEntries: Array<{
    topic?: string | undefined;
    topicId?: string | undefined;
    sequenceNumber?: number | undefined;
    consensusTimestamp?: string | undefined;
    hashscanTxUrl?: string | null | undefined;
    record?: Record<string, unknown> | undefined;
    type?: string | undefined;
    ts?: string | undefined;
    txId?: string | undefined;
    [key: string]: unknown;
  }>;
}

const ROLE_METADATA: Record<
  EnsAgentRole,
  { description: string; capabilities: readonly string[]; path: string }
> = {
  market: {
    description:
      'ShelfLife Market Agent: manages x402 fee bounds, shopper double-charge audits, and Hedera testnet treasury sweeps.',
    capabilities: [
      'x402-seller',
      'x402-auditor',
      'treasury-controller',
      'escrow-sponsor',
      'hcs-ledger-publisher',
    ],
    path: '/quote',
  },
  forecast: {
    description:
      'ShelfLife Forecast Agent: computes deterministic expiry markdown schedules, cold-chain policy verdicts, and demand forecasts (sold via market.shelflife-agents.eth).',
    capabilities: ['markdown-pricing', 'policy-evaluation', 'demand-forecast'],
    path: '/quote',
  },
};

function parseHederaEntityNum(hederaId: string): bigint {
  const match = /^0\.0\.(\d+)$/.exec(hederaId.trim());
  if (!match?.[1]) {
    throw new Error(`Invalid Hedera 0.0.<num> identifier: "${hederaId}"`);
  }
  const num = BigInt(match[1]);
  if (num < 0n || num > 0xffffffffffffffffn) {
    throw new Error(`Hedera entity number out of range: "${hederaId}"`);
  }
  return num;
}

/** Convert Hedera `0.0.<num>` ID into 20-byte EVM long-zero hex (matching ENSIP-9 coin 3030 & HTS ERC-20). */
export function hederaIdToLongZeroHex(hederaId: string): Hex {
  const num = parseHederaEntityNum(hederaId);
  return `0x${num.toString(16).padStart(40, '0')}`;
}

/** Decode a 20-byte Hedera long-zero EVM hex address back to `0.0.<num>`, or `null` if non-matching. */
export function hederaHexToAccountId(addressHex: string | null | undefined): string | null {
  if (!addressHex) return null;
  const clean = addressHex.trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(clean)) return null;
  if (!clean.startsWith(`0x${'0'.repeat(24)}`)) return null;
  const entityHex = clean.slice(26);
  const entityNum = BigInt(`0x${entityHex}`);
  if (entityNum === 0n) return '0.0.0';
  return `0.0.${entityNum.toString(10)}`;
}

function bigIntToMinimalBytes(value: bigint): Uint8Array {
  if (value <= 0n) return new Uint8Array(0);
  const hex = value.toString(16);
  const padded = hex.length % 2 === 1 ? `0${hex}` : hex;
  return hexToBytes(`0x${padded}`);
}

/** Encode one ERC-7930 v1 `eip155` Interoperable Address entry (`E_i`). */
export function encodeErc7930Eip155Entry(chainId: bigint, addressHex?: Hex): Uint8Array {
  const chainRef = bigIntToMinimalBytes(chainId);
  const addrBytes = addressHex ? hexToBytes(addressHex) : new Uint8Array(0);
  if (chainRef.length > 255 || addrBytes.length > 255) {
    throw new Error('ERC-7930 reference or address exceeds 255 bytes');
  }
  const out = new Uint8Array(6 + chainRef.length + addrBytes.length);
  out[0] = 0x00;
  out[1] = 0x01; // Version 1
  out[2] = 0x00;
  out[3] = 0x00; // ChainType eip155
  out[4] = chainRef.length;
  out.set(chainRef, 5);
  out[5 + chainRef.length] = addrBytes.length;
  out.set(addrBytes, 6 + chainRef.length);
  return out;
}

/**
 * Build ENSIP-31 `payment-preference` bytes for Hedera Testnet (`eip155:296`):
 * USDC (`0.0.429274` / configured `usdcTokenId`) preferred first, then native HBAR (`0x00` address length).
 */
export function encodeEnsip31HederaPaymentPreferences(usdcTokenId = '0.0.429274'): Hex {
  const usdcEntry = encodeErc7930Eip155Entry(
    HEDERA_TESTNET_EVM_CHAIN_ID,
    hederaIdToLongZeroHex(usdcTokenId),
  );
  const hbarNativeEntry = encodeErc7930Eip155Entry(HEDERA_TESTNET_EVM_CHAIN_ID);
  const merged = new Uint8Array(usdcEntry.length + hbarNativeEntry.length);
  merged.set(usdcEntry, 0);
  merged.set(hbarNativeEntry, usdcEntry.length);
  return bytesToHex(merged);
}

/** Parse concatenated ENSIP-31 / ERC-7930 v1 entries; returns `[]` if absent or malformed per ENSIP-31. */
export function decodeEnsip31Entries(rawHex: string | null | undefined): Erc7930Entry[] {
  if (!rawHex || rawHex === '0x') return [];
  let bytes: Uint8Array;
  try {
    bytes = hexToBytes(rawHex as Hex);
  } catch {
    return [];
  }
  const entries: Erc7930Entry[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 6 > bytes.length) return [];
    const version = ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
    if (version !== 1) return [];
    const chainTypeHex = bytesToHex(bytes.slice(offset + 2, offset + 4));
    const chainRefLen = bytes[offset + 4] ?? 0;
    const chainRefStart = offset + 5;
    const chainRefEnd = chainRefStart + chainRefLen;
    if (chainRefEnd + 1 > bytes.length) return [];
    const chainRefSlice = bytes.slice(chainRefStart, chainRefEnd);
    const chainReferenceHex = bytesToHex(chainRefSlice);
    const addrLen = bytes[chainRefEnd] ?? 0;
    const addrStart = chainRefEnd + 1;
    const addrEnd = addrStart + addrLen;
    if (addrEnd > bytes.length) return [];
    const addrSlice = bytes.slice(addrStart, addrEnd);
    const addressHex = addrLen > 0 ? bytesToHex(addrSlice) : null;
    const rawChainId =
      chainTypeHex === '0x0000' && chainRefSlice.length > 0 ? BigInt(chainReferenceHex) : null;
    const chainId =
      rawChainId !== null && rawChainId <= BigInt(Number.MAX_SAFE_INTEGER)
        ? Number(rawChainId)
        : null;
    entries.push({
      version,
      chainTypeHex,
      chainReferenceHex,
      chainId,
      addressHex,
      hederaId: addressHex
        ? hederaHexToAccountId(addressHex)
        : rawChainId === 296n
          ? '0.0.0'
          : null,
    });
    offset = addrEnd;
  }
  return entries;
}

/** Verify no PII field names, email/VPA strings, or phone numbers appear anywhere in ENS text records. */
export function assertSafeEnsTextRecords(texts: readonly EnsTextRecordEntry[]): void {
  const checkedItems = texts.map(({ key, value }) => {
    let parsedJson: unknown = undefined;
    if (value.startsWith('{') || value.startsWith('[')) {
      try {
        parsedJson = JSON.parse(value);
      } catch {
        parsedJson = undefined;
      }
    }
    return { recordKey: key, recordValue: value, parsedJson };
  });
  assertNoPiiPayload({ ensRecords: checkedItems });
}

/** Build static ENSIP-26 / ENSIP-31 / HCS topic / coin-3030 records for `market` or `forecast` agent. */
export function buildAgentStaticSpec(role: EnsAgentRole, config: EnsConfig): EnsAgentStaticSpec {
  if (!config.parentName) {
    throw new Error('ENS_PARENT_NAME must be configured');
  }
  const hederaAccountId = role === 'market' ? config.marketAccountId : config.forecastAccountId;
  if (!hederaAccountId) {
    throw new Error(
      `${role === 'market' ? 'MARKET_AGENT_ACCOUNT_ID' : 'FORECAST_AGENT_ACCOUNT_ID'} must be configured`,
    );
  }
  // Validate format early.
  hederaIdToLongZeroHex(hederaAccountId);

  const label = role;
  const ensName = `${label}.${config.parentName}`;
  const marketEnsName = `market.${config.parentName}`;
  const meta = ROLE_METADATA[role];
  const endpointUrl = `${config.publicBaseUrl}${meta.path}`;
  const hcsTopics = {
    fees: config.topics.fees ?? null,
    costs: config.topics.costs ?? null,
    forecastCalls: config.topics.forecastCalls ?? null,
    agentDecisions: config.topics.agentDecisions ?? null,
  };

  const agentContext = JSON.stringify(
    role === 'market'
      ? {
          v: 1,
          agentRole: role,
          ensLabel: ensName,
          network: 'hedera:testnet',
          evmChainId: Number(HEDERA_TESTNET_EVM_CHAIN_ID),
          hederaAccountId,
          capabilities: meta.capabilities,
          x402Endpoint: endpointUrl,
          acceptedAssets: [
            { symbol: 'USDC', tokenId: config.usdcTokenId, network: 'hedera:testnet' },
            { symbol: 'HBAR', tokenId: '0.0.0', network: 'hedera:testnet' },
          ],
          ensip31Key: ENSIP31_DATA_KEY,
          hcsTopics,
        }
      : {
          v: 1,
          agentRole: role,
          ensLabel: ensName,
          network: 'hedera:testnet',
          evmChainId: Number(HEDERA_TESTNET_EVM_CHAIN_ID),
          hederaAccountId,
          capabilities: meta.capabilities,
          forecastsSoldThrough: marketEnsName,
          note: `Forecasts are priced and sold through ${marketEnsName}; this agent has no direct x402 payment endpoint.`,
          hcsTopics,
        },
  );

  const texts: EnsTextRecordEntry[] = [
    { key: 'description', value: meta.description },
    { key: 'agent-context', value: agentContext },
    { key: 'agent-endpoint[x402]', value: role === 'market' ? endpointUrl : '' },
    { key: 'agent-capabilities', value: meta.capabilities.join(',') },
    ...(role === 'forecast' ? [{ key: 'shelflife.sold-by', value: marketEnsName }] : []),
    ...(config.topics.fees ? [{ key: 'hcs.topic.fees', value: config.topics.fees }] : []),
    ...(config.topics.costs ? [{ key: 'hcs.topic.costs', value: config.topics.costs }] : []),
    ...(config.topics.forecastCalls
      ? [{ key: 'hcs.topic.forecast-calls', value: config.topics.forecastCalls }]
      : []),
    ...(config.topics.agentDecisions
      ? [{ key: 'hcs.topic.agent-decisions', value: config.topics.agentDecisions }]
      : []),
  ];

  assertSafeEnsTextRecords(texts);

  return {
    role,
    label,
    ensName,
    hederaAccountId,
    texts,
    paymentPreferenceData:
      role === 'market' ? encodeEnsip31HederaPaymentPreferences(config.usdcTokenId) : '0x',
  };
}

function formatHashscanTxRef(txId: string | undefined): string | null {
  if (!txId) return null;
  const trimmed = txId.trim();
  if (!trimmed) return null;
  const match = /^([^@]+)@(\d+)\.(\d+)$/.exec(trimmed);
  if (match?.[1] && match[2] && match[3]) {
    return `${match[1]}-${match[2]}-${match[3]}`;
  }
  return trimmed.replaceAll('@', '-');
}

function pickLatestDecisionSummary(ledger: PublicLedgerSnapshotInput): string {
  const decisions = ledger.recentEntries.filter(
    (e) =>
      e.topic === 'agent-decisions' ||
      e.type === 'agent_decision' ||
      e.record?.['type'] === 'agent_decision',
  );
  const latest = decisions[0];
  if (!latest) return 'none';

  const rec = latest.record ?? latest;
  const rawTx =
    (typeof rec['txId'] === 'string' ? rec['txId'] : undefined) ??
    (typeof rec['auditTxId'] === 'string' ? rec['auditTxId'] : undefined) ??
    latest.txId;
  const summary: Record<string, unknown> = {
    topicId: latest.topicId ?? null,
    sequenceNumber: latest.sequenceNumber ?? null,
    consensusTimestamp: latest.consensusTimestamp ?? null,
    outcome: typeof rec['outcome'] === 'string' ? rec['outcome'] : null,
    action: typeof rec['action'] === 'string' ? rec['action'] : null,
    ts: (typeof rec['ts'] === 'string' ? rec['ts'] : undefined) ?? latest.ts ?? null,
    txRef: formatHashscanTxRef(rawTx),
    hashscanTxUrl: latest.hashscanTxUrl ?? null,
  };
  return JSON.stringify(summary);
}

/**
 * Compute dynamic market-agent ENS text record updates from `/agent/ledger` data.
 * Returns `[]` (skipping `shelflife.last-updated` too) when core values did not change.
 */
export function buildMarketLedgerTextDiff(
  ledger: PublicLedgerSnapshotInput,
  existingTexts: Record<string, string | null | undefined>,
  nowIso: string = new Date().toISOString(),
): EnsTextRecordEntry[] {
  const desiredCore: EnsTextRecordEntry[] = [
    { key: 'shelflife.revenue.hbar-tinybars', value: ledger.totals.revenueByAsset['HBAR'] ?? '0' },
    { key: 'shelflife.revenue.usdc-units', value: ledger.totals.revenueByAsset['USDC'] ?? '0' },
    { key: 'shelflife.cost.hbar-tinybars', value: ledger.totals.costsByAsset['HBAR'] ?? '0' },
    { key: 'shelflife.latest-decision', value: pickLatestDecisionSummary(ledger) },
  ];

  const changedCore = desiredCore.filter(
    ({ key, value }) => (existingTexts[key] ?? null) !== value,
  );
  if (changedCore.length === 0) {
    return [];
  }

  const updates = [...changedCore, { key: 'shelflife.last-updated', value: nowIso }];
  assertSafeEnsTextRecords(updates);
  return updates;
}
