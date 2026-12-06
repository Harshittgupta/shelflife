import type { PublicKey, Transaction } from '@hiero-ledger/sdk';
import { PrivateKey, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk';
import { parseHederaPrivateKey } from './setup-accounts.js';

export type SignerRole = 'shop' | 'buyer' | 'forecast' | 'market' | 'arbiter' | 'hcs_submit';

export type AllowedTxType =
  | 'crypto_transfer'
  | 'token_transfer'
  | 'token_associate'
  | 'escrow_create'
  | 'escrow_delete'
  | 'hcs_submit'
  | 'treasury_sweep';

export const ALLOWED_TX_TYPES: ReadonlySet<AllowedTxType> = new Set([
  'crypto_transfer',
  'token_transfer',
  'token_associate',
  'escrow_create',
  'escrow_delete',
  'hcs_submit',
  'treasury_sweep',
]);

export const TESTNET_USDC_TOKEN_ID = '0.0.429274';
export const SHOPPER_SERVICE_ACCOUNT_ID = '0.0.11727234';
export const SHOPPER_SERVICE_MAX_TINYBARS = 100_000_000n; // 1 HBAR per test call

export const ALLOWED_ASSETS: ReadonlySet<'HBAR' | 'USDC' | 'HCS'> = new Set([
  'HBAR',
  'USDC',
  'HCS',
]);

export interface ScopedRefundPermit {
  orderId: string;
  escrowAccountId: string;
  senderAccountId: string;
  asset: 'HBAR' | 'USDC';
  tokenId?: string | undefined;
  amountBaseUnits: bigint;
  mirrorTxId: string;
}

interface InternalRefundPermit extends ScopedRefundPermit {
  remainingRoles: Set<'buyer' | 'arbiter'>;
}

/** Parse positive `INR_PER_USD` (up to 6 decimal places) into exact integer micros (`rate * 10^6`). */
export function parseInrPerUsdMicros(inrPerUsd: string | number): bigint {
  const raw = (typeof inrPerUsd === 'number' ? inrPerUsd.toString() : inrPerUsd).trim();
  const match = /^(\d+)(?:\.(\d+))?$/.exec(raw);
  if (!match) {
    throw new SignerPolicyError(`Invalid INR_PER_USD value "${raw}"`);
  }
  const whole = match[1] ?? '0';
  const fracRaw = match[2] ?? '';
  if (fracRaw.length > 6) {
    throw new SignerPolicyError(`INR_PER_USD "${raw}" exceeds 6 decimal places`);
  }
  const fracPadded = fracRaw.padEnd(6, '0');
  const micros = BigInt(whole) * 1_000_000n + BigInt(fracPadded);
  if (micros <= 0n) {
    throw new SignerPolicyError(`INR_PER_USD must be positive (got "${raw}")`);
  }
  return micros;
}

/**
 * Convert `PER_ORDER_MAX_PAISE` into integer USDC base units (`10^-6` USD) using the order's `INR_PER_USD`.
 * `maxUsdcUnits = floor((perOrderMaxPaise * 10^10) / (inrPerUsd * 10^6))`.
 */
export function computePerOrderMaxUsdcUnits(
  perOrderMaxPaise: number,
  inrPerUsd: string | number,
): bigint {
  if (!Number.isSafeInteger(perOrderMaxPaise) || perOrderMaxPaise <= 0) {
    throw new SignerPolicyError(
      `PER_ORDER_MAX_PAISE must be a positive safe integer (got ${String(perOrderMaxPaise)})`,
    );
  }
  const rateMicros = parseInrPerUsdMicros(inrPerUsd);
  return (BigInt(perOrderMaxPaise) * 10_000_000_000n) / rateMicros;
}

export interface SignRequest {
  requestingService: string;
  reason: string;
  role: SignerRole;
  txType: string;
  destination: string;
  /** Escrow account source for scoped mismatched-deposit refunds. */
  escrowAccountId?: string | undefined;
  /** Mirror Node transaction ID backing a scoped refund permit. */
  mirrorTxId?: string | undefined;
  asset?: 'HBAR' | 'USDC' | 'HCS' | undefined;
  /** Optional HTS token ID; must be on the signer's asset whitelist when provided. */
  tokenId?: string | undefined;
  /** Amount in tinybars (for HBAR) or base units (for USDC). */
  amountBaseUnits?: bigint | number | undefined;
  /** Recorded order INR_PER_USD rate used to convert PER_ORDER_MAX_PAISE into USDC base units. */
  inrPerUsd?: string | number | undefined;
  /** Optional order total in paise checked against PER_ORDER_MAX_PAISE. */
  orderAmountPaise?: number | undefined;
  /** Optional order identifier used to enforce Disputed arbiter freeze. */
  orderId?: string | undefined;
  /** Optional escrow state reported by the caller. */
  escrowState?: string | undefined;
  /** Must be true only when settling an explicit Disputed resolution. */
  isDisputeResolution?: boolean | undefined;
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
  usdcTokenId?: string | undefined;
  extraAllowedTokenIds?: readonly string[] | undefined;
  hcsSubmitKey?: string | undefined;
  hcsTopicIds?: readonly string[] | undefined;
  extraAllowedDestinations?: readonly string[] | undefined;
  /** Per-destination HBAR-only caps (in tinybars); destinations listed here reject non-HBAR transfers. */
  destinationHbarCaps?: Record<string, bigint> | undefined;
  /** Optional per-role HBAR spend ceilings (tinybars) overriding `perTxMaxTinybars` for transfers by that role. */
  rolePerTxMaxTinybars?: Partial<Record<SignerRole, bigint>> | undefined;
  perTxMaxTinybars: bigint;
  perTxMaxUsdcUnits: bigint;
  perOrderMaxPaise?: number | undefined;
  perOrderMaxTinybars?: bigint | undefined;
  perOrderMaxUsdcUnits?: bigint | undefined;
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
  private readonly destinationHbarCaps = new Map<string, bigint>();
  private readonly rolePerTxMaxTinybars = new Map<SignerRole, bigint>();
  private readonly usdcTokenId: string;
  private readonly allowedTokenIds = new Set<string>();
  private readonly disputedOrders = new Set<string>();
  private readonly scopedRefundPermits = new Map<string, InternalRefundPermit>();
  private readonly perTxMaxTinybars: bigint;
  private readonly perTxMaxUsdcUnits: bigint;
  private readonly perOrderMaxPaise?: number | undefined;
  private readonly perOrderMaxTinybars: bigint;
  private readonly perOrderMaxUsdcUnits: bigint;
  private readonly maxFeeBps: number;
  private escrowPaused: boolean;
  private readonly onAuditLog?: ((entry: SignerAuditEntry) => void) | undefined;
  private readonly auditLogs: SignerAuditEntry[] = [];

  constructor(config: SignerConfig) {
    this.usdcTokenId = config.usdcTokenId?.trim() || TESTNET_USDC_TOKEN_ID;
    this.allowedTokenIds.add(this.usdcTokenId);
    for (const tokenId of config.extraAllowedTokenIds ?? []) {
      const trimmed = tokenId.trim();
      if (trimmed) this.allowedTokenIds.add(trimmed);
    }
    this.perTxMaxTinybars = config.perTxMaxTinybars;
    this.perTxMaxUsdcUnits = config.perTxMaxUsdcUnits;
    this.perOrderMaxPaise = config.perOrderMaxPaise;
    this.perOrderMaxTinybars = config.perOrderMaxTinybars ?? config.perTxMaxTinybars;
    this.perOrderMaxUsdcUnits = config.perOrderMaxUsdcUnits ?? config.perTxMaxUsdcUnits;
    for (const [roleKey, cap] of Object.entries(config.rolePerTxMaxTinybars ?? {})) {
      this.rolePerTxMaxTinybars.set(roleKey as SignerRole, cap);
    }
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
    if (config.destinationHbarCaps) {
      for (const [dest, maxTinybars] of Object.entries(config.destinationHbarCaps)) {
        this.allowDestinationWithHbarCap(dest, maxTinybars);
      }
    }
  }

  /** Allow-list an external counterparty destination strictly for HBAR transfers up to `maxTinybars`. */
  allowDestinationWithHbarCap(destinationId: string, maxTinybars: bigint): void {
    const trimmed = destinationId.trim();
    if (!trimmed) return;
    if (maxTinybars <= 0n) {
      throw new SignerPolicyError('Per-destination HBAR cap must be positive');
    }
    this.allowedDestinations.add(trimmed);
    this.destinationHbarCaps.set(trimmed, maxTinybars);
  }

  /** Register an active escrow account ID or verified outside destination on the allow-list. */
  allowDestination(destinationId: string): void {
    const trimmed = destinationId.trim();
    if (trimmed) {
      this.allowedDestinations.add(trimmed);
    }
  }

  allowsDestination(destinationId: string): boolean {
    return this.allowedDestinations.has(destinationId.trim());
  }

  getUsdcTokenId(): string {
    return this.usdcTokenId;
  }

  /** Lock or unlock arbiter signatures for a Disputed order (§4.6). */
  setOrderDisputed(orderId: string, disputed: boolean): void {
    const trimmed = orderId.trim();
    if (!trimmed) return;
    if (disputed) {
      this.disputedOrders.add(trimmed);
    } else {
      this.disputedOrders.delete(trimmed);
    }
  }

  isOrderDisputed(orderId: string): boolean {
    return this.disputedOrders.has(orderId.trim());
  }

  private static refundPermitKey(params: {
    orderId: string;
    escrowAccountId: string;
    senderAccountId: string;
    asset: string;
    tokenId?: string | undefined;
    amountBaseUnits: bigint;
  }): string {
    return [
      params.orderId.trim(),
      params.escrowAccountId.trim(),
      params.senderAccountId.trim(),
      params.asset,
      params.tokenId?.trim() ?? '',
      params.amountBaseUnits.toString(),
    ].join('|');
  }

  /**
   * Grant a single-use, strictly scoped refund permit for a Mirror-verified mismatched deposit
   * `(escrowAccountId -> senderAccountId, amountBaseUnits, asset)` on one order.
   * Never adds `senderAccountId` to `allowedDestinations`.
   */
  authorizeScopedRefund(permit: ScopedRefundPermit): void {
    if (
      !permit.orderId.trim() ||
      !permit.escrowAccountId.trim() ||
      !permit.senderAccountId.trim()
    ) {
      throw new SignerPolicyError('Scoped refund requires non-empty orderId, escrow, and sender');
    }
    if (!permit.mirrorTxId.trim()) {
      throw new SignerPolicyError('Scoped refund requires Mirror Node transaction ID');
    }
    if (permit.amountBaseUnits <= 0n) {
      throw new SignerPolicyError('Scoped refund amount must be positive');
    }
    const key = HederaSigner.refundPermitKey(permit);
    this.scopedRefundPermits.set(key, {
      ...permit,
      remainingRoles: new Set(['buyer', 'arbiter']),
    });
  }

  private matchScopedRefundPermit(
    req: SignRequest,
  ): { key: string; role: 'buyer' | 'arbiter' } | null {
    if (
      !req.orderId ||
      !req.escrowAccountId ||
      req.amountBaseUnits === undefined ||
      (req.asset !== 'HBAR' && req.asset !== 'USDC') ||
      (req.role !== 'buyer' && req.role !== 'arbiter') ||
      (req.feeBps ?? 0) !== 0
    ) {
      return null;
    }
    const expectedTxType = req.asset === 'USDC' ? 'token_transfer' : 'crypto_transfer';
    if (req.txType !== expectedTxType) {
      return null;
    }
    const key = HederaSigner.refundPermitKey({
      orderId: req.orderId,
      escrowAccountId: req.escrowAccountId,
      senderAccountId: req.destination,
      asset: req.asset,
      tokenId: req.tokenId,
      amountBaseUnits: BigInt(req.amountBaseUnits),
    });
    const permit = this.scopedRefundPermits.get(key);
    if (!permit || !permit.remainingRoles.has(req.role)) {
      return null;
    }
    if (req.mirrorTxId !== undefined && req.mirrorTxId !== permit.mirrorTxId) {
      return null;
    }
    return { key, role: req.role };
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

    let matchedRefund: { key: string; role: 'buyer' | 'arbiter' } | null = null;
    if (!this.allowedDestinations.has(req.destination)) {
      matchedRefund = this.matchScopedRefundPermit(req);
      if (!matchedRefund) {
        reject(`Destination "${req.destination}" is not on signer allow-list`);
      }
    }

    if (req.asset !== undefined && !ALLOWED_ASSETS.has(req.asset)) {
      reject(`Asset "${req.asset}" is not on signer asset whitelist`);
    }

    if (req.tokenId !== undefined) {
      if (!this.allowedTokenIds.has(req.tokenId)) {
        reject(`Token "${req.tokenId}" is not on signer asset whitelist`);
      }
      if (req.asset === 'HBAR' || req.asset === 'HCS') {
        reject(`tokenId "${req.tokenId}" cannot be combined with asset "${req.asset}"`);
      }
      if (req.asset === 'USDC' && req.tokenId !== this.usdcTokenId) {
        reject(
          `Token "${req.tokenId}" does not match whitelisted USDC token "${this.usdcTokenId}"`,
        );
      }
    }

    if (
      this.escrowPaused &&
      (req.role === 'arbiter' ||
        req.isEscrowOperation === true ||
        req.txType === 'escrow_create' ||
        req.txType === 'token_associate' ||
        req.txType === 'escrow_delete')
    ) {
      reject('Escrow signing refused because ESCROW_PAUSED=true');
    }

    const orderDisputed =
      req.escrowState === 'Disputed' ||
      (req.orderId !== undefined && this.disputedOrders.has(req.orderId));
    if (req.role === 'arbiter' && orderDisputed && req.isDisputeResolution !== true) {
      reject('Arbiter signature refused while order is Disputed');
    }

    if (req.feeBps !== undefined) {
      if (!Number.isSafeInteger(req.feeBps) || req.feeBps < 0 || req.feeBps > this.maxFeeBps) {
        reject(`feeBps ${String(req.feeBps)} exceeds MAX_FEE_BPS (${String(this.maxFeeBps)})`);
      }
    }

    if (req.orderAmountPaise !== undefined) {
      if (!Number.isSafeInteger(req.orderAmountPaise) || req.orderAmountPaise <= 0) {
        reject('orderAmountPaise must be a positive safe integer');
      }
      if (this.perOrderMaxPaise !== undefined && req.orderAmountPaise > this.perOrderMaxPaise) {
        reject(
          `Order amount ${String(req.orderAmountPaise)} paise exceeds PER_ORDER_MAX_PAISE (${String(this.perOrderMaxPaise)})`,
        );
      }
    }

    if (req.amountBaseUnits !== undefined) {
      const amount = BigInt(req.amountBaseUnits);
      if (amount < 0n) {
        reject('Transaction amount cannot be negative');
      }
      if (req.asset === 'USDC') {
        if (amount > this.perTxMaxUsdcUnits) {
          reject(
            `USDC amount ${amount.toString()} exceeds PER_TX_MAX_USDC_UNITS (${this.perTxMaxUsdcUnits.toString()})`,
          );
        }
        if (amount > this.perOrderMaxUsdcUnits) {
          reject(
            `USDC amount ${amount.toString()} exceeds per-order USDC maximum (${this.perOrderMaxUsdcUnits.toString()})`,
          );
        }
        if (this.perOrderMaxPaise !== undefined && !matchedRefund) {
          const requiresOrderUsdcCap =
            req.isEscrowOperation === true &&
            (req.txType === 'escrow_create' || req.txType === 'token_transfer');
          if (requiresOrderUsdcCap && req.inrPerUsd === undefined) {
            reject(
              'Order INR_PER_USD rate is required to check PER_ORDER_MAX_PAISE in USDC base units',
            );
          }
          if (req.inrPerUsd !== undefined) {
            const capUsdcUnits = computePerOrderMaxUsdcUnits(this.perOrderMaxPaise, req.inrPerUsd);
            if (amount > capUsdcUnits) {
              reject(
                `USDC amount ${amount.toString()} exceeds PER_ORDER_MAX_PAISE cap (${capUsdcUnits.toString()} USDC base units at INR_PER_USD=${String(req.inrPerUsd)})`,
              );
            }
          }
        }
      }
      if (req.asset === 'HBAR' || req.asset === undefined) {
        const roleCap =
          req.txType !== 'escrow_create' ? this.rolePerTxMaxTinybars.get(req.role) : undefined;
        const effectiveTxMax =
          roleCap !== undefined && roleCap < this.perTxMaxTinybars
            ? roleCap
            : this.perTxMaxTinybars;
        if (amount > effectiveTxMax) {
          reject(
            `HBAR amount ${amount.toString()} tinybars exceeds PER_TX_MAX_TINYBARS (${effectiveTxMax.toString()}) for role "${req.role}"`,
          );
        }
        if (amount > this.perOrderMaxTinybars) {
          reject(
            `HBAR amount ${amount.toString()} tinybars exceeds per-order HBAR maximum (${this.perOrderMaxTinybars.toString()})`,
          );
        }
      }
    }

    const hbarOnlyCap = this.destinationHbarCaps.get(req.destination);
    if (hbarOnlyCap !== undefined) {
      if (req.asset !== 'HBAR') {
        reject(`Destination "${req.destination}" is allow-listed only for HBAR transfers`);
      }
      if (req.amountBaseUnits === undefined || BigInt(req.amountBaseUnits) > hbarOnlyCap) {
        reject(
          `HBAR transfer to "${req.destination}" exceeds per-call cap (${hbarOnlyCap.toString()} tinybars)`,
        );
      }
    }

    const key = this.keys.get(req.role);
    if (!key) {
      reject(`No key configured for signer role "${req.role}"`);
    }

    if (matchedRefund) {
      const permit = this.scopedRefundPermits.get(matchedRefund.key);
      if (permit) {
        permit.remainingRoles.delete(matchedRefund.role);
        if (permit.remainingRoles.size === 0) {
          this.scopedRefundPermits.delete(matchedRefund.key);
        }
      }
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

  const rawPerOrderMaxPaise = env['PER_ORDER_MAX_PAISE']?.trim();
  const perOrderMaxPaise =
    rawPerOrderMaxPaise && Number.isSafeInteger(Number(rawPerOrderMaxPaise))
      ? Number(rawPerOrderMaxPaise)
      : undefined;

  const shopperPayTo = env['SHOPPER_SERVICE_PAY_TO']?.trim() || SHOPPER_SERVICE_ACCOUNT_ID;

  return new HederaSigner({
    accounts: {
      shop: pair('SHOP_AGENT_ACCOUNT_ID', 'SHOP_AGENT_PRIVATE_KEY'),
      buyer: pair('BUYER_AGENT_ACCOUNT_ID', 'BUYER_AGENT_PRIVATE_KEY'),
      forecast: pair('FORECAST_AGENT_ACCOUNT_ID', 'FORECAST_AGENT_PRIVATE_KEY'),
      market: pair('MARKET_AGENT_ACCOUNT_ID', 'MARKET_AGENT_PRIVATE_KEY'),
      arbiter: pair('ARBITER_ACCOUNT_ID', 'ARBITER_PRIVATE_KEY'),
    },
    treasuryAccountId: env['TREASURY_ACCOUNT_ID']?.trim(),
    usdcTokenId: env['USDC_TOKEN_ID']?.trim() || TESTNET_USDC_TOKEN_ID,
    hcsSubmitKey: env['HCS_SUBMIT_KEY']?.trim(),
    hcsTopicIds: topicIds,
    destinationHbarCaps: {
      [shopperPayTo]: SHOPPER_SERVICE_MAX_TINYBARS,
    },
    perTxMaxTinybars: BigInt(env['PER_TX_MAX_TINYBARS']?.trim() || '1000000000'),
    rolePerTxMaxTinybars: {
      market: BigInt(env['MARKET_PER_TX_MAX_TINYBARS']?.trim() || '200000000'),
    },
    perTxMaxUsdcUnits: BigInt(env['PER_TX_MAX_USDC_UNITS']?.trim() || '50000000'),
    perOrderMaxPaise,
    perOrderMaxTinybars: env['PER_ORDER_MAX_TINYBARS']?.trim()
      ? BigInt(env['PER_ORDER_MAX_TINYBARS'].trim())
      : undefined,
    perOrderMaxUsdcUnits: env['PER_ORDER_MAX_USDC_UNITS']?.trim()
      ? BigInt(env['PER_ORDER_MAX_USDC_UNITS'].trim())
      : undefined,
    maxFeeBps: Number(env['MAX_FEE_BPS']?.trim() || '500'),
    escrowPaused: env['ESCROW_PAUSED']?.trim().toLowerCase() === 'true',
    onAuditLog,
  });
}
