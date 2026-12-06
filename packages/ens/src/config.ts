import type { Hex } from 'viem';

export const DEFAULT_ENS_UPDATE_INTERVAL_MINUTES = 60;
export const DEFAULT_ENS_UPDATE_EVERY_N_SALES = 5;
export const DEFAULT_PUBLIC_BASE_URL = 'https://shelflife-w5uc.onrender.com';
export const DEFAULT_USDC_TOKEN_ID = '0.0.429274';

export type EnsAgentRole = 'market' | 'forecast';

export interface EnsHcsTopics {
  fees?: string | undefined;
  costs?: string | undefined;
  forecastCalls?: string | undefined;
  agentDecisions?: string | undefined;
}

export interface EnsConfig {
  parentName: string;
  rpcUrl: string;
  ownerPrivateKey: Hex | null;
  updateIntervalMinutes: number;
  updateEveryNSales: number;
  publicBaseUrl: string;
  marketAccountId: string;
  forecastAccountId: string;
  usdcTokenId: string;
  topics: EnsHcsTopics;
}

/**
 * Normalize an Ethereum private key to `0x`-prefixed 32-byte hex.
 * Accepts both bare 64-hex strings and `0x`-prefixed strings from env vars.
 */
export function normalizePrivateKey(raw: string | undefined): Hex | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const normalized = trimmed.startsWith('0x') ? trimmed : `0x${trimmed}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(normalized)) {
    throw new Error('ENS_OWNER_PRIVATE_KEY must be a 32-byte hex string');
  }
  return normalized as Hex;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** Read ENSv2 configuration from environment variables without mutating or logging secrets. */
export function parseEnsConfig(env: Record<string, string | undefined> = process.env): EnsConfig {
  const baseRaw = env['PUBLIC_BASE_URL']?.trim() || DEFAULT_PUBLIC_BASE_URL;
  return {
    parentName: (env['ENS_PARENT_NAME']?.trim() ?? '').toLowerCase(),
    rpcUrl: env['SEPOLIA_RPC_URL']?.trim() ?? '',
    ownerPrivateKey: normalizePrivateKey(env['ENS_OWNER_PRIVATE_KEY']),
    updateIntervalMinutes: parsePositiveInt(
      env['ENS_UPDATE_INTERVAL_MINUTES'],
      DEFAULT_ENS_UPDATE_INTERVAL_MINUTES,
    ),
    updateEveryNSales: parsePositiveInt(
      env['ENS_UPDATE_EVERY_N_SALES'],
      DEFAULT_ENS_UPDATE_EVERY_N_SALES,
    ),
    publicBaseUrl: baseRaw.replace(/\/+$/, ''),
    marketAccountId: env['MARKET_AGENT_ACCOUNT_ID']?.trim() ?? '',
    forecastAccountId: env['FORECAST_AGENT_ACCOUNT_ID']?.trim() ?? '',
    usdcTokenId: env['USDC_TOKEN_ID']?.trim() || DEFAULT_USDC_TOKEN_ID,
    topics: {
      fees: env['HCS_TOPIC_FEES']?.trim() || undefined,
      costs: env['HCS_TOPIC_COSTS']?.trim() || undefined,
      forecastCalls: env['HCS_TOPIC_FORECAST_CALLS']?.trim() || undefined,
      agentDecisions: env['HCS_TOPIC_AGENT_DECISIONS']?.trim() || undefined,
    },
  };
}

/** True when public read-only ENS resolution (`GET /agents`) has parent name + Sepolia RPC. */
export function canReadEns(config: EnsConfig): boolean {
  return Boolean(config.parentName && config.rpcUrl);
}

/** True when ENS writes (setup or periodic updater) are configured with an owner key. */
export function canWriteEns(config: EnsConfig): boolean {
  return Boolean(canReadEns(config) && config.ownerPrivateKey);
}

/** Derive subnames for ShelfLife market and forecast agents under the parent ENS name. */
export function getAgentEnsNames(parentName: string): Record<EnsAgentRole, string> {
  const clean = parentName.trim().toLowerCase();
  return {
    market: `market.${clean}`,
    forecast: `forecast.${clean}`,
  };
}
