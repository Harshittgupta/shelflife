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
  type: 'order' | 'fee' | 'cost' | 'forecast_call' | 'agent_decision';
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
