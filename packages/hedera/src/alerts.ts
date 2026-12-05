import type { MirrorNodeClient } from './mirror.js';

export interface LowBalanceAlert {
  role: string;
  accountId: string;
  balanceTinybars: bigint;
  thresholdTinybars: bigint;
  isLow: boolean;
}

/** Check all agent/arbiter Hedera balances via Mirror Node against `LOW_BALANCE_THRESHOLD_TINYBARS` (§4.7). */
export async function checkAgentBalances(
  mirror: Pick<MirrorNodeClient, 'fetchAccountBalance'>,
  accounts: ReadonlyArray<{ role: string; accountId: string }>,
  thresholdTinybars: bigint,
  onLowBalance?: (alert: LowBalanceAlert) => void,
): Promise<LowBalanceAlert[]> {
  const results: LowBalanceAlert[] = [];

  for (const acct of accounts) {
    if (!acct.accountId) continue;
    const bal = await mirror.fetchAccountBalance(acct.accountId);
    const balanceTinybars = BigInt(bal?.balance ?? 0);
    const isLow = balanceTinybars < thresholdTinybars;
    const entry: LowBalanceAlert = {
      role: acct.role,
      accountId: acct.accountId,
      balanceTinybars,
      thresholdTinybars,
      isLow,
    };
    if (isLow) {
      onLowBalance?.(entry);
    }
    results.push(entry);
  }

  return results;
}
