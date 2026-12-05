import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountId, Client, PrivateKey, TopicCreateTransaction } from '@hiero-ledger/sdk';
import { applyEnvUpdates, parseEnvContent, parseHederaPrivateKey } from './setup-accounts.js';

export interface HcsTopicSpec {
  topicName: string;
  envKey: string;
}

export const HCS_TOPIC_SPECS: readonly HcsTopicSpec[] = [
  { topicName: 'sales', envKey: 'HCS_TOPIC_SALES' },
  { topicName: 'orders', envKey: 'HCS_TOPIC_ORDERS' },
  { topicName: 'fees', envKey: 'HCS_TOPIC_FEES' },
  { topicName: 'costs', envKey: 'HCS_TOPIC_COSTS' },
  { topicName: 'forecast-calls', envKey: 'HCS_TOPIC_FORECAST_CALLS' },
  { topicName: 'agent-decisions', envKey: 'HCS_TOPIC_AGENT_DECISIONS' },
];

export interface TopicSetupDeps {
  generateSubmitKeyDer: () => string;
  createTopic: (
    memo: string,
    submitPublicKey: ReturnType<typeof parseHederaPrivateKey>['publicKey'],
  ) => Promise<string>;
  log?: (line: string) => void;
}

export interface TopicSetupResult {
  topics: Record<string, string>;
  created: string[];
  skipped: string[];
  generatedSubmitKey: boolean;
}

/**
 * Ensure `HCS_SUBMIT_KEY` and all six HCS topics exist in `.env`.
 * Refuses unless `HEDERA_NETWORK=testnet`, skips already-populated entries, and never prints keys.
 */
export async function provisionHcsTopicsInEnvFile(
  envPath: string,
  deps: TopicSetupDeps,
): Promise<TopicSetupResult> {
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

  const updates: Record<string, string> = {};
  let submitKeyRaw = (envMap['HCS_SUBMIT_KEY'] ?? '').trim();
  let generatedSubmitKey = false;
  if (!submitKeyRaw) {
    submitKeyRaw = deps.generateSubmitKeyDer();
    updates['HCS_SUBMIT_KEY'] = submitKeyRaw;
    generatedSubmitKey = true;
    log('create HCS_SUBMIT_KEY -> written to .env');
  } else {
    log('skip   HCS_SUBMIT_KEY (already set)');
  }

  const submitPublicKey = parseHederaPrivateKey(submitKeyRaw).publicKey;
  const topics: Record<string, string> = {};
  const created: string[] = [];
  const skipped: string[] = [];

  for (const spec of HCS_TOPIC_SPECS) {
    const existing = (envMap[spec.envKey] ?? '').trim();
    if (existing.length > 0) {
      topics[spec.envKey] = existing;
      skipped.push(spec.topicName);
      log(`skip   ${spec.topicName} (${spec.envKey} already set: ${existing})`);
      continue;
    }

    const topicId = await deps.createTopic(`shelflife:${spec.topicName}`, submitPublicKey);
    updates[spec.envKey] = topicId;
    topics[spec.envKey] = topicId;
    created.push(spec.topicName);
    log(`create ${spec.topicName} -> ${spec.envKey}=${topicId}`);
  }

  if (Object.keys(updates).length > 0) {
    writeFileSync(envPath, applyEnvUpdates(rawContent, updates), 'utf8');
  }

  return { topics, created, skipped, generatedSubmitKey };
}

/** Run HCS topic creation on live Hedera testnet. */
export async function runSetupTopicsCli(
  envPath = resolve(process.cwd(), '.env'),
): Promise<TopicSetupResult> {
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
    return await provisionHcsTopicsInEnvFile(envPath, {
      generateSubmitKeyDer: () => PrivateKey.generateECDSA().toStringDer(),
      createTopic: async (memo, submitPublicKey) => {
        const tx = new TopicCreateTransaction().setTopicMemo(memo).setSubmitKey(submitPublicKey);
        const response = await tx.execute(client);
        const receipt = await response.getReceipt(client);
        if (!receipt.topicId) {
          throw new Error(`TopicCreateTransaction receipt missing topicId for ${memo}`);
        }
        return receipt.topicId.toString();
      },
    });
  } finally {
    client.close();
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isEntrypoint) {
  runSetupTopicsCli().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : 'Unknown error';
    process.stderr.write(`Error: ${msg}\n`);
    process.exitCode = 1;
  });
}
