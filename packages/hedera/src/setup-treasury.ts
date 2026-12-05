import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountCreateTransaction, AccountId, Client, Hbar, KeyList } from '@hiero-ledger/sdk';
import {
  TREASURY_KEY_NAMES,
  applyEnvUpdates,
  parseEnvContent,
  parseHederaPrivateKey,
} from './setup-accounts.js';

export const DEFAULT_TREASURY_INITIAL_HBAR = 1;

export interface TreasurySetupDeps {
  createThresholdAccount: (
    publicKeys: ReturnType<typeof parseHederaPrivateKey>['publicKey'][],
    threshold: number,
    initialHbar: number,
  ) => Promise<string>;
  log?: (line: string) => void;
}

/**
 * Create a 2-of-3 threshold-key Hedera testnet treasury account and write `TREASURY_ACCOUNT_ID` to `.env`.
 * Refuses unless `HEDERA_NETWORK=testnet`, skips if already set, and never prints private keys.
 */
export async function provisionTreasuryAccountInEnvFile(
  envPath: string,
  deps: TreasurySetupDeps,
  initialHbar = DEFAULT_TREASURY_INITIAL_HBAR,
): Promise<{ accountId: string; skipped: boolean }> {
  if (!existsSync(envPath)) {
    throw new Error(`.env file not found at ${envPath}`);
  }

  const rawContent = readFileSync(envPath, 'utf8');
  const envMap = parseEnvContent(rawContent);
  const network = (envMap['HEDERA_NETWORK'] ?? process.env['HEDERA_NETWORK'] ?? '').trim();
  if (network !== 'testnet') {
    throw new Error(
      `Refusing to run: HEDERA_NETWORK must be "testnet" (got "${network || 'unset'}")`,
    );
  }

  const log =
    deps.log ??
    ((line: string) => {
      process.stdout.write(`${line}\n`);
    });

  const existingTreasuryId = (envMap['TREASURY_ACCOUNT_ID'] ?? '').trim();
  if (existingTreasuryId.length > 0) {
    log(`skip   TREASURY_ACCOUNT_ID already set: ${existingTreasuryId}`);
    return { accountId: existingTreasuryId, skipped: true };
  }

  const publicKeys = TREASURY_KEY_NAMES.map((name) => {
    const rawKey = (envMap[name] ?? '').trim();
    if (!rawKey) {
      throw new Error(`${name} must be set in .env before creating the treasury account`);
    }
    return parseHederaPrivateKey(rawKey).publicKey;
  });

  const accountId = await deps.createThresholdAccount(publicKeys, 2, initialHbar);
  const nextContent = applyEnvUpdates(rawContent, { TREASURY_ACCOUNT_ID: accountId });
  writeFileSync(envPath, nextContent, 'utf8');
  log(`create TREASURY_ACCOUNT_ID -> ${accountId} (2-of-3 threshold, ${String(initialHbar)} HBAR)`);
  return { accountId, skipped: false };
}

/** Run treasury account creation on live Hedera testnet. */
export async function runSetupTreasuryCli(
  envPath = resolve(process.cwd(), '.env'),
  initialHbar = DEFAULT_TREASURY_INITIAL_HBAR,
): Promise<{ accountId: string; skipped: boolean }> {
  if (!existsSync(envPath)) {
    throw new Error(`.env file not found at ${envPath}`);
  }
  const envMap = parseEnvContent(readFileSync(envPath, 'utf8'));
  const network = (envMap['HEDERA_NETWORK'] ?? process.env['HEDERA_NETWORK'] ?? '').trim();
  if (network !== 'testnet') {
    throw new Error(
      `Refusing to run: HEDERA_NETWORK must be "testnet" (got "${network || 'unset'}")`,
    );
  }
  const operatorIdRaw = (
    envMap['HEDERA_OPERATOR_ACCOUNT_ID'] ??
    process.env['HEDERA_OPERATOR_ACCOUNT_ID'] ??
    ''
  ).trim();
  const operatorKeyRaw = (
    envMap['HEDERA_OPERATOR_PRIVATE_KEY'] ??
    process.env['HEDERA_OPERATOR_PRIVATE_KEY'] ??
    ''
  ).trim();
  if (!operatorIdRaw || !operatorKeyRaw) {
    throw new Error('HEDERA_OPERATOR_ACCOUNT_ID and HEDERA_OPERATOR_PRIVATE_KEY must be set');
  }

  const client = Client.forTestnet();
  client.setOperator(AccountId.fromString(operatorIdRaw), parseHederaPrivateKey(operatorKeyRaw));

  try {
    return await provisionTreasuryAccountInEnvFile(
      envPath,
      {
        createThresholdAccount: async (publicKeys, threshold, amountHbar) => {
          const thresholdKey = new KeyList(publicKeys, threshold);
          const tx = new AccountCreateTransaction()
            .setKeyWithoutAlias(thresholdKey)
            .setInitialBalance(new Hbar(amountHbar))
            .setMaxAutomaticTokenAssociations(10);
          const response = await tx.execute(client);
          const receipt = await response.getReceipt(client);
          if (!receipt.accountId) {
            throw new Error('AccountCreateTransaction receipt missing accountId');
          }
          return receipt.accountId.toString();
        },
      },
      initialHbar,
    );
  } finally {
    client.close();
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isEntrypoint) {
  runSetupTreasuryCli().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : 'Unknown error';
    process.stderr.write(`Error: ${msg}\n`);
    process.exitCode = 1;
  });
}
