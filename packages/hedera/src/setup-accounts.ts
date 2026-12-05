import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountCreateTransaction, AccountId, Client, Hbar, PrivateKey } from '@hiero-ledger/sdk';

export interface AccountTarget {
  label: string;
  idKey: string;
  privateKeyKey: string;
}

export const AGENT_ACCOUNT_TARGETS: readonly AccountTarget[] = [
  {
    label: 'shop',
    idKey: 'SHOP_AGENT_ACCOUNT_ID',
    privateKeyKey: 'SHOP_AGENT_PRIVATE_KEY',
  },
  {
    label: 'buyer',
    idKey: 'BUYER_AGENT_ACCOUNT_ID',
    privateKeyKey: 'BUYER_AGENT_PRIVATE_KEY',
  },
  {
    label: 'forecast',
    idKey: 'FORECAST_AGENT_ACCOUNT_ID',
    privateKeyKey: 'FORECAST_AGENT_PRIVATE_KEY',
  },
  {
    label: 'market',
    idKey: 'MARKET_AGENT_ACCOUNT_ID',
    privateKeyKey: 'MARKET_AGENT_PRIVATE_KEY',
  },
  {
    label: 'arbiter',
    idKey: 'ARBITER_ACCOUNT_ID',
    privateKeyKey: 'ARBITER_PRIVATE_KEY',
  },
];

export const TREASURY_KEY_NAMES: readonly string[] = [
  'TREASURY_KEY_1',
  'TREASURY_KEY_2',
  'TREASURY_KEY_3',
];

export const DEFAULT_INITIAL_HBAR = 5;

/** Parse a `.env` file string into key-value pairs without mutating `process.env`. */
export function parseEnvContent(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

/** Update or append `updates` inside `.env` text while preserving existing comments and ordering. */
export function applyEnvUpdates(content: string, updates: Record<string, string>): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.length > 0 ? content.split(/\r?\n/) : [];
  const seen = new Set<string>();

  const nextLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) return line;
    const key = line.slice(0, eqIndex).trim();
    if (Object.prototype.hasOwnProperty.call(updates, key)) {
      seen.add(key);
      return `${key}=${updates[key] ?? ''}`;
    }
    return line;
  });

  while (nextLines.length > 0 && nextLines[nextLines.length - 1] === '') {
    nextLines.pop();
  }

  for (const [key, value] of Object.entries(updates)) {
    if (!seen.has(key)) {
      nextLines.push(`${key}=${value}`);
    }
  }

  return `${nextLines.join(eol)}${eol}`;
}

/** Parse a Hedera private key in DER hex or raw ECDSA hex format. */
export function parseHederaPrivateKey(raw: string): PrivateKey {
  const trimmed = raw.trim();
  const noPrefix = trimmed.startsWith('0x') ? trimmed.slice(2) : trimmed;
  if (
    noPrefix.startsWith('302e') ||
    noPrefix.startsWith('3030') ||
    noPrefix.startsWith('3054') ||
    noPrefix.startsWith('3074') ||
    noPrefix.length > 64
  ) {
    return PrivateKey.fromStringDer(noPrefix);
  }
  return PrivateKey.fromStringECDSA(noPrefix);
}

export interface ProvisionedAccount {
  accountId: string;
  privateKeyDer: string;
}

export interface ProvisionDeps {
  createAndFundEcdsaAccount: (initialHbar: number) => Promise<ProvisionedAccount>;
  generateEcdsaKeyDer: () => string;
  log?: (line: string) => void;
}

export interface ProvisionSummary {
  createdAccounts: Array<{ label: string; idKey: string; accountId: string }>;
  skippedAccounts: string[];
  generatedTreasuryKeys: string[];
  skippedTreasuryKeys: string[];
}

/**
 * Provision missing Hedera testnet ECDSA agent/arbiter accounts and 3 treasury keys in `.env`.
 * Refuses unless `HEDERA_NETWORK=testnet`, skips already-populated entries, and never logs keys.
 */
export async function provisionTestnetAccountsInEnvFile(
  envPath: string,
  deps: ProvisionDeps,
  initialHbar = DEFAULT_INITIAL_HBAR,
): Promise<ProvisionSummary> {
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

  const operatorId = (
    envMap['HEDERA_OPERATOR_ACCOUNT_ID'] ??
    process.env['HEDERA_OPERATOR_ACCOUNT_ID'] ??
    ''
  ).trim();
  const operatorKey = (
    envMap['HEDERA_OPERATOR_PRIVATE_KEY'] ??
    process.env['HEDERA_OPERATOR_PRIVATE_KEY'] ??
    ''
  ).trim();

  if (!operatorId || !operatorKey) {
    throw new Error('HEDERA_OPERATOR_ACCOUNT_ID and HEDERA_OPERATOR_PRIVATE_KEY must be set');
  }

  const log =
    deps.log ??
    ((line: string) => {
      process.stdout.write(`${line}\n`);
    });

  const updates: Record<string, string> = {};
  const summary: ProvisionSummary = {
    createdAccounts: [],
    skippedAccounts: [],
    generatedTreasuryKeys: [],
    skippedTreasuryKeys: [],
  };

  for (const target of AGENT_ACCOUNT_TARGETS) {
    const existingId = (envMap[target.idKey] ?? '').trim();
    if (existingId.length > 0) {
      summary.skippedAccounts.push(target.label);
      log(`skip   ${target.label} (${target.idKey} already set: ${existingId})`);
      continue;
    }

    const created = await deps.createAndFundEcdsaAccount(initialHbar);
    updates[target.idKey] = created.accountId;
    updates[target.privateKeyKey] = created.privateKeyDer;
    summary.createdAccounts.push({
      label: target.label,
      idKey: target.idKey,
      accountId: created.accountId,
    });
    log(`create ${target.label} -> ${created.accountId} (funded ${String(initialHbar)} HBAR)`);
  }

  for (const keyName of TREASURY_KEY_NAMES) {
    const existingKey = (envMap[keyName] ?? '').trim();
    if (existingKey.length > 0) {
      summary.skippedTreasuryKeys.push(keyName);
      log(`skip   ${keyName} (already set)`);
      continue;
    }

    updates[keyName] = deps.generateEcdsaKeyDer();
    summary.generatedTreasuryKeys.push(keyName);
    log(`create ${keyName} -> written to .env`);
  }

  if (Object.keys(updates).length > 0) {
    const nextContent = applyEnvUpdates(rawContent, updates);
    writeFileSync(envPath, nextContent, 'utf8');
  }

  return summary;
}

/** Run account provisioning against live Hedera testnet using `.env` operator credentials. */
export async function runSetupAccountsCli(
  envPath = resolve(process.cwd(), '.env'),
  initialHbar = DEFAULT_INITIAL_HBAR,
): Promise<ProvisionSummary> {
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
    return await provisionTestnetAccountsInEnvFile(
      envPath,
      {
        createAndFundEcdsaAccount: async (amountHbar) => {
          const newKey = PrivateKey.generateECDSA();
          const tx = new AccountCreateTransaction()
            .setECDSAKeyWithAlias(newKey.publicKey)
            .setInitialBalance(new Hbar(amountHbar))
            .setMaxAutomaticTokenAssociations(10);
          const response = await tx.execute(client);
          const receipt = await response.getReceipt(client);
          if (!receipt.accountId) {
            throw new Error('AccountCreateTransaction receipt missing accountId');
          }
          return {
            accountId: receipt.accountId.toString(),
            privateKeyDer: newKey.toStringDer(),
          };
        },
        generateEcdsaKeyDer: () => PrivateKey.generateECDSA().toStringDer(),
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
  runSetupAccountsCli()
    .then(() => {
      process.stdout.write('Done. New account IDs and keys written to .env.\n');
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      process.stderr.write(`Error: ${msg}\n`);
      process.exitCode = 1;
    });
}
