import { addEnsContracts } from '@ensdomains/ensjs';
import { getExpiry, getNameRegistries, getOwner } from '@ensdomains/ensjs/public/v2';
import {
  createSubname,
  deploySubregistry,
  setRecords,
  setResolver,
  setSubregistry,
} from '@ensdomains/ensjs/wallet/v2';
import {
  createPublicClient,
  createWalletClient,
  http,
  parseEventLogs,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { packetToBytes } from 'viem/ens';
import { canWriteEns, getAgentEnsNames, type EnsAgentRole, type EnsConfig } from './config.js';
import { resolveSingleEnsAgent, type EnsReadClient, type ResolvedEnsAgent } from './read.js';
import {
  ENSIP31_DATA_KEY,
  HEDERA_COIN_TYPE,
  buildAgentStaticSpec,
  buildMarketLedgerTextDiff,
  type EnsTextRecordEntry,
  type PublicLedgerSnapshotInput,
} from './records.js';

const DEFAULT_ROLE_BITMAP = BigInt(
  '0x1111111111111111111111111111111111111111111111111111111111111111',
);

const PROXY_DEPLOYED_ABI = [
  {
    type: 'event',
    name: 'ProxyDeployed',
    anonymous: false,
    inputs: [
      { indexed: true, name: 'sender', type: 'address' },
      { indexed: true, name: 'proxyAddress', type: 'address' },
      { indexed: false, name: 'salt', type: 'uint256' },
      { indexed: false, name: 'implementation', type: 'address' },
    ],
  },
] as const;

const SET_DATA_ABI = [
  {
    type: 'function',
    name: 'setData',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'name', type: 'bytes' },
      { name: 'key', type: 'string' },
      { name: 'value', type: 'bytes' },
    ],
    outputs: [],
  },
] as const;

export interface EnsTxRecord {
  step: string;
  target: string;
  txHash: Hex;
  etherscanUrl: string;
}

export interface EnsAgentSetupSummary {
  role: EnsAgentRole;
  ensName: string;
  ensAppUrl: string;
  hederaAccountId: string;
  resolverAddress: Address;
  createdSubname: boolean;
  updatedRecords: boolean;
  updatedPaymentPreference: boolean;
  txs: EnsTxRecord[];
}

export interface EnsSetupSummary {
  parentName: string;
  ownerAddress: Address;
  subregistryAddress: Address;
  deployedSubregistry: boolean;
  txs: EnsTxRecord[];
  agents: EnsAgentSetupSummary[];
}

export interface EnsLedgerUpdateResult {
  updated: boolean;
  reason: 'unchanged' | 'updated' | 'ens_not_configured';
  ensName?: string | undefined;
  txHash?: Hex | undefined;
  etherscanUrl?: string | undefined;
  changedKeys: string[];
}

export interface EnsUpdaterLoopHandle {
  runOnce: () => Promise<EnsLedgerUpdateResult>;
  start: () => void;
  stop: () => void;
}

function txRecord(step: string, target: string, txHash: Hex): EnsTxRecord {
  return {
    step,
    target,
    txHash,
    etherscanUrl: `https://sepolia.etherscan.io/tx/${txHash}`,
  };
}

function requireWriteClients(config: EnsConfig) {
  if (!config.ownerPrivateKey || !config.parentName || !config.rpcUrl) {
    throw new Error('ENS_PARENT_NAME, SEPOLIA_RPC_URL, and ENS_OWNER_PRIVATE_KEY are required');
  }
  const chain = addEnsContracts(sepolia);
  const account = privateKeyToAccount(config.ownerPrivateKey);
  const transport = http(config.rpcUrl);
  const publicClient = createPublicClient({ chain, transport });
  const walletClient = createWalletClient({ account, chain, transport });
  return { chain, account, publicClient, walletClient };
}

/**
 * Idempotently ensure the parent ENSv2 subregistry, `market.<parent>`, `forecast.<parent>`,
 * Hedera coin 3030 address records, ENSIP-26 text records, ENSIP-31 `payment-preference` bytes,
 * and HCS topic text records all exist and match `config` on Sepolia.
 */
export async function setupEnsAgents(config: EnsConfig): Promise<EnsSetupSummary> {
  const { chain, account, publicClient, walletClient } = requireWriteClients(config);
  const txs: EnsTxRecord[] = [];

  const parentOwner = await getOwner(publicClient, { name: config.parentName });
  if (parentOwner.toLowerCase() !== account.address.toLowerCase()) {
    throw new Error(
      `Parent "${config.parentName}" owner on Sepolia is ${parentOwner}, expected ${account.address}`,
    );
  }

  const parentLabel = config.parentName.replace(/\.eth$/i, '');
  if (!parentLabel || parentLabel.includes('.')) {
    throw new Error(`ENS_PARENT_NAME must be a second-level .eth name, got "${config.parentName}"`);
  }

  const registries = await getNameRegistries(publicClient, { name: config.parentName });
  let subregistryAddress = registries[0] ?? zeroAddress;
  let deployedSubregistry = false;

  if (subregistryAddress === zeroAddress) {
    const deployHash = await deploySubregistry(walletClient, {
      factoryAddress: chain.contracts.ensUserRegistryFactory.address,
      implAddress: chain.contracts.ensUserRegistryImpl.address,
      adminAddress: account.address,
    });
    const deployReceipt = await publicClient.waitForTransactionReceipt({ hash: deployHash });
    txs.push(txRecord('deploy_subregistry', config.parentName, deployHash));

    const events = parseEventLogs({
      abi: PROXY_DEPLOYED_ABI,
      logs: deployReceipt.logs,
      eventName: 'ProxyDeployed',
    });
    const deployedProxy = events[0]?.args.proxyAddress;
    if (!deployedProxy) {
      throw new Error(`ProxyDeployed event missing in receipt ${deployHash}`);
    }
    subregistryAddress = deployedProxy;
    deployedSubregistry = true;

    const attachHash = await setSubregistry(walletClient, {
      registryAddress: chain.contracts.ensRegistry.address,
      label: parentLabel,
      subregistryAddress,
    });
    await publicClient.waitForTransactionReceipt({ hash: attachHash });
    txs.push(txRecord('attach_subregistry', config.parentName, attachHash));
  }

  const parentResolver = await publicClient.getEnsResolver({ name: config.parentName });
  if (parentResolver === zeroAddress) {
    throw new Error(`Parent "${config.parentName}" has no resolver set on Sepolia`);
  }

  const parentExpiry = await getExpiry(publicClient, {
    name: config.parentName,
    registryAddress: chain.contracts.ensRegistry.address,
  });
  const fallbackExpiry = BigInt(Math.floor(Date.now() / 1000)) + 31_536_000n;
  const subnameExpires = parentExpiry > 0n ? parentExpiry : fallbackExpiry;

  const agents: EnsAgentSetupSummary[] = [];

  for (const role of ['market', 'forecast'] as const) {
    const spec = buildAgentStaticSpec(role, config);
    const agentTxs: EnsTxRecord[] = [];
    let createdSubname = false;
    let updatedRecords = false;
    let updatedPaymentPreference = false;

    const currentOwner = await getOwner(publicClient, { name: spec.ensName });
    if (currentOwner === zeroAddress) {
      const createHash = await createSubname(walletClient, {
        registryAddress: subregistryAddress,
        label: spec.label,
        owner: account.address,
        subregistryAddress: zeroAddress,
        resolverAddress: parentResolver,
        roleBitmap: DEFAULT_ROLE_BITMAP,
        expires: subnameExpires,
      });
      await publicClient.waitForTransactionReceipt({ hash: createHash });
      const rec = txRecord('create_subname', spec.ensName, createHash);
      txs.push(rec);
      agentTxs.push(rec);
      createdSubname = true;
    } else if (currentOwner.toLowerCase() !== account.address.toLowerCase()) {
      throw new Error(
        `Subname "${spec.ensName}" owner is ${currentOwner}, expected ${account.address}`,
      );
    }

    const currentSubResolver = await publicClient
      .getEnsResolver({ name: spec.ensName })
      .catch(() => null);
    if (!currentSubResolver || currentSubResolver.toLowerCase() !== parentResolver.toLowerCase()) {
      const setResolverHash = await setResolver(walletClient, {
        registryAddress: subregistryAddress,
        label: spec.label,
        resolverAddress: parentResolver,
      });
      await publicClient.waitForTransactionReceipt({ hash: setResolverHash });
      const rec = txRecord('set_resolver', spec.ensName, setResolverHash);
      txs.push(rec);
      agentTxs.push(rec);
    }

    const resolved = await resolveSingleEnsAgent(
      publicClient as unknown as EnsReadClient,
      spec.ensName,
      role,
    );
    const changedTexts = spec.texts.filter(
      ({ key, value }) => (resolved.texts[key] ?? '') !== value,
    );
    const needsCoinUpdate = resolved.hederaAccountId !== spec.hederaAccountId;

    if (needsCoinUpdate || changedTexts.length > 0) {
      const recordsHash = await setRecords(walletClient, {
        name: spec.ensName,
        resolverAddress: parentResolver,
        ...(needsCoinUpdate
          ? { coins: [{ coin: HEDERA_COIN_TYPE, value: spec.hederaAccountId }] }
          : {}),
        ...(changedTexts.length > 0 ? { texts: changedTexts } : {}),
      });
      await publicClient.waitForTransactionReceipt({ hash: recordsHash });
      const rec = txRecord('set_records', spec.ensName, recordsHash);
      txs.push(rec);
      agentTxs.push(rec);
      updatedRecords = true;
    }

    const currentPayPref = (resolved.paymentPreferencesHex ?? '0x').toLowerCase();
    if (currentPayPref !== spec.paymentPreferenceData.toLowerCase()) {
      const setDataHash = await walletClient.writeContract({
        address: parentResolver,
        abi: SET_DATA_ABI,
        functionName: 'setData',
        args: [toHex(packetToBytes(spec.ensName)), ENSIP31_DATA_KEY, spec.paymentPreferenceData],
      });
      await publicClient.waitForTransactionReceipt({ hash: setDataHash });
      const rec = txRecord('set_ensip31_payment_preference', spec.ensName, setDataHash);
      txs.push(rec);
      agentTxs.push(rec);
      updatedPaymentPreference = true;
    }

    agents.push({
      role,
      ensName: spec.ensName,
      ensAppUrl: `https://sepolia.app.ens.domains/${spec.ensName}`,
      hederaAccountId: spec.hederaAccountId,
      resolverAddress: parentResolver,
      createdSubname,
      updatedRecords,
      updatedPaymentPreference,
      txs: agentTxs,
    });
  }

  return {
    parentName: config.parentName,
    ownerAddress: account.address,
    subregistryAddress,
    deployedSubregistry,
    txs,
    agents,
  };
}

export interface UpdateMarketEnsDependencies {
  resolveAgent?: ((ensName: string) => Promise<ResolvedEnsAgent>) | undefined;
  writeTexts?: ((ensName: string, texts: EnsTextRecordEntry[]) => Promise<Hex>) | undefined;
}

/**
 * Refresh `market.<parent>` revenue, cost, and latest-decision ENS text records from live ledger data.
 * Skips any Sepolia write when the core values have not changed since the last on-chain update.
 */
export async function updateMarketAgentEnsFromLedger(params: {
  config: EnsConfig;
  ledger: PublicLedgerSnapshotInput;
  nowIso?: string | undefined;
  deps?: UpdateMarketEnsDependencies | undefined;
}): Promise<EnsLedgerUpdateResult> {
  if (!canWriteEns(params.config) && !params.deps?.writeTexts) {
    return { updated: false, reason: 'ens_not_configured', changedKeys: [] };
  }
  const marketEnsName = getAgentEnsNames(params.config.parentName).market;

  let resolveAgent = params.deps?.resolveAgent;
  let writeTexts = params.deps?.writeTexts;

  if (!resolveAgent || !writeTexts) {
    const { publicClient, walletClient } = requireWriteClients(params.config);
    const resolverAddress = await publicClient.getEnsResolver({ name: marketEnsName });
    if (resolverAddress === zeroAddress) {
      throw new Error(`No resolver configured for ${marketEnsName}`);
    }
    resolveAgent ??= (name) =>
      resolveSingleEnsAgent(publicClient as unknown as EnsReadClient, name, 'market');
    writeTexts ??= async (name, texts) => {
      const hash = await setRecords(walletClient, { name, resolverAddress, texts });
      await publicClient.waitForTransactionReceipt({ hash });
      return hash;
    };
  }

  const current = await resolveAgent(marketEnsName);
  const diff = buildMarketLedgerTextDiff(params.ledger, current.texts, params.nowIso);
  if (diff.length === 0) {
    return {
      updated: false,
      reason: 'unchanged',
      ensName: marketEnsName,
      changedKeys: [],
    };
  }

  const txHash = await writeTexts(marketEnsName, diff);
  return {
    updated: true,
    reason: 'updated',
    ensName: marketEnsName,
    txHash,
    etherscanUrl: `https://sepolia.etherscan.io/tx/${txHash}`,
    changedKeys: diff.map((entry) => entry.key),
  };
}

/**
 * Create the periodic ENSv2 updater loop (`§4.9`), cleanly disabled if `ENS_*` write vars are unset.
 */
export function createEnsUpdaterLoop(params: {
  config: EnsConfig;
  readLedger: () => Promise<PublicLedgerSnapshotInput>;
  onError?: ((err: unknown) => void) | undefined;
}): EnsUpdaterLoopHandle | null {
  if (!canWriteEns(params.config)) {
    return null;
  }

  const intervalMs = Math.max(60_000, params.config.updateIntervalMinutes * 60_000);
  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;

  const runOnce = async (): Promise<EnsLedgerUpdateResult> => {
    if (running) {
      return { updated: false, reason: 'unchanged', changedKeys: [] };
    }
    running = true;
    try {
      const ledger = await params.readLedger();
      return await updateMarketAgentEnsFromLedger({ config: params.config, ledger });
    } catch (err: unknown) {
      params.onError?.(err);
      throw err;
    } finally {
      running = false;
    }
  };

  return {
    runOnce,
    start: () => {
      if (timer !== null) return;
      void runOnce().catch(() => undefined);
      timer = setInterval(() => {
        void runOnce().catch(() => undefined);
      }, intervalMs);
      timer.unref();
    },
    stop: () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    },
  };
}
