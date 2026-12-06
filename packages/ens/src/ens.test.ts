import { PiiLeakError } from '@shelflife/hedera';
import { describe, expect, it, vi } from 'vitest';
import {
  ENSIP31_DATA_KEY,
  HEDERA_COIN_TYPE,
  assertSafeEnsTextRecords,
  buildAgentStaticSpec,
  buildMarketLedgerTextDiff,
  createEnsUpdaterLoop,
  decodeEnsip31Entries,
  discoverAndVerifyAgentByEns,
  encodeEnsip31HederaPaymentPreferences,
  hederaHexToAccountId,
  hederaIdToLongZeroHex,
  parseEnsConfig,
  resolveConfiguredEnsAgents,
  updateMarketAgentEnsFromLedger,
  verifyEns402Accepts,
  type EnsConfig,
  type EnsReadClient,
  type PublicLedgerSnapshotInput,
} from './index.js';

function makeEnsConfig(overrides: Partial<EnsConfig> = {}): EnsConfig {
  return {
    parentName: 'shelflife-agents.eth',
    rpcUrl: 'https://sepolia.example.invalid',
    ownerPrivateKey: `0x${'11'.repeat(32)}`,
    updateIntervalMinutes: 60,
    updateEveryNSales: 5,
    publicBaseUrl: 'https://shelflife-w5uc.onrender.com',
    marketAccountId: '0.0.11747969',
    forecastAccountId: '0.0.11747968',
    usdcTokenId: '0.0.429274',
    topics: {
      fees: '0.0.11748086',
      costs: '0.0.11748088',
      forecastCalls: '0.0.11748089',
      agentDecisions: '0.0.11748090',
    },
    ...overrides,
  };
}

function makeLedgerFixture(
  overrides: Partial<PublicLedgerSnapshotInput> = {},
): PublicLedgerSnapshotInput {
  return {
    totals: {
      revenueByAsset: { HBAR: '188000000', USDC: '50000' },
      costsByAsset: { HBAR: '100000000' },
    },
    recentEntries: [
      {
        topic: 'agent-decisions',
        topicId: '0.0.11748090',
        sequenceNumber: 2,
        consensusTimestamp: '1796534453.795212537',
        hashscanTxUrl: 'https://hashscan.io/testnet/transaction/0.0.11747969-1796534453-795212537',
        record: {
          type: 'agent_decision',
          outcome: 'keep_x402_sales_open',
          ts: '2026-12-06T06:00:00.000Z',
          auditTxId: '0.0.11747969@1796534453.795212537',
        },
      },
    ],
    ...overrides,
  };
}

describe('packages/ens codecs, specs, PII checks, and updater (§4.9)', () => {
  it('encodes and decodes Hedera coin type 3030 long-zero hex and ENSIP-31 ERC-7930 bytes', () => {
    const marketHex = hederaIdToLongZeroHex('0.0.11747969');
    expect(marketHex).toBe('0x0000000000000000000000000000000000b34281');
    expect(hederaHexToAccountId(marketHex)).toBe('0.0.11747969');
    expect(hederaHexToAccountId('0x0000000000000000000000000000000000b34280')).toBe('0.0.11747968');
    expect(hederaHexToAccountId(null)).toBeNull();

    const encodedPref = encodeEnsip31HederaPaymentPreferences('0.0.429274');
    // 28 bytes (USDC on eip155:296) + 8 bytes (native HBAR on eip155:296) = 36 bytes = 72 hex chars + 0x
    expect(encodedPref).toBe(
      '0x00010000020128140000000000000000000000000000000000068cda0001000002012800',
    );
    const decoded = decodeEnsip31Entries(encodedPref);
    expect(decoded).toHaveLength(2);
    expect(decoded[0]?.chainId).toBe(296);
    expect(decoded[0]?.hederaId).toBe('0.0.429274');
    expect(decoded[1]?.chainId).toBe(296);
    expect(decoded[1]?.addressHex).toBeNull();
    expect(decoded[1]?.hederaId).toBe('0.0.0');

    // ENSIP-31 spec: malformed records must be ignored cleanly
    expect(decodeEnsip31Entries('0x0002')).toEqual([]);
  });

  it('builds valid zero-PII ENSIP-26, ENSIP-31, and HCS topic specs for market and forecast agents', () => {
    const config = makeEnsConfig();
    const marketSpec = buildAgentStaticSpec('market', config);
    const forecastSpec = buildAgentStaticSpec('forecast', config);

    expect(marketSpec.ensName).toBe('market.shelflife-agents.eth');
    expect(marketSpec.hederaAccountId).toBe('0.0.11747969');
    expect(forecastSpec.ensName).toBe('forecast.shelflife-agents.eth');
    expect(forecastSpec.hederaAccountId).toBe('0.0.11747968');

    const marketMap = Object.fromEntries(marketSpec.texts.map((t) => [t.key, t.value]));
    expect(marketMap['agent-endpoint[x402]']).toBe('https://shelflife-w5uc.onrender.com/quote');
    const marketContext = JSON.parse(marketMap['agent-context'] ?? '{}') as Record<string, unknown>;
    expect(marketContext['ensip31Key']).toBe(ENSIP31_DATA_KEY);
    expect(marketContext['network']).toBe('hedera:testnet');
    expect(marketSpec.paymentPreferenceData).not.toBe('0x');

    const forecastMap = Object.fromEntries(forecastSpec.texts.map((t) => [t.key, t.value]));
    expect(forecastMap['agent-endpoint[x402]']).toBe('');
    expect(forecastMap['shelflife.sold-by']).toBe('market.shelflife-agents.eth');
    const forecastContext = JSON.parse(forecastMap['agent-context'] ?? '{}') as Record<
      string,
      unknown
    >;
    expect(forecastContext['forecastsSoldThrough']).toBe('market.shelflife-agents.eth');
    expect(forecastContext['x402Endpoint']).toBeUndefined();
    expect(forecastSpec.paymentPreferenceData).toBe('0x');

    for (const spec of [marketSpec, forecastSpec]) {
      const map = Object.fromEntries(spec.texts.map((t) => [t.key, t.value]));
      expect(map['hcs.topic.fees']).toBe('0.0.11748086');
      expect(map['hcs.topic.costs']).toBe('0.0.11748088');
      expect(map['hcs.topic.forecast-calls']).toBe('0.0.11748089');
      expect(map['hcs.topic.agent-decisions']).toBe('0.0.11748090');
      expect(() => {
        assertSafeEnsTextRecords(spec.texts);
      }).not.toThrow();
    }
  });

  it('matches ledger totals accurately and skips Sepolia writes when values did not change', async () => {
    const config = makeEnsConfig();
    const ledger = makeLedgerFixture();
    const initialDiff = buildMarketLedgerTextDiff(ledger, {}, '2026-12-06T06:05:00.000Z');
    const diffMap = Object.fromEntries(initialDiff.map((t) => [t.key, t.value]));

    expect(diffMap['shelflife.revenue.hbar-tinybars']).toBe('188000000');
    expect(diffMap['shelflife.revenue.usdc-units']).toBe('50000');
    expect(diffMap['shelflife.cost.hbar-tinybars']).toBe('100000000');
    expect(diffMap['shelflife.latest-decision']).toContain('keep_x402_sales_open');
    expect(diffMap['shelflife.latest-decision']).toContain('"sequenceNumber":2');
    expect(diffMap['shelflife.latest-decision']).toContain('0.0.11747969-1796534453-795212537');
    expect(diffMap['shelflife.last-updated']).toBe('2026-12-06T06:05:00.000Z');

    // Unchanged ledger must produce 0 updates (including omitting last-updated churn)
    expect(buildMarketLedgerTextDiff(ledger, diffMap, '2026-12-06T07:05:00.000Z')).toEqual([]);

    const writeTexts = vi.fn().mockResolvedValue(`0x${'ab'.repeat(32)}`);
    const resolveAgent = vi.fn().mockResolvedValue({
      role: 'market' as const,
      ensName: 'market.shelflife-agents.eth',
      ensAppUrl: 'https://sepolia.app.ens.domains/market.shelflife-agents.eth',
      resolverAddress: '0x898412a2ee395D8f3C1cdcC1Fe3A184e62f3e670',
      hederaAddressHex: hederaIdToLongZeroHex('0.0.11747969'),
      hederaAccountId: '0.0.11747969',
      texts: { ...diffMap },
      paymentPreferencesHex: encodeEnsip31HederaPaymentPreferences('0.0.429274'),
      paymentPreferences: [],
    });

    const skipped = await updateMarketAgentEnsFromLedger({
      config,
      ledger,
      nowIso: '2026-12-06T07:05:00.000Z',
      deps: { resolveAgent, writeTexts },
    });
    expect(skipped).toEqual({
      updated: false,
      reason: 'unchanged',
      ensName: 'market.shelflife-agents.eth',
      changedKeys: [],
    });
    expect(writeTexts).not.toHaveBeenCalled();

    // Revenue increases -> only changed field + last-updated are written
    const updatedLedger = makeLedgerFixture({
      totals: {
        revenueByAsset: { HBAR: '282000000', USDC: '50000' },
        costsByAsset: { HBAR: '100000000' },
      },
    });
    const written = await updateMarketAgentEnsFromLedger({
      config,
      ledger: updatedLedger,
      nowIso: '2026-12-06T07:10:00.000Z',
      deps: { resolveAgent, writeTexts },
    });
    expect(written.updated).toBe(true);
    expect(written.changedKeys).toEqual([
      'shelflife.revenue.hbar-tinybars',
      'shelflife.last-updated',
    ]);
    expect(writeTexts).toHaveBeenCalledTimes(1);
  });

  it('rejects any PII in ENS records (VPA, phone, email, or forbidden JSON keys)', () => {
    expect(() => {
      assertSafeEnsTextRecords([{ key: 'description', value: 'pay shopowner@okicici' }]);
    }).toThrow(PiiLeakError);

    expect(() => {
      assertSafeEnsTextRecords([{ key: 'description', value: 'call +919876543210' }]);
    }).toThrow(PiiLeakError);

    expect(() => {
      assertSafeEnsTextRecords([
        { key: 'agent-context', value: JSON.stringify({ fssai: '12345678901234' }) },
      ]);
    }).toThrow(PiiLeakError);
  });

  it('returns empty agent list and disables updater loop cleanly when ENS vars are unconfigured', async () => {
    const emptyConfig = parseEnsConfig({});
    expect(await resolveConfiguredEnsAgents(emptyConfig)).toEqual({
      configured: false,
      network: 'sepolia',
      parentName: null,
      agents: [],
    });
    expect(
      createEnsUpdaterLoop({
        config: makeEnsConfig({ ownerPrivateKey: null }),
        readLedger: () => Promise.resolve(makeLedgerFixture()),
      }),
    ).toBeNull();
  });

  it('normalizes private keys with or without 0x prefix and resolves both agents with mocked viem client', async () => {
    const cfg = parseEnsConfig({
      ENS_PARENT_NAME: 'shelflife-agents.eth',
      SEPOLIA_RPC_URL: 'https://sepolia.example.invalid',
      ENS_OWNER_PRIVATE_KEY: '22'.repeat(32),
      ENS_UPDATE_INTERVAL_MINUTES: '30',
    });
    expect(cfg.ownerPrivateKey).toBe(`0x${'22'.repeat(32)}`);
    expect(cfg.updateIntervalMinutes).toBe(30);

    const marketAddr = hederaIdToLongZeroHex('0.0.11747969');
    const forecastAddr = hederaIdToLongZeroHex('0.0.11747968');
    const prefHex = encodeEnsip31HederaPaymentPreferences('0.0.429274');
    // ABI-encode `bytes` return value from UniversalResolver.resolve: offset(32) + length(36) + 36 bytes padded to 64 bytes
    const paddedPref = prefHex.slice(2).padEnd(128, '0');
    const encodedDataReturn =
      `0x${'0'.repeat(62)}20${(36).toString(16).padStart(64, '0')}${paddedPref}` as `0x${string}`;

    const mockClient: EnsReadClient = {
      chain: {
        contracts: {
          ensUniversalResolver: { address: '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe' },
        },
      },
      getEnsAddress: ({ name, coinType }) => {
        expect(coinType).toBe(HEDERA_COIN_TYPE);
        return Promise.resolve(name.startsWith('market.') ? marketAddr : forecastAddr);
      },
      getEnsText: ({ name, key }) => Promise.resolve(`${name}:${key}`),
      getEnsResolver: () => Promise.resolve('0x898412a2ee395D8f3C1cdcC1Fe3A184e62f3e670'),
      readContract: () =>
        Promise.resolve([encodedDataReturn, '0x898412a2ee395D8f3C1cdcC1Fe3A184e62f3e670']),
    };

    const result = await resolveConfiguredEnsAgents(cfg, mockClient);
    expect(() => JSON.stringify(result)).not.toThrow();
    expect(result.configured).toBe(true);
    expect(result.agents).toHaveLength(2);
    expect(result.agents[0]?.hederaAccountId).toBe('0.0.11747969');
    expect(result.agents[1]?.hederaAccountId).toBe('0.0.11747968');
    expect(result.agents[0]?.texts['agent-endpoint[x402]']).toBe(
      'market.shelflife-agents.eth:agent-endpoint[x402]',
    );
    expect(result.agents[0]?.paymentPreferences[0]?.hederaId).toBe('0.0.429274');
    expect(result.agents[0]?.paymentPreferences[1]?.hederaId).toBe('0.0.0');
  });

  it('discovers any ENS name without hardcoding and rejects mismatched 402 pay-to or asset', async () => {
    const customAccount = '0.0.555123';
    const customHex = hederaIdToLongZeroHex(customAccount);
    const prefHex = encodeEnsip31HederaPaymentPreferences('0.0.429274');
    const paddedPref = prefHex.slice(2).padEnd(128, '0');
    const encodedDataReturn =
      `0x${'0'.repeat(62)}20${(36).toString(16).padStart(64, '0')}${paddedPref}` as `0x${string}`;

    const mockClient: EnsReadClient = {
      chain: {
        contracts: {
          ensUniversalResolver: { address: '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe' },
        },
      },
      getEnsAddress: ({ name, coinType }) => {
        expect(coinType).toBe(HEDERA_COIN_TYPE);
        return Promise.resolve(name === 'partner-alpha.eth' ? customHex : null);
      },
      getEnsText: ({ name, key }) => {
        if (name === 'partner-alpha.eth' && key === 'agent-endpoint[x402]') {
          return Promise.resolve('https://partner-alpha.example.test/api/x402');
        }
        return Promise.resolve(null);
      },
      getEnsResolver: () => Promise.resolve('0x00000000000000000000000000000000000000aa'),
      readContract: () =>
        Promise.resolve([encodedDataReturn, '0x00000000000000000000000000000000000000aa']),
    };

    const okFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({}), {
        status: 402,
        headers: {
          'PAYMENT-REQUIRED': Buffer.from(
            JSON.stringify({
              accepts: [
                {
                  scheme: 'exact',
                  network: 'hedera:testnet',
                  asset: '0.0.429274',
                  amount: '50000',
                  payTo: customAccount,
                },
                {
                  scheme: 'exact',
                  network: 'hedera:testnet',
                  asset: '0.0.0',
                  amount: '100000000',
                  payTo: customAccount,
                },
              ],
            }),
          ).toString('base64'),
        },
      }),
    ) as unknown as typeof fetch;

    const okResult = await discoverAndVerifyAgentByEns({
      client: mockClient,
      ensName: 'partner-alpha.eth',
      fetchImpl: okFetch,
    });
    expect(okResult.hederaAccountId).toBe(customAccount);
    expect(okResult.endpoint).toBe('https://partner-alpha.example.test/api/x402');
    expect(okResult.verification.verified).toBe(true);
    expect(okResult.verification.payToMatchesEns).toBe(true);
    expect(okResult.verification.badgeText).toBe('verified: 402 pay-to matches ENS');

    // Mismatched 402 payTo (hijacked account) is refused
    const mismatchFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          accepts: [
            {
              scheme: 'exact',
              network: 'hedera:testnet',
              asset: '0.0.0',
              amount: '100000000',
              payTo: '0.0.999999',
            },
          ],
        }),
        { status: 402 },
      ),
    ) as unknown as typeof fetch;

    const mismatchResult = await discoverAndVerifyAgentByEns({
      client: mockClient,
      ensName: 'partner-alpha.eth',
      fetchImpl: mismatchFetch,
    });
    expect(mismatchResult.verification.verified).toBe(false);
    expect(mismatchResult.verification.payToMatchesEns).toBe(false);
    expect(mismatchResult.verification.reasons[0]).toContain('0.0.999999');
    expect(mismatchResult.verification.reasons[0]).toContain(customAccount);

    // Unsupported asset not present in ENSIP-31 preferences is also refused
    const badAsset = verifyEns402Accepts({
      ensAgent: {
        role: 'discovered',
        ensName: 'partner-alpha.eth',
        ensAppUrl: 'https://sepolia.app.ens.domains/partner-alpha.eth',
        resolverAddress: null,
        hederaAddressHex: customHex,
        hederaAccountId: customAccount,
        texts: { 'agent-endpoint[x402]': 'https://partner-alpha.example.test/api/x402' },
        paymentPreferencesHex: prefHex,
        paymentPreferences: decodeEnsip31Entries(prefHex),
      },
      accepts: [
        {
          scheme: 'exact',
          network: 'hedera:testnet',
          asset: '0.0.777777',
          amount: '1000',
          payTo: customAccount,
        },
      ],
      httpStatus: 402,
    });
    expect(badAsset.verified).toBe(false);
    expect(badAsset.assetMatchesEns).toBe(false);
  });
});
