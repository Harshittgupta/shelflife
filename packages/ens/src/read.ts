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
  role: EnsAgentRole;
  ensName: string;
  ensAppUrl: string;
  resolverAddress: string | null;
  hederaAddressHex: string | null;
  hederaAccountId: string | null;
  texts: Record<string, string | null>;
  paymentPreferencesHex: Hex | null;
  paymentPreferences: Erc7930Entry[];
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

/** Resolve one ShelfLife agent ENS subname live on Sepolia using `viem`. */
export async function resolveSingleEnsAgent(
  client: EnsReadClient,
  ensName: string,
  role: EnsAgentRole,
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
