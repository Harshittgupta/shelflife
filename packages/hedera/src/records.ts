export type HcsTopicName =
  'sales' | 'orders' | 'fees' | 'costs' | 'forecast-calls' | 'agent-decisions';

export interface SaleHcsRecord {
  v: 1;
  type: 'sale';
  outboxId?: number | undefined;
  orderId: string;
  shopEns: string;
  batchHash: string;
  amount: string;
  asset: 'INR' | 'HBAR' | 'USDC';
  rail: 'upi_direct' | 'hedera_escrow';
  feeAmount: string;
  paymentRef: string;
  ts: string;
}

export interface GenericHcsRecord {
  v: 1;
  type:
    | 'order'
    | 'fee'
    | 'cost'
    | 'forecast_call'
    | 'agent_decision'
    | 'system_check'
    | 'ledger_summary';
  outboxId?: number | undefined;
  ts: string;
  [key: string]: unknown;
}

export type HcsRecord = SaleHcsRecord | GenericHcsRecord;

const FORBIDDEN_PII_KEYS = new Set([
  'name',
  'shopname',
  'buyername',
  'ownername',
  'phone',
  'phonenumber',
  'mobile',
  'upi',
  'upiid',
  'upivpa',
  'vpa',
  'address',
  'street',
  'email',
  'fssai',
  'fssailicence',
  'privatekey',
  'secret',
  'apikey',
]);

const EMAIL_OR_VPA_PATTERN = /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\b/;
const INDIAN_PHONE_PATTERN = /(?:\+91[\s-]?)?[6-9]\d{9}\b/;

export class PiiLeakError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PiiLeakError';
  }
}

function scanValue(value: unknown, path: string): void {
  if (value === null || value === undefined) return;
  if (typeof value === 'string') {
    if (/^[a-f0-9]{64}$/i.test(value)) return;
    if (EMAIL_OR_VPA_PATTERN.test(value)) {
      throw new PiiLeakError(`Possible email or UPI VPA found in public HCS field "${path}"`);
    }
    if (INDIAN_PHONE_PATTERN.test(value)) {
      throw new PiiLeakError(`Possible phone number found in public HCS field "${path}"`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => {
      scanValue(item, `${path}[${String(idx)}]`);
    });
    return;
  }
  if (typeof value === 'object') {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      const normalized = key.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
      if (FORBIDDEN_PII_KEYS.has(normalized)) {
        throw new PiiLeakError(`Forbidden personal/secret field "${key}" at "${path}"`);
      }
      scanValue(nested, `${path}.${key}`);
    }
  }
}

/** Reject any HCS record containing PII field names, email/UPI VPA patterns, or phone numbers (§4.7, §8). */
export function assertNoPiiPayload(payload: Record<string, unknown>): void {
  scanValue(payload, 'root');
}

/** Validate a §4.7 sale record shape and ensure zero PII. */
export function buildSaleHcsRecord(input: Omit<SaleHcsRecord, 'v' | 'type'>): SaleHcsRecord {
  const record: SaleHcsRecord = {
    v: 1,
    type: 'sale',
    ...input,
  };
  assertNoPiiPayload(record as unknown as Record<string, unknown>);
  return record;
}

/**
 * Return false for operational verification records (`type === 'system_check'` or
 * `event === 'hcs_relay_smoke_check'`) so they are excluded from all revenue/cost totals,
 * dashboard metrics, and README figures.
 */
export function isCountedLedgerRecord(record: Record<string, unknown>): boolean {
  if (record['type'] === 'system_check') return false;
  if (record['event'] === 'hcs_relay_smoke_check') return false;
  return true;
}

export interface LedgerTotalsSummary {
  countedRecords: number;
  excludedVerificationRecords: number;
  excludedInternalRecords: number;
  revenueByAsset: Record<string, bigint>;
  costsByAsset: Record<string, bigint>;
}

/** Summarize revenue and costs from HCS records while excluding verification, snapshot, and internal rows. */
export function summarizeRevenueAndCosts(
  records: ReadonlyArray<Record<string, unknown>>,
  ourAccounts?: ReadonlySet<string>,
): LedgerTotalsSummary {
  const revenueByAsset: Record<string, bigint> = {};
  const costsByAsset: Record<string, bigint> = {};
  let countedRecords = 0;
  let excludedVerificationRecords = 0;
  let excludedInternalRecords = 0;

  for (const record of records) {
    if (!isCountedLedgerRecord(record)) {
      excludedVerificationRecords += 1;
      continue;
    }
    if (record['type'] === 'ledger_summary') {
      continue;
    }
    const payerAccount = typeof record['payerAccount'] === 'string' ? record['payerAccount'] : '';
    const buyerAccount = typeof record['buyerAccount'] === 'string' ? record['buyerAccount'] : '';
    const isInternalPayer =
      record['isInternal'] === true ||
      record['internal'] === true ||
      (ourAccounts !== undefined && payerAccount !== '' && ourAccounts.has(payerAccount));
    const isInternalDemoOrder =
      record['internalDemoOrder'] === true ||
      (ourAccounts !== undefined && buyerAccount !== '' && ourAccounts.has(buyerAccount));
    if (
      (record['type'] === 'forecast_call' && isInternalPayer) ||
      (record['type'] === 'fee' && (isInternalPayer || isInternalDemoOrder))
    ) {
      excludedInternalRecords += 1;
      continue;
    }
    countedRecords += 1;
    const asset = typeof record['asset'] === 'string' ? record['asset'] : 'UNKNOWN';
    const rawAmount = record['amount'];
    if (
      typeof rawAmount !== 'string' &&
      typeof rawAmount !== 'number' &&
      typeof rawAmount !== 'bigint'
    ) {
      continue;
    }
    const amount = BigInt(rawAmount);
    if (record['type'] === 'fee' || record['type'] === 'forecast_call') {
      revenueByAsset[asset] = (revenueByAsset[asset] ?? 0n) + amount;
    } else if (record['type'] === 'cost') {
      costsByAsset[asset] = (costsByAsset[asset] ?? 0n) + amount;
    }
  }

  return {
    countedRecords,
    excludedVerificationRecords,
    excludedInternalRecords,
    revenueByAsset,
    costsByAsset,
  };
}
