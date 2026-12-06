import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@hiero-ledger/sdk';
import { decodePaymentResponseHeader } from '@x402/core/http';
import { HBAR_ASSET_ID, HEDERA_TESTNET_CAIP2 } from '@x402/hedera';
import {
  createHederaSignerFromEnv,
  createStandardHederaX402Fetch,
  toMirrorTransactionId,
  type HederaSigner,
} from '@shelflife/hedera';
import { parseOurAccountsSet } from './service.js';

export interface X402SelfTestResult {
  requestUrl: string;
  statusCode: number;
  payerAccountId: string;
  isInternalAccount: boolean;
  transactionId: string | null;
  hashScanUrl: string | null;
  quoteResponse: unknown;
}

export function buildHashScanTxUrl(txId: string, network = 'testnet'): string {
  const normalized = toMirrorTransactionId(txId);
  const net = network === 'mainnet' ? 'mainnet' : 'testnet';
  return `https://hashscan.io/${net}/transaction/${normalized}`;
}

export async function runX402SelfTest(params: {
  baseUrl: string;
  signer: HederaSigner;
  hederaClient: Client;
  ourAccounts?: ReadonlySet<string> | undefined;
  maxTinybars?: bigint | undefined;
  fetchImpl?: typeof fetch | undefined;
  expiryDateYmd?: string | undefined;
  network?: string | undefined;
}): Promise<X402SelfTestResult> {
  const cleanedBase = params.baseUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/.+/.test(cleanedBase)) {
    throw new Error(`Invalid baseUrl "${params.baseUrl}" — expected http(s)://...`);
  }

  const buyerAccountId = params.signer.getAccountId('buyer');
  if (!buyerAccountId) {
    throw new Error('BUYER_AGENT_ACCOUNT_ID and BUYER_AGENT_PRIVATE_KEY are required');
  }

  const expiryDate =
    params.expiryDateYmd ?? new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const requestUrl = `${cleanedBase}/quote?listPricePaise=10000&category=staples&dateType=best_before&expiryDate=${expiryDate}`;

  const maxTinybars = params.maxTinybars ?? 1_000_000_000n;
  const x402Fetch = createStandardHederaX402Fetch({
    signer: params.signer,
    role: 'buyer',
    client: params.hederaClient,
    fetchImpl: params.fetchImpl,
    requireAsset: HBAR_ASSET_ID,
    spendControls: {
      allowedAssets: [
        {
          network: HEDERA_TESTNET_CAIP2,
          asset: HBAR_ASSET_ID,
          maxAmountPerPayment: maxTinybars.toString(),
        },
      ],
    },
  });

  const response = await x402Fetch(requestUrl);
  const text = await response.text();
  let parsedBody: unknown = text;
  try {
    parsedBody = JSON.parse(text);
  } catch {
    // preserve raw text
  }

  if (!response.ok) {
    throw new Error(
      `Self-test failed with HTTP ${String(response.status)}: ${typeof parsedBody === 'string' ? parsedBody : JSON.stringify(parsedBody)}`,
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
    requestUrl,
    statusCode: response.status,
    payerAccountId: buyerAccountId,
    isInternalAccount,
    transactionId: txId,
    hashScanUrl: txId ? buildHashScanTxUrl(txId, params.network ?? 'testnet') : null,
    quoteResponse: parsedBody,
  };
}

async function cliMain(): Promise<void> {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
  const envPath = resolve(rootDir, '.env');
  if (!process.env['BUYER_AGENT_ACCOUNT_ID'] && existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }

  const args = process.argv.slice(2).filter((a) => a !== '--');
  const baseUrl = args[0]?.trim();
  if (!baseUrl) {
    throw new Error('Usage: pnpm x402:self-test <baseUrl>');
  }

  const signer = createHederaSignerFromEnv(process.env);
  const hederaClient = Client.forTestnet();
  try {
    const result = await runX402SelfTest({
      baseUrl,
      signer,
      hederaClient,
      ourAccounts: parseOurAccountsSet(process.env),
      maxTinybars: BigInt(process.env['PER_TX_MAX_TINYBARS']?.trim() || '1000000000'),
      network: process.env['HEDERA_NETWORK']?.trim() || 'testnet',
    });

    process.stdout.write(`GET ${result.requestUrl} -> HTTP ${String(result.statusCode)}\n`);
    process.stdout.write(
      `Payer: ${result.payerAccountId} (internal OUR_ACCOUNTS: ${String(result.isInternalAccount)}, excluded from revenue: ${String(result.isInternalAccount)})\n`,
    );
    if (result.transactionId) {
      process.stdout.write(`Transaction: ${result.transactionId}\n`);
    }
    if (result.hashScanUrl) {
      process.stdout.write(`HashScan: ${result.hashScanUrl}\n`);
    }
    process.stdout.write(`Response:\n${JSON.stringify(result.quoteResponse, null, 2)}\n`);
  } finally {
    hederaClient.close();
  }
}

const isDirectEntry =
  typeof process.argv[1] === 'string' &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectEntry) {
  cliMain().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : 'x402 self-test failed';
    process.stderr.write(`Error: ${msg}\n`);
    process.exitCode = 1;
  });
}
