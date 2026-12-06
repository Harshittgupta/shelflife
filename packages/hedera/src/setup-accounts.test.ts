import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyEnvUpdates,
  parseEnvContent,
  provisionTestnetAccountsInEnvFile,
} from './setup-accounts.js';
import { fundBuyerAccount, parseHbarToTinybars } from './fund-buyer.js';

const tempDirs: string[] = [];

function createTempEnv(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'shelflife-hedera-setup-'));
  tempDirs.push(dir);
  const envPath = join(dir, '.env');
  writeFileSync(envPath, content, 'utf8');
  return envPath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('hedera testnet account setup script', () => {
  it('refuses to run when HEDERA_NETWORK is not testnet', async () => {
    const envPath = createTempEnv(
      [
        'HEDERA_NETWORK=mainnet',
        'HEDERA_OPERATOR_ACCOUNT_ID=0.0.100',
        'HEDERA_OPERATOR_PRIVATE_KEY=fake-operator-placeholder',
      ].join('\n'),
    );

    await expect(
      provisionTestnetAccountsInEnvFile(envPath, {
        createAndFundEcdsaAccount: () =>
          Promise.resolve({ accountId: '0.0.1', privateKeyDer: 'secret-1' }),
        generateEcdsaKeyDer: () => 'secret-t',
      }),
    ).rejects.toThrow(/HEDERA_NETWORK must be "testnet"/);
  });

  it('refuses to run when operator credentials are missing', async () => {
    const envPath = createTempEnv('HEDERA_NETWORK=testnet\nHEDERA_OPERATOR_ACCOUNT_ID=\n');

    await expect(
      provisionTestnetAccountsInEnvFile(envPath, {
        createAndFundEcdsaAccount: () =>
          Promise.resolve({ accountId: '0.0.1', privateKeyDer: 'secret-1' }),
        generateEcdsaKeyDer: () => 'secret-t',
      }),
    ).rejects.toThrow(/HEDERA_OPERATOR_ACCOUNT_ID and HEDERA_OPERATOR_PRIVATE_KEY must be set/);
  });

  it('creates missing accounts and treasury keys, skips populated ones, and never logs keys', async () => {
    const initialEnv = [
      '# Testnet config',
      'HEDERA_NETWORK=testnet',
      'HEDERA_OPERATOR_ACCOUNT_ID=0.0.1000',
      'HEDERA_OPERATOR_PRIVATE_KEY=operator-secret-not-logged',
      'SHOP_AGENT_ACCOUNT_ID=0.0.2000',
      'SHOP_AGENT_PRIVATE_KEY=existing-shop-secret',
      'BUYER_AGENT_ACCOUNT_ID=',
      'BUYER_AGENT_PRIVATE_KEY=',
      'FORECAST_AGENT_ACCOUNT_ID=',
      'FORECAST_AGENT_PRIVATE_KEY=',
      'MARKET_AGENT_ACCOUNT_ID=',
      'MARKET_AGENT_PRIVATE_KEY=',
      'ARBITER_ACCOUNT_ID=',
      'ARBITER_PRIVATE_KEY=',
      'TREASURY_KEY_1=existing-treasury-secret-1',
      'TREASURY_KEY_2=',
      'TREASURY_KEY_3=',
      '',
    ].join('\n');

    const envPath = createTempEnv(initialEnv);
    const logs: string[] = [];
    let accountCounter = 3000;
    let treasuryCounter = 1;

    const summary = await provisionTestnetAccountsInEnvFile(envPath, {
      createAndFundEcdsaAccount: () => {
        accountCounter += 1;
        return Promise.resolve({
          accountId: `0.0.${String(accountCounter)}`,
          privateKeyDer: `generated-account-secret-${String(accountCounter)}`,
        });
      },
      generateEcdsaKeyDer: () => {
        treasuryCounter += 1;
        return `generated-treasury-secret-${String(treasuryCounter)}`;
      },
      log: (line) => {
        logs.push(line);
      },
    });

    expect(summary.skippedAccounts).toEqual(['shop']);
    expect(summary.createdAccounts).toHaveLength(4);
    expect(summary.skippedTreasuryKeys).toEqual(['TREASURY_KEY_1']);
    expect(summary.generatedTreasuryKeys).toEqual(['TREASURY_KEY_2', 'TREASURY_KEY_3']);

    const updated = parseEnvContent(readFileSync(envPath, 'utf8'));
    expect(updated['SHOP_AGENT_ACCOUNT_ID']).toBe('0.0.2000');
    expect(updated['SHOP_AGENT_PRIVATE_KEY']).toBe('existing-shop-secret');
    expect(updated['BUYER_AGENT_ACCOUNT_ID']).toBe('0.0.3001');
    expect(updated['BUYER_AGENT_PRIVATE_KEY']).toBe('generated-account-secret-3001');
    expect(updated['ARBITER_ACCOUNT_ID']).toBe('0.0.3004');
    expect(updated['ARBITER_PRIVATE_KEY']).toBe('generated-account-secret-3004');
    expect(updated['TREASURY_KEY_1']).toBe('existing-treasury-secret-1');
    expect(updated['TREASURY_KEY_2']).toBe('generated-treasury-secret-2');
    expect(updated['TREASURY_KEY_3']).toBe('generated-treasury-secret-3');

    // Verify comments preserved and zero private keys printed to logs
    const rawUpdated = readFileSync(envPath, 'utf8');
    expect(rawUpdated).toContain('# Testnet config');
    const joinedLogs = logs.join('\n');
    expect(joinedLogs).not.toContain('secret');
  });

  it('preserves formatting and appends missing keys in applyEnvUpdates', () => {
    const out = applyEnvUpdates('# header\nFOO=bar\n', { FOO: 'baz', NEW_KEY: '123' });
    expect(out).toBe('# header\nFOO=baz\nNEW_KEY=123\n');
  });

  it('fundBuyerAccount refuses non-testnet networks, transfers exact tinybars, and never exposes keys', async () => {
    expect(parseHbarToTinybars('300')).toBe(30_000_000_000n);
    expect(() => parseHbarToTinybars('0')).toThrow();
    expect(() => parseHbarToTinybars('-5')).toThrow();

    await expect(
      fundBuyerAccount({
        env: {
          HEDERA_NETWORK: 'mainnet',
          HEDERA_OPERATOR_ACCOUNT_ID: '0.0.100',
          HEDERA_OPERATOR_PRIVATE_KEY: 'secret-key-must-never-appear',
          BUYER_AGENT_ACCOUNT_ID: '0.0.200',
        },
        hbarAmount: '300',
        submitTransfer: () => Promise.resolve('0.0.100@1796500000.000000001'),
      }),
    ).rejects.toThrow(/HEDERA_NETWORK must be "testnet"/);

    const res = await fundBuyerAccount({
      env: {
        HEDERA_NETWORK: 'testnet',
        HEDERA_OPERATOR_ACCOUNT_ID: '0.0.11733219',
        HEDERA_OPERATOR_PRIVATE_KEY: 'secret-key-must-never-appear',
        BUYER_AGENT_ACCOUNT_ID: '0.0.11747967',
      },
      hbarAmount: '300',
      submitTransfer: ({ tinybars, operatorAccountId, buyerAccountId }) => {
        expect(operatorAccountId).toBe('0.0.11733219');
        expect(buyerAccountId).toBe('0.0.11747967');
        expect(tinybars).toBe(30_000_000_000n);
        return Promise.resolve('0.0.11733219@1796568900.123456789');
      },
    });

    expect(res.transactionId).toBe('0.0.11733219-1796568900-123456789');
    expect(res.hashscanUrl).toBe(
      'https://hashscan.io/testnet/transaction/0.0.11733219-1796568900-123456789',
    );
    expect(JSON.stringify({ ...res, tinybars: res.tinybars.toString() })).not.toContain(
      'secret-key-must-never-appear',
    );
  });
});
