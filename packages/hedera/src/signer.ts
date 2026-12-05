import type { PublicKey, Transaction } from '@hiero-ledger/sdk';
import { PrivateKey, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk';
import { parseHederaPrivateKey } from './setup-accounts.js';

export type SignerRole = 'shop' | 'buyer' | 'forecast' | 'market' | 'arbiter' | 'hcs_submit';

export type AllowedTxType =
  | 'crypto_transfer'
  | 'token_transfer'
  | 'escrow_create'
  | 'escrow_delete'
  | 'hcs_submit'
  | 'treasury_sweep';

export const ALLOWED_TX_TYPES: ReadonlySet<AllowedTxType> = new Set([
  'crypto_transfer',
  'token_transfer',
  'escrow_create',
  'escrow_delete',
  'hcs_submit',
  'treasury_sweep',
]);

export interface SignRequest {
  requestingService: string;
  reason: string;
  role: SignerRole;
  txType: string;
  destination: string;
  asset?: 'HBAR' | 'USDC' | 'HCS' | undefined;
  /** Amount in tinybars (for HBAR) or base units (for USDC). */
  amountBaseUnits?: bigint | number | undefined;
  feeBps?: number | undefined;
  isEscrowOperation?: boolean | undefined;
}

export interface SignerAuditEntry {
  timestamp: string;
  requestingService: string;
  reason: string;
  role: SignerRole;
  txType: string;
  destination: string;
  asset: string | undefined;
  amountBaseUnits: string | undefined;
  feeBps: number | undefined;
  outcome: 'approved' | 'rejected';
  rejectionReason?: string | undefined;
}

export interface SignerConfig {
  accounts: Partial<
    Record<Exclude<SignerRole, 'hcs_submit'>, { accountId: string; privateKey: string } | undefined>
  >;
  treasuryAccountId?: string | undefined;
  hcsSubmitKey?: string | undefined;
  hcsTopicIds?: readonly string[] | undefined;
  extraAllowedDestinations?: readonly string[] | undefined;
  perTxMaxTinybars: bigint;
  perTxMaxUsdcUnits: bigint;
  maxFeeBps: number;
  escrowPaused: boolean;
  onAuditLog?: ((entry: SignerAuditEntry) => void) | undefined;
}

export class SignerPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SignerPolicyError';
  }
}

/**
 * Central Hedera signer module (§4.4 layer 2, §4.7).
 * The only component holding private keys; enforces allow-lists, caps, MAX_FEE_BPS, and ESCROW_PAUSED.
 */
export class HederaSigner {
  private readonly keys = new Map<SignerRole, PrivateKey>();
  private readonly accountIds = new Map<Exclude<SignerRole, 'hcs_submit'>, string>();
  private readonly allowedDestinations = new Set<string>();
  private readonly perTxMaxTinybars: bigint;
  private readonly perTxMaxUsdcUnits: bigint;
  private readonly maxFeeBps: number;
  private escrowPaused: boolean;
  private readonly onAuditLog?: ((entry: SignerAuditEntry) => void) | undefined;
  private readonly auditLogs: SignerAuditEntry[] = [];

  constructor(config: SignerConfig) {
    this.perTxMaxTinybars = config.perTxMaxTinybars;
    this.perTxMaxUsdcUnits = config.perTxMaxUsdcUnits;
    this.maxFeeBps = config.maxFeeBps;
    this.escrowPaused = config.escrowPaused;
    this.onAuditLog = config.onAuditLog;

    for (const role of ['shop', 'buyer', 'forecast', 'market', 'arbiter'] as const) {
      const entry = config.accounts[role];
      if (entry?.accountId && entry.privateKey) {
        this.accountIds.set(role, entry.accountId);
        this.keys.set(role, parseHederaPrivateKey(entry.privateKey));
        this.allowedDestinations.add(entry.accountId);
      }
    }

    if (config.treasuryAccountId) {
      this.allowedDestinations.add(config.treasuryAccountId);
    }
    if (config.hcsSubmitKey) {
      this.keys.set('hcs_submit', parseHederaPrivateKey(config.hcsSubmitKey));
    }
    for (const topicId of config.hcsTopicIds ?? []) {
      if (topicId) this.allowedDestinations.add(topicId);
    }
    for (const dest of config.extraAllowedDestinations ?? []) {
      if (dest) this.allowedDestinations.add(dest);
    }
  }

  /** Register an active escrow account ID or verified outside destination on the allow-list. */
  allowDestination(destinationId: string): void {
    const trimmed = destinationId.trim();
    if (trimmed) {
      this.allowedDestinations.add(trimmed);
    }
  }

  /** Update ESCROW_PAUSED flag (off-chain signer guard, §4.6). */
  setEscrowPaused(paused: boolean): void {
    this.escrowPaused = paused;
  }

  isEscrowPaused(): boolean {
    return this.escrowPaused;
  }

  getAccountId(role: Exclude<SignerRole, 'hcs_submit'>): string | undefined {
    return this.accountIds.get(role);
  }

  /** Expose public key only (never private key material). */
  getPublicKey(role: SignerRole): PublicKey {
    const key = this.keys.get(role);
    if (!key) {
      throw new SignerPolicyError(`No key configured for signer role "${role}"`);
    }
    return key.publicKey;
  }

  getAuditLogs(): readonly SignerAuditEntry[] {
    return this.auditLogs;
  }

  private recordAudit(
    req: SignRequest,
    outcome: 'approved' | 'rejected',
    rejectionReason?: string,
  ): void {
    const entry: SignerAuditEntry = {
      timestamp: new Date().toISOString(),
      requestingService: req.requestingService,
      reason: req.reason,
      role: req.role,
      txType: req.txType,
      destination: req.destination,
      asset: req.asset,
      amountBaseUnits: req.amountBaseUnits !== undefined ? String(req.amountBaseUnits) : undefined,
      feeBps: req.feeBps,
      outcome,
      rejectionReason,
    };
    this.auditLogs.push(entry);
    this.onAuditLog?.(entry);
  }

  /** Validate request against all signer guardrails and log the decision (never logging keys). */
  authorize(req: SignRequest): PrivateKey {
    const reject = (message: string): never => {
      this.recordAudit(req, 'rejected', message);
      throw new SignerPolicyError(message);
    };

    if (!req.requestingService.trim() || !req.reason.trim()) {
      reject('requestingService and reason are required');
    }

    if (!ALLOWED_TX_TYPES.has(req.txType as AllowedTxType)) {
      reject(`Transaction type "${req.txType}" is not on signer allow-list`);
    }

    if (!this.allowedDestinations.has(req.destination)) {
      reject(`Destination "${req.destination}" is not on signer allow-list`);
    }

    if (
      this.escrowPaused &&
      (req.role === 'arbiter' ||
        req.isEscrowOperation === true ||
        req.txType === 'escrow_create' ||
        req.txType === 'escrow_delete')
    ) {
      reject('Escrow signing refused because ESCROW_PAUSED=true');
    }

    if (req.feeBps !== undefined) {
      if (!Number.isSafeInteger(req.feeBps) || req.feeBps < 0 || req.feeBps > this.maxFeeBps) {
        reject(`feeBps ${String(req.feeBps)} exceeds MAX_FEE_BPS (${String(this.maxFeeBps)})`);
      }
    }

    if (req.amountBaseUnits !== undefined) {
      const amount = BigInt(req.amountBaseUnits);
      if (amount < 0n) {
        reject('Transaction amount cannot be negative');
      }
      if (req.asset === 'USDC' && amount > this.perTxMaxUsdcUnits) {
        reject(
          `USDC amount ${amount.toString()} exceeds PER_TX_MAX_USDC_UNITS (${this.perTxMaxUsdcUnits.toString()})`,
        );
      }
      if ((req.asset === 'HBAR' || req.asset === undefined) && amount > this.perTxMaxTinybars) {
        reject(
          `HBAR amount ${amount.toString()} tinybars exceeds PER_TX_MAX_TINYBARS (${this.perTxMaxTinybars.toString()})`,
        );
      }
    }

    const key = this.keys.get(req.role);
    if (!key) {
      reject(`No key configured for signer role "${req.role}"`);
    }

    this.recordAudit(req, 'approved');
    return key as PrivateKey;
  }

  /** Authorize and sign a frozen Hedera SDK transaction. */
  async authorizeAndSignTransaction<T extends Transaction>(req: SignRequest, tx: T): Promise<T> {
    const key = this.authorize(req);
    return tx.sign(key);
  }

  /** Build and authorize-sign a TopicMessageSubmitTransaction using HCS_SUBMIT_KEY. */
  buildSignedHcsSubmitTransaction(
    req: Omit<SignRequest, 'role' | 'txType' | 'asset' | 'destination'>,
    topicId: string,
    message: string | Uint8Array,
  ): { tx: TopicMessageSubmitTransaction; submitKey: PrivateKey } {
    const submitKey = this.authorize({
      ...req,
      role: 'hcs_submit',
      txType: 'hcs_submit',
      asset: 'HCS',
      destination: topicId,
    });
    const tx = new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(message);
    return { tx, submitKey };
  }
}

/** Construct `HederaSigner` from environment variables (defaults safe for unit tests if unset). */
export function createHederaSignerFromEnv(
  env: Record<string, string | undefined> = process.env,
  onAuditLog?: (entry: SignerAuditEntry) => void,
): HederaSigner {
  const topicIds = [
    env['HCS_TOPIC_SALES'],
    env['HCS_TOPIC_ORDERS'],
    env['HCS_TOPIC_FEES'],
    env['HCS_TOPIC_COSTS'],
    env['HCS_TOPIC_FORECAST_CALLS'],
    env['HCS_TOPIC_AGENT_DECISIONS'],
  ].filter((v): v is string => Boolean(v?.trim()));

  const pair = (
    idVar: string,
    keyVar: string,
  ): { accountId: string; privateKey: string } | undefined => {
    const accountId = env[idVar]?.trim();
    const privateKey = env[keyVar]?.trim();
    return accountId && privateKey ? { accountId, privateKey } : undefined;
  };

  return new HederaSigner({
    accounts: {
      shop: pair('SHOP_AGENT_ACCOUNT_ID', 'SHOP_AGENT_PRIVATE_KEY'),
      buyer: pair('BUYER_AGENT_ACCOUNT_ID', 'BUYER_AGENT_PRIVATE_KEY'),
      forecast: pair('FORECAST_AGENT_ACCOUNT_ID', 'FORECAST_AGENT_PRIVATE_KEY'),
      market: pair('MARKET_AGENT_ACCOUNT_ID', 'MARKET_AGENT_PRIVATE_KEY'),
      arbiter: pair('ARBITER_ACCOUNT_ID', 'ARBITER_PRIVATE_KEY'),
    },
    treasuryAccountId: env['TREASURY_ACCOUNT_ID']?.trim(),
    hcsSubmitKey: env['HCS_SUBMIT_KEY']?.trim(),
    hcsTopicIds: topicIds,
    perTxMaxTinybars: BigInt(env['PER_TX_MAX_TINYBARS']?.trim() || '1000000000'),
    perTxMaxUsdcUnits: BigInt(env['PER_TX_MAX_USDC_UNITS']?.trim() || '50000000'),
    maxFeeBps: Number(env['MAX_FEE_BPS']?.trim() || '500'),
    escrowPaused: env['ESCROW_PAUSED']?.trim().toLowerCase() === 'true',
    onAuditLog,
  });
}
