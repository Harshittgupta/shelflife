import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountId, Client, Hbar, TransferTransaction } from '@hiero-ledger/sdk';
import { toMirrorTransactionId } from './mirror.js';
import { parseEnvContent, parseHederaPrivateKey } from './setup-accounts.js';

export interface FundBuyerResult {
  operatorAccountId: string;
  buyerAccountId: string;
  hbarAmount: string;
  tinybars: bigint;
  transactionId: string;
  hashscanUrl: string;
}

/** Parse a positive HBAR decimal string (up to 8 decimals) into exact integer tinybars (`1 HBAR = 10^8 tinybars`). */
export function parseHbarToTinybars(rawHbar: string): bigint {
  const clean = rawHbar.trim();
  const match = /^(\d+)(?:\.(\d{1,8}))?$/.exec(clean);
  if (!match) {
    throw new Error(
      `Invalid HBAR amount "${rawHbar}" — expected positive number with up to 8 decimals`,
    );
  }
  const whole = BigInt(match[1] ?? '0');
  const frac = (match[2] ?? '').padEnd(8, '0');
  const tinybars = whole * 100_000_000n + BigInt(frac);
  if (tinybars <= 0n) {
    throw new Error(`HBAR amount must be positive (got "${rawHbar}")`);
  }
  return tinybars;
}

/**
 * Transfer testnet HBAR from `HEDERA_OPERATOR_ACCOUNT_ID` to `BUYER_AGENT_ACCOUNT_ID`.
 * Strictly refuses any `HEDERA_NETWORK` value other than `"testnet"`, and never logs or throws keys.
 */
export async function fundBuyerAccount(params: {
  env: Record<string, string | undefined>;
  hbarAmount: string;
  submitTransfer: (input: {
    operatorAccountId: string;
    operatorPrivateKey: string;
    buyerAccountId: string;
    tinybars: bigint;
  }) => Promise<string>;
}): Promise<FundBuyerResult> {
  const network = (params.env['HEDERA_NETWORK'] ?? '').trim();
  if (network !== 'testnet') {
    throw new Error(
      `Refusing to run: HEDERA_NETWORK must be "testnet" (got "${network || 'unset'}")`,
    );
  }

  const operatorAccountId = (params.env['HEDERA_OPERATOR_ACCOUNT_ID'] ?? '').trim();
  const operatorPrivateKey = (params.env['HEDERA_OPERATOR_PRIVATE_KEY'] ?? '').trim();
  const buyerAccountId = (params.env['BUYER_AGENT_ACCOUNT_ID'] ?? '').trim();

  if (!operatorAccountId || !operatorPrivateKey) {
    throw new Error(
      'HEDERA_OPERATOR_ACCOUNT_ID and HEDERA_OPERATOR_PRIVATE_KEY must be set in .env',
    );
  }
  if (!buyerAccountId) {
    throw new Error('BUYER_AGENT_ACCOUNT_ID must be set in .env');
  }

  const tinybars = parseHbarToTinybars(params.hbarAmount);
  const rawTxId = await params.submitTransfer({
    operatorAccountId,
    operatorPrivateKey,
    buyerAccountId,
    tinybars,
  });

  const transactionId = toMirrorTransactionId(rawTxId);
  return {
    operatorAccountId,
    buyerAccountId,
    hbarAmount: params.hbarAmount.trim(),
    tinybars,
    transactionId,
    hashscanUrl: `https://hashscan.io/testnet/transaction/${transactionId}`,
  };
}

/** CLI runner for `pnpm hedera:fund-buyer <hbar>`. */
export async function runFundBuyerCli(
  argv = process.argv.slice(2).filter((a) => a !== '--'),
  envPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../../.env'),
): Promise<FundBuyerResult> {
  const rawHbar = argv[0]?.trim();
  if (!rawHbar) {
    throw new Error('Usage: pnpm hedera:fund-buyer <hbar>');
  }

  const fileEnv = existsSync(envPath) ? parseEnvContent(readFileSync(envPath, 'utf8')) : {};
  const mergedEnv: Record<string, string | undefined> = {
    ...process.env,
    ...fileEnv,
  };

  const result = await fundBuyerAccount({
    env: mergedEnv,
    hbarAmount: rawHbar,
    submitTransfer: async ({ operatorAccountId, operatorPrivateKey, buyerAccountId, tinybars }) => {
      const client = Client.forTestnet();
      client.setOperator(
        AccountId.fromString(operatorAccountId),
        parseHederaPrivateKey(operatorPrivateKey),
      );
      try {
        const tx = new TransferTransaction()
          .addHbarTransfer(operatorAccountId, Hbar.fromTinybars((-tinybars).toString()))
          .addHbarTransfer(buyerAccountId, Hbar.fromTinybars(tinybars.toString()));
        const response = await tx.execute(client);
        await response.getReceipt(client);
        return response.transactionId.toString();
      } finally {
        client.close();
      }
    },
  });

  process.stdout.write(
    `Funded ${result.buyerAccountId} from ${result.operatorAccountId} with ${result.hbarAmount} HBAR (${result.tinybars.toString()} tinybars)\n`,
  );
  process.stdout.write(`Transaction: ${result.transactionId}\n`);
  process.stdout.write(`HashScan: ${result.hashscanUrl}\n`);
  return result;
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isEntrypoint) {
  runFundBuyerCli().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : 'Buyer funding failed';
    process.stderr.write(`Error: ${msg}\n`);
    process.exitCode = 1;
  });
}
