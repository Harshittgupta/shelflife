import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccountId, Client } from '@hiero-ledger/sdk';
import { checkAgentBalances } from './alerts.js';
import { DEFAULT_TESTNET_MIRROR_NODE_URL, MirrorNodeClient } from './mirror.js';
import { HcsPublisher, createSdkHcsTransport } from './publisher.js';
import { parseEnvContent, parseHederaPrivateKey } from './setup-accounts.js';
import { createHederaSignerFromEnv } from './signer.js';

/**
 * Submit one real non-PII `cost` record to `HCS_TOPIC_COSTS` via `HederaSigner` + `HcsPublisher`,
 * then read it back via `MirrorNodeClient` and check agent balances. Refuses unless `HEDERA_NETWORK=testnet`.
 */
export async function verifyLiveTestnetHcs(envPath = resolve(process.cwd(), '.env')): Promise<{
  topicId: string;
  sequenceNumber: number;
  transactionId: string;
  hashscanUrl: string;
}> {
  const envMap = parseEnvContent(readFileSync(envPath, 'utf8'));
  const network = (envMap['HEDERA_NETWORK'] ?? '').trim();
  if (network !== 'testnet') {
    throw new Error(
      `Refusing to run: HEDERA_NETWORK must be "testnet" (got "${network || 'unset'}")`,
    );
  }

  const marketAccountId = (envMap['MARKET_AGENT_ACCOUNT_ID'] ?? '').trim();
  const marketPrivateKey = (envMap['MARKET_AGENT_PRIVATE_KEY'] ?? '').trim();
  const costsTopicId = (envMap['HCS_TOPIC_COSTS'] ?? '').trim();
  const mirrorUrl = envMap['MIRROR_NODE_URL']?.trim() || DEFAULT_TESTNET_MIRROR_NODE_URL;

  if (!marketAccountId || !marketPrivateKey || !costsTopicId) {
    throw new Error(
      'MARKET_AGENT_ACCOUNT_ID, MARKET_AGENT_PRIVATE_KEY, and HCS_TOPIC_COSTS must be set in .env',
    );
  }

  const signer = createHederaSignerFromEnv(envMap);
  const client = Client.forTestnet();
  client.setOperator(
    AccountId.fromString(marketAccountId),
    parseHederaPrivateKey(marketPrivateKey),
  );

  try {
    const publisher = new HcsPublisher({
      transport: createSdkHcsTransport(client, signer),
      storeOversizedPayload: () => Promise.reject(new Error('Unexpected oversized payload')),
    });

    const record = {
      v: 1,
      type: 'system_check',
      event: 'hcs_system_check',
      payerAccount: marketAccountId,
      treasuryAccount: (envMap['TREASURY_ACCOUNT_ID'] ?? '').trim(),
      ts: new Date().toISOString(),
    };

    const result = await publisher.publish({
      topicId: costsTopicId,
      record,
      reason: 'phase-5 live testnet HCS verification',
      requestingService: 'hedera-verify-cli',
    });

    const mirror = new MirrorNodeClient(mirrorUrl);
    let confirmed = false;
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const msgs = await mirror.fetchTopicMessages(costsTopicId, {
        sequenceGt: Math.max(0, result.sequenceNumber - 1),
        limit: 10,
      });
      if (msgs.some((m) => m.sequence_number === result.sequenceNumber)) {
        confirmed = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 2000));
    }

    if (!confirmed) {
      throw new Error(
        `Timed out waiting for sequence ${String(result.sequenceNumber)} on Mirror Node`,
      );
    }

    const threshold = BigInt(envMap['LOW_BALANCE_THRESHOLD_TINYBARS']?.trim() || '100000000');
    const alerts = await checkAgentBalances(
      mirror,
      [
        { role: 'shop', accountId: (envMap['SHOP_AGENT_ACCOUNT_ID'] ?? '').trim() },
        { role: 'buyer', accountId: (envMap['BUYER_AGENT_ACCOUNT_ID'] ?? '').trim() },
        { role: 'forecast', accountId: (envMap['FORECAST_AGENT_ACCOUNT_ID'] ?? '').trim() },
        { role: 'market', accountId: marketAccountId },
        { role: 'arbiter', accountId: (envMap['ARBITER_ACCOUNT_ID'] ?? '').trim() },
      ],
      threshold,
    );

    const hashscanUrl = `https://hashscan.io/testnet/topic/${costsTopicId}`;
    process.stdout.write(
      `Published HCS record: topic=${costsTopicId} seq=${String(result.sequenceNumber)} tx=${result.transactionId}\n`,
    );
    process.stdout.write(`HashScan: ${hashscanUrl}\n`);
    for (const a of alerts) {
      process.stdout.write(
        `Balance ${a.role} (${a.accountId}): ${a.balanceTinybars.toString()} tinybars (low=${String(a.isLow)})\n`,
      );
    }

    return {
      topicId: costsTopicId,
      sequenceNumber: result.sequenceNumber,
      transactionId: result.transactionId,
      hashscanUrl,
    };
  } finally {
    client.close();
  }
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isEntrypoint) {
  verifyLiveTestnetHcs().catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : 'Unknown error';
    process.stderr.write(`Error: ${msg}\n`);
    process.exitCode = 1;
  });
}
