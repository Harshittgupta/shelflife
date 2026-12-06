import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@hiero-ledger/sdk';
import {
  createSepoliaEnsPublicClient,
  discoverAndVerifyAgentByEns,
  type EnsReadClient,
  type EnsX402AcceptVerification,
  type EnsX402DiscoveryResult,
} from '@shelflife/ens';
import {
  createHederaSignerFromEnv,
  createStandardHederaX402Fetch,
  MirrorNodeClient,
  type HederaSigner,
  type MirrorAccountBalance,
} from '@shelflife/hedera';
import { decodePaymentResponseHeader } from '@x402/core/http';
import { HBAR_ASSET_ID, HEDERA_TESTNET_CAIP2 } from '@x402/hedera';
import { buildHashScanTxUrl } from './self-test.js';
import { parseOurAccountsSet } from './service.js';

export interface PayByEnsResult {
  ensName: string;
  discovery: EnsX402DiscoveryResult;
  selectedAccept: EnsX402AcceptVerification;
  payerAccountId: string;
  isInternalAccount: boolean;
  statusCode: number;
  transactionId: string | null;
  hashScanUrl: string | null;
  responseBody: unknown;
}

async function selectVerifiedPaymentOption(params: {
  discovery: EnsX402DiscoveryResult;
  preferredAsset?: 'HBAR' | 'USDC' | undefined;
  payerAccountId: string;
  mirrorNode?: MirrorNodeClient | undefined;
}): Promise<EnsX402AcceptVerification> {
  const verifiedChecks = params.discovery.verification.checks.filter((c) => c.verified);
  if (verifiedChecks.length === 0) {
    throw new Error('No verified 402 payment accept matched ENS coin-3030 and ENSIP-31 records');
  }

  if (params.preferredAsset === 'HBAR') {
    const match = verifiedChecks.find((c) => c.normalizedHederaAsset === HBAR_ASSET_ID);
    if (!match) {
      throw new Error('Requested asset HBAR is not available in verified ENS/402 options');
    }
    return match;
  }

  if (params.preferredAsset === 'USDC') {
    const match = verifiedChecks.find((c) => c.normalizedHederaAsset !== HBAR_ASSET_ID);
    if (!match) {
      throw new Error('Requested asset USDC is not available in verified ENS/402 options');
    }
    return match;
  }

  let balanceSnapshot: MirrorAccountBalance | null = null;
  if (params.mirrorNode) {
    try {
      balanceSnapshot = await params.mirrorNode.fetchAccountBalance(params.payerAccountId);
    } catch {
      balanceSnapshot = null;
    }
  }

  // Order verified options according to ENSIP-31 payment-preference order.
  const ordered = [...verifiedChecks].sort((a, b) => {
    const idxA = params.discovery.paymentPreferences.findIndex(
      (p) => p.hederaId === a.normalizedHederaAsset,
    );
    const idxB = params.discovery.paymentPreferences.findIndex(
      (p) => p.hederaId === b.normalizedHederaAsset,
    );
    return (idxA === -1 ? 999 : idxA) - (idxB === -1 ? 999 : idxB);
  });

  if (balanceSnapshot) {
    for (const option of ordered) {
      const needed = BigInt(option.amount);
      if (option.normalizedHederaAsset === HBAR_ASSET_ID) {
        if (BigInt(balanceSnapshot.balance) >= needed) {
          return option;
        }
      } else {
        const tokenBal =
          balanceSnapshot.tokens.find((t) => t.token_id === option.normalizedHederaAsset)
            ?.balance ?? 0;
        if (BigInt(tokenBal) >= needed) {
          return option;
        }
      }
    }
  }

  const fallback = ordered.find((c) => c.normalizedHederaAsset === HBAR_ASSET_ID) ?? ordered[0];
  if (!fallback) {
    throw new Error('No verified 402 payment accept matched ENS coin-3030 and ENSIP-31 records');
  }
  return fallback;
}

/**
 * Discover an AI agent purely from its ENS name on Sepolia, probe its ENSIP-26 endpoint,
 * verify the 402 pay-to equals coin-3030 Hedera address and the asset appears in ENSIP-31
 * preferences (refusing before signing on mismatch), then pay with `@x402/fetch`.
 */
export async function payByEns(params: {
  ensName: string;
  ensClient: EnsReadClient;
  signer: HederaSigner;
  hederaClient: Client;
  mirrorNode?: MirrorNodeClient | undefined;
  ourAccounts?: ReadonlySet<string> | undefined;
  preferredAsset?: 'HBAR' | 'USDC' | undefined;
  maxTinybars?: bigint | undefined;
  maxUsdcUnits?: bigint | undefined;
  fetchImpl?: typeof fetch | undefined;
  expiryDateYmd?: string | undefined;
  network?: string | undefined;
}): Promise<PayByEnsResult> {
  const cleanEns = params.ensName.trim().toLowerCase();
  if (!cleanEns || !cleanEns.includes('.')) {
    throw new Error(`Invalid ENS name "${params.ensName}"`);
  }

  const buyerAccountId = params.signer.getAccountId('buyer');
  if (!buyerAccountId) {
    throw new Error('BUYER_AGENT_ACCOUNT_ID and BUYER_AGENT_PRIVATE_KEY are required');
  }

  const discovery = await discoverAndVerifyAgentByEns({
    client: params.ensClient,
    ensName: cleanEns,
    fetchImpl: params.fetchImpl,
    expiryDateYmd: params.expiryDateYmd,
  });

  if (!discovery.verification.verified || !discovery.probeUrl) {
    const reasons = discovery.verification.reasons.join('; ') || 'ENS/402 verification failed';
    throw new Error(`Refusing to pay "${cleanEns}": ${reasons}`);
  }

  const selected = await selectVerifiedPaymentOption({
    discovery,
    preferredAsset: params.preferredAsset,
    payerAccountId: buyerAccountId,
    mirrorNode: params.mirrorNode,
  });

  const maxTinybars = params.maxTinybars ?? 1_000_000_000n;
  const maxUsdcUnits = params.maxUsdcUnits ?? 50_000_000n;
  const verifiedPayTo = selected.payTo.trim();

  // Only allow-list a newly discovered external ENS destination when payment uses HBAR inside cap.
  if (!params.signer.allowsDestination(verifiedPayTo)) {
    if (selected.normalizedHederaAsset === HBAR_ASSET_ID) {
      params.signer.allowDestinationWithHbarCap(verifiedPayTo, maxTinybars);
    }
  }

  const isHbar = selected.normalizedHederaAsset === HBAR_ASSET_ID;
  const caipNetwork: `${string}:${string}` = /^[^:]+:[^:]+$/.test(selected.network)
    ? (selected.network as `${string}:${string}`)
    : HEDERA_TESTNET_CAIP2;
  const x402Fetch = createStandardHederaX402Fetch({
    signer: params.signer,
    role: 'buyer',
    client: params.hederaClient,
    fetchImpl: params.fetchImpl,
    requireAsset: selected.asset,
    spendControls: {
      allowedAssets: [
        {
          network: caipNetwork,
          asset: selected.asset,
          maxAmountPerPayment: (isHbar ? maxTinybars : maxUsdcUnits).toString(),
        },
      ],
    },
  });

  const response = await x402Fetch(discovery.probeUrl);
  const text = await response.text();
  let parsedBody: unknown = text;
  try {
    parsedBody = JSON.parse(text);
  } catch {
    // preserve raw text
  }

  if (!response.ok) {
    throw new Error(
      `ENS-verified x402 request failed with HTTP ${String(response.status)}: ${typeof parsedBody === 'string' ? parsedBody : JSON.stringify(parsedBody)}`,
    );
  }

  const paymentResponseHdr =
    response.headers.get('PAYMENT-RESPONSE') ?? response.headers.get('X-PAYMENT-RESPONSE');
  let txId: string | null = null;
  if (paymentResponseHdr) {
    try {
      const settled = decodePaymentResponseHeader(paymentResponseHdr);
      txId = settled.transaction || null;
    } catch {
      txId = null;
    }
  }

  const ourAccounts = params.ourAccounts ?? new Set<string>();
  const isInternalAccount = ourAccounts.has(buyerAccountId);

  return {
    ensName: cleanEns,
    discovery,
    selectedAccept: selected,
    payerAccountId: buyerAccountId,
    isInternalAccount,
    statusCode: response.status,
    transactionId: txId,
    hashScanUrl: txId ? buildHashScanTxUrl(txId, params.network ?? 'testnet') : null,
    responseBody: parsedBody,
  };
}

async function cliMain(): Promise<void> {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
  const envPath = resolve(rootDir, '.env');
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }

  const args = process.argv.slice(2).filter((a) => a !== '--');
  const assetFlag = args
    .find((a) => a.startsWith('--asset='))
    ?.split('=')[1]
    ?.trim()
    .toUpperCase();
  const preferredAsset = assetFlag === 'HBAR' || assetFlag === 'USDC' ? assetFlag : undefined;
  const ensName = args.find((a) => !a.startsWith('--'))?.trim();
  if (!ensName) {
    throw new Error('Usage: pnpm x402:pay-by-ens <ens-name> [--asset=HBAR|USDC]');
  }

  const rpcUrl = process.env['SEPOLIA_RPC_URL']?.trim();
  if (!rpcUrl) {
    throw new Error('SEPOLIA_RPC_URL must be configured to resolve ENS records on Sepolia');
  }

  const ensClient = createSepoliaEnsPublicClient(rpcUrl);
  const signer = createHederaSignerFromEnv(process.env);
  const mirrorNode = new MirrorNodeClient(process.env['MIRROR_NODE_URL']);
  const hederaClient =
    process.env['HEDERA_NETWORK']?.trim() === 'mainnet' ? Client.forMainnet() : Client.forTestnet();

  try {
    const result = await payByEns({
      ensName,
      ensClient,
      signer,
      hederaClient,
      mirrorNode,
      ourAccounts: parseOurAccountsSet(process.env),
      preferredAsset,
      maxTinybars: BigInt(process.env['PER_TX_MAX_TINYBARS']?.trim() || '1000000000'),
      maxUsdcUnits: BigInt(process.env['PER_TX_MAX_USDC_UNITS']?.trim() || '50000000'),
      network: process.env['HEDERA_NETWORK']?.trim() || 'testnet',
    });

    process.stdout.write(`ENS Name: ${result.ensName} (Sepolia)\n`);
    process.stdout.write(
      `ENS Coin-3030 Hedera ID: ${result.discovery.hederaAccountId ?? 'none'}\n`,
    );
    process.stdout.write(`ENS ENSIP-26 Endpoint: ${result.discovery.endpoint ?? 'none'}\n`);
    process.stdout.write(
      `ENS ENSIP-31 Preferences: ${result.discovery.paymentPreferences
        .map(
          (p) => `${p.hederaId ?? p.addressHex ?? 'unknown'} (chain ${String(p.chainId ?? '?')})`,
        )
        .join(', ')}\n`,
    );
    process.stdout.write(`Verification: ${result.discovery.verification.badgeText}\n`);
    process.stdout.write(
      `Selected 402 Option: ${result.selectedAccept.asset} amount=${result.selectedAccept.amount} payTo=${result.selectedAccept.payTo}\n`,
    );
    process.stdout.write(
      `GET ${result.discovery.probeUrl ?? ''} -> HTTP ${String(result.statusCode)}\n`,
    );
    process.stdout.write(
      `Payer: ${result.payerAccountId} (internal OUR_ACCOUNTS: ${String(result.isInternalAccount)}, excluded from revenue: ${String(result.isInternalAccount)})\n`,
    );
    if (result.transactionId) {
      process.stdout.write(`Transaction: ${result.transactionId}\n`);
    }
    if (result.hashScanUrl) {
      process.stdout.write(`HashScan: ${result.hashScanUrl}\n`);
    }
    process.stdout.write(`Response:\n${JSON.stringify(result.responseBody, null, 2)}\n`);
  } finally {
    hederaClient.close();
  }
}

const isDirectEntry =
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  cliMain().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : 'x402 pay-by-ens failed';
    process.stderr.write(`Error: ${msg}\n`);
    process.exitCode = 1;
  });
}
