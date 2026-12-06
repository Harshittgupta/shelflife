import {
  AccountCreateTransaction,
  AccountId,
  Hbar,
  KeyList,
  Status,
  TokenAssociateTransaction,
  Transaction,
  TransactionId,
  TransactionReceiptQuery,
  TransferTransaction,
  type Client,
} from '@hiero-ledger/sdk';
import {
  HederaSigner,
  SignerPolicyError,
  TESTNET_USDC_TOKEN_ID,
  toMirrorTransactionId,
  type MirrorNodeClient,
  type MirrorTransaction,
} from '@shelflife/hedera';
import {
  EscrowPolicyViolationError,
  assertValidEscrowTransition,
  type EscrowAsset,
  type EscrowResolutionOutcome,
} from './state-machine.js';
import type {
  EscrowRecord,
  EscrowService,
  EscrowTransitionResult,
  PendingEscrowTxOp,
} from './service.js';

export interface EscrowFeeSplit {
  feeAmount: bigint;
  shopAmount: bigint;
}

export interface EscrowTransferPayout {
  accountId: string;
  amountBaseUnits: bigint;
}

export interface MirrorFundingMatched {
  status: 'matched';
  txId: string;
  senderAccount: string;
  asset: EscrowAsset;
  amountBaseUnits: bigint;
}

export interface MirrorFundingMismatch {
  status: 'underpaid' | 'overpaid' | 'wrong_asset';
  txId: string;
  senderAccount: string;
  observedAsset: string;
  observedTokenId?: string | undefined;
  observedAmountBaseUnits: bigint;
  reason: string;
}

export interface MirrorFundingNone {
  status: 'none';
}

export type MirrorFundingEvaluation =
  MirrorFundingMatched | MirrorFundingMismatch | MirrorFundingNone;

export interface HederaEscrowTransport {
  freezeTransaction<T extends Transaction>(tx: T, payerAccountId: string): Promise<T> | T;
  submitAccountCreate(tx: AccountCreateTransaction): Promise<{
    accountId: string;
    transactionId: string;
    feeChargedTinybars: bigint;
  }>;
  submitTokenAssociate(tx: TokenAssociateTransaction): Promise<{
    transactionId: string;
    feeChargedTinybars: bigint;
  }>;
  submitTransfer(tx: TransferTransaction): Promise<{
    transactionId: string;
  }>;
  fetchAccountTransactions(accountId: string): Promise<MirrorTransaction[]>;
  fetchTransactionById(transactionId: string): Promise<MirrorTransaction[]>;
  fetchTransactionReceipt(transactionId: string): Promise<{ status: string }>;
}

/** Structural subset of `EscrowService` required by `HederaEscrowCoordinator`. */
export type EscrowStore = Pick<
  EscrowService,
  | 'createEscrow'
  | 'markFunded'
  | 'releaseEscrow'
  | 'expireEscrow'
  | 'refundEscrow'
  | 'openDispute'
  | 'resolveDispute'
  | 'logFundingRejectedRefund'
  | 'recordEscrowCreationCost'
  | 'savePendingTransferTx'
  | 'getOrderContext'
  | 'getEscrowWithDeadline'
>;

const DEFAULT_OFFLINE_NODE_ACCOUNT_ID = AccountId.fromString('0.0.3');
export const DEFAULT_MIRROR_POLL_ATTEMPTS = 5;
export const DEFAULT_MIRROR_POLL_INTERVAL_MS = 1500;

/**
 * Return true when a Hedera SDK precheck/receipt error indicates `DUPLICATE_TRANSACTION`
 * (meaning this exact TransactionId was already submitted or reached consensus).
 */
export function isDuplicateTransactionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return typeof err === 'string' && err.includes('DUPLICATE_TRANSACTION');
  }
  const maybeStatus = (err as { status?: unknown }).status;
  if (maybeStatus === Status.DuplicateTransaction) return true;
  if (maybeStatus && typeof maybeStatus === 'object') {
    const code = (maybeStatus as { _code?: unknown })._code;
    if (code === Status.DuplicateTransaction._code) return true;
  }
  if (typeof maybeStatus === 'string' && maybeStatus.includes('DUPLICATE_TRANSACTION')) {
    return true;
  }
  const message = (err as { message?: unknown }).message;
  return typeof message === 'string' && message.includes('DUPLICATE_TRANSACTION');
}

/**
 * Poll Mirror Node across a bounded window before concluding a pending TransactionId is absent,
 * tolerating Mirror Node indexing lag after network submit or process crash.
 */
export async function pollMirrorTransactionUntilSettled(input: {
  fetchTransactionById: (txId: string) => Promise<MirrorTransaction[]>;
  transactionId: string;
  maxAttempts?: number | undefined;
  pollIntervalMs?: number | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
}): Promise<'settled' | 'failed' | 'absent'> {
  const maxAttempts = Math.max(1, input.maxAttempts ?? DEFAULT_MIRROR_POLL_ATTEMPTS);
  const pollIntervalMs = Math.max(0, input.pollIntervalMs ?? DEFAULT_MIRROR_POLL_INTERVAL_MS);
  const sleep =
    input.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));
  const mirrorId = toMirrorTransactionId(input.transactionId);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const records = await input.fetchTransactionById(mirrorId);
    if (records.some((tx) => tx.result === 'SUCCESS')) {
      return 'settled';
    }
    if (records.length > 0) {
      return 'failed';
    }
    if (attempt < maxAttempts && pollIntervalMs > 0) {
      await sleep(pollIntervalMs);
    }
  }
  return 'absent';
}

/** Freeze a Hedera transaction locally without network access (useful with deterministic node `0.0.3`). */
export function freezeTransactionLocally<T extends Transaction>(
  tx: T,
  payerAccountId: string,
  nodeAccountId: AccountId = DEFAULT_OFFLINE_NODE_ACCOUNT_ID,
): T {
  return tx
    .setNodeAccountIds([nodeAccountId])
    .setTransactionId(TransactionId.generate(AccountId.fromString(payerAccountId)))
    .freeze();
}

/**
 * Compute integer floor fee split (`fee = floor(amount * feeBps / 10000)`, `shop = amount - fee`).
 * Invariant: `shopAmount + feeAmount === amountBaseUnits` always.
 */
export function computeEscrowFeeSplit(amountBaseUnits: bigint, feeBps: number): EscrowFeeSplit {
  if (amountBaseUnits <= 0n) {
    throw new EscrowPolicyViolationError('amountBaseUnits must be positive');
  }
  if (!Number.isSafeInteger(feeBps) || feeBps < 0 || feeBps > 10_000) {
    throw new EscrowPolicyViolationError(
      `feeBps must be a safe integer in [0, 10000] (got ${String(feeBps)})`,
    );
  }
  const feeAmount = (amountBaseUnits * BigInt(feeBps)) / 10_000n;
  const shopAmount = amountBaseUnits - feeAmount;
  return { feeAmount, shopAmount };
}

/**
 * Build a 2-of-3 threshold-key `AccountCreateTransaction` (`shop`, `buyer`, `arbiter`)
 * with `maxAutomaticTokenAssociations = 0` so unassociated tokens can never be received.
 */
export function buildCreateEscrowTransaction(input: {
  signer: HederaSigner;
  initialBalanceTinybars?: bigint | undefined;
  maxAutomaticTokenAssociations?: number | undefined;
}): AccountCreateTransaction {
  const maxAssociations = input.maxAutomaticTokenAssociations ?? 0;
  if (maxAssociations !== 0) {
    throw new EscrowPolicyViolationError(
      `Escrow accounts must set maxAutomaticTokenAssociations=0 (got ${String(maxAssociations)})`,
    );
  }
  const thresholdKey = new KeyList(
    [
      input.signer.getPublicKey('shop'),
      input.signer.getPublicKey('buyer'),
      input.signer.getPublicKey('arbiter'),
    ],
    2,
  );

  const tx = new AccountCreateTransaction()
    .setKeyWithoutAlias(thresholdKey)
    .setMaxAutomaticTokenAssociations(0);

  if (input.initialBalanceTinybars !== undefined && input.initialBalanceTinybars > 0n) {
    tx.setInitialBalance(Hbar.fromTinybars(input.initialBalanceTinybars.toString()));
  }
  return tx;
}

/**
 * Build an explicit `TokenAssociateTransaction` associating only testnet USDC (`0.0.429274`).
 * Requires signatures from the associated 2-of-3 escrow key (`shop` + `arbiter`) and fee payer (`market`).
 */
export function buildTokenAssociateTransaction(input: {
  escrowAccountId: string;
  tokenIds?: readonly string[] | undefined;
}): TokenAssociateTransaction {
  const tokenIds = input.tokenIds?.length ? [...input.tokenIds] : [TESTNET_USDC_TOKEN_ID];
  if (!input.escrowAccountId.trim()) {
    throw new EscrowPolicyViolationError(
      'escrowAccountId is required for TokenAssociateTransaction',
    );
  }
  return new TokenAssociateTransaction().setAccountId(input.escrowAccountId).setTokenIds(tokenIds);
}

/**
 * Build ONE atomic Hedera `TransferTransaction` debiting `escrowAccountId` for the sum of `payouts`
 * and crediting each payout recipient in integer units (`USDC` base units or `HBAR` tinybars).
 */
export function buildEscrowTransferTransaction(input: {
  escrowAccountId: string;
  asset: EscrowAsset;
  tokenId?: string | undefined;
  payouts: readonly EscrowTransferPayout[];
}): TransferTransaction {
  if (input.payouts.length === 0) {
    throw new EscrowPolicyViolationError('At least one payout is required for an escrow transfer');
  }

  let totalDebit = 0n;
  for (const payout of input.payouts) {
    if (!payout.accountId.trim()) {
      throw new EscrowPolicyViolationError('Payout accountId cannot be empty');
    }
    if (payout.amountBaseUnits <= 0n) {
      throw new EscrowPolicyViolationError('Each payout amountBaseUnits must be positive');
    }
    totalDebit += payout.amountBaseUnits;
  }

  const tx = new TransferTransaction();
  if (input.asset === 'USDC') {
    const tokenId = input.tokenId?.trim() || TESTNET_USDC_TOKEN_ID;
    tx.addTokenTransfer(tokenId, input.escrowAccountId, -totalDebit);
    for (const payout of input.payouts) {
      tx.addTokenTransfer(tokenId, payout.accountId, payout.amountBaseUnits);
    }
    return tx;
  }

  tx.addHbarTransfer(input.escrowAccountId, Hbar.fromTinybars((-totalDebit).toString()));
  for (const payout of input.payouts) {
    tx.addHbarTransfer(payout.accountId, Hbar.fromTinybars(payout.amountBaseUnits.toString()));
  }
  return tx;
}

function findTokenSender(
  tokenTransfers: NonNullable<MirrorTransaction['token_transfers']>,
  tokenId: string,
  escrowAccountId: string,
): string {
  const sender = tokenTransfers
    .filter((t) => t.token_id === tokenId && t.account !== escrowAccountId && t.amount < 0)
    .sort((a, b) => a.amount - b.amount)[0];
  return sender?.account ?? 'unknown';
}

function findHbarSender(
  transfers: NonNullable<MirrorTransaction['transfers']>,
  escrowAccountId: string,
): string {
  const sender = transfers
    .filter((t) => t.account !== escrowAccountId && t.amount < 0)
    .sort((a, b) => a.amount - b.amount)[0];
  return sender?.account ?? 'unknown';
}

/**
 * Inspect Mirror Node transactions for `escrowAccountId` and classify funding against exact asset & amount.
 * Account-creation transactions (`CRYPTOCREATEACCOUNT`) are ignored for transfer matching.
 */
export function evaluateMirrorFunding(input: {
  transactions: readonly MirrorTransaction[];
  escrowAccountId: string;
  expectedAsset: EscrowAsset;
  expectedAmountBaseUnits: bigint;
  usdcTokenId?: string | undefined;
}): MirrorFundingEvaluation {
  const expectedTokenId = input.usdcTokenId?.trim() || TESTNET_USDC_TOKEN_ID;

  for (const tx of input.transactions) {
    if (tx.result !== 'SUCCESS' || tx.name === 'CRYPTOCREATEACCOUNT') {
      continue;
    }

    const tokenTransfers = tx.token_transfers ?? [];
    const incomingTokens = tokenTransfers.filter(
      (t) => t.account === input.escrowAccountId && t.amount > 0,
    );
    const firstToken = incomingTokens[0];
    if (firstToken) {
      const amount = BigInt(firstToken.amount);
      const senderAccount = findTokenSender(
        tokenTransfers,
        firstToken.token_id,
        input.escrowAccountId,
      );

      if (input.expectedAsset !== 'USDC' || firstToken.token_id !== expectedTokenId) {
        return {
          status: 'wrong_asset',
          txId: tx.transaction_id,
          senderAccount,
          observedAsset: 'USDC',
          observedTokenId: firstToken.token_id,
          observedAmountBaseUnits: amount,
          reason: `Expected ${input.expectedAsset}${input.expectedAsset === 'USDC' ? ` (${expectedTokenId})` : ''}, received token ${firstToken.token_id}`,
        };
      }

      if (amount < input.expectedAmountBaseUnits) {
        return {
          status: 'underpaid',
          txId: tx.transaction_id,
          senderAccount,
          observedAsset: 'USDC',
          observedTokenId: expectedTokenId,
          observedAmountBaseUnits: amount,
          reason: `Underpaid: expected ${input.expectedAmountBaseUnits.toString()}, received ${amount.toString()}`,
        };
      }

      if (amount > input.expectedAmountBaseUnits) {
        return {
          status: 'overpaid',
          txId: tx.transaction_id,
          senderAccount,
          observedAsset: 'USDC',
          observedTokenId: expectedTokenId,
          observedAmountBaseUnits: amount,
          reason: `Overpaid: expected ${input.expectedAmountBaseUnits.toString()}, received ${amount.toString()}`,
        };
      }

      return {
        status: 'matched',
        txId: tx.transaction_id,
        senderAccount,
        asset: 'USDC',
        amountBaseUnits: amount,
      };
    }

    const hbarTransfers = tx.transfers ?? [];
    const incomingHbar = hbarTransfers.find(
      (t) => t.account === input.escrowAccountId && t.amount > 0,
    );
    if (incomingHbar) {
      const amount = BigInt(incomingHbar.amount);
      const senderAccount = findHbarSender(hbarTransfers, input.escrowAccountId);

      if (input.expectedAsset !== 'HBAR') {
        return {
          status: 'wrong_asset',
          txId: tx.transaction_id,
          senderAccount,
          observedAsset: 'HBAR',
          observedAmountBaseUnits: amount,
          reason: `Expected ${input.expectedAsset} (${expectedTokenId}), received HBAR`,
        };
      }

      if (amount < input.expectedAmountBaseUnits) {
        return {
          status: 'underpaid',
          txId: tx.transaction_id,
          senderAccount,
          observedAsset: 'HBAR',
          observedAmountBaseUnits: amount,
          reason: `Underpaid: expected ${input.expectedAmountBaseUnits.toString()}, received ${amount.toString()}`,
        };
      }

      if (amount > input.expectedAmountBaseUnits) {
        return {
          status: 'overpaid',
          txId: tx.transaction_id,
          senderAccount,
          observedAsset: 'HBAR',
          observedAmountBaseUnits: amount,
          reason: `Overpaid: expected ${input.expectedAmountBaseUnits.toString()}, received ${amount.toString()}`,
        };
      }

      return {
        status: 'matched',
        txId: tx.transaction_id,
        senderAccount,
        asset: 'HBAR',
        amountBaseUnits: amount,
      };
    }
  }

  return { status: 'none' };
}

/** Create a live Hedera SDK transport backed by `@hiero-ledger/sdk` `Client` + `MirrorNodeClient`. */
export function createSdkEscrowTransport(
  client: Client,
  mirrorNode: MirrorNodeClient,
): HederaEscrowTransport {
  return {
    freezeTransaction<T extends Transaction>(tx: T, payerAccountId: string): T {
      return tx
        .setTransactionId(TransactionId.generate(AccountId.fromString(payerAccountId)))
        .freezeWith(client);
    },
    async submitAccountCreate(tx: AccountCreateTransaction) {
      const response = await tx.execute(client);
      const record = await response.getRecord(client);
      const accountId = record.receipt.accountId?.toString();
      if (!accountId) {
        throw new Error('AccountCreateTransaction receipt missing accountId');
      }
      return {
        accountId,
        transactionId: response.transactionId.toString(),
        feeChargedTinybars: BigInt(record.transactionFee.toTinybars().toString()),
      };
    },
    async submitTokenAssociate(tx: TokenAssociateTransaction) {
      const response = await tx.execute(client);
      const record = await response.getRecord(client);
      return {
        transactionId: response.transactionId.toString(),
        feeChargedTinybars: BigInt(record.transactionFee.toTinybars().toString()),
      };
    },
    async submitTransfer(tx: TransferTransaction) {
      const response = await tx.execute(client);
      await response.getReceipt(client);
      return { transactionId: response.transactionId.toString() };
    },
    fetchAccountTransactions(accountId: string) {
      return mirrorNode.fetchAccountTransactions(accountId, { order: 'desc' });
    },
    fetchTransactionById(transactionId: string) {
      return mirrorNode.fetchTransactionById(transactionId);
    },
    async fetchTransactionReceipt(transactionId: string) {
      const receipt = await new TransactionReceiptQuery()
        .setTransactionId(transactionId)
        .execute(client);
      return { status: receipt.status.toString() };
    },
  };
}

/**
 * Coordinates Postgres escrow transitions with Hedera SDK threshold-key accounts,
 * Mirror Node funding verification, atomic payout/refund transfers, and `HederaSigner` guardrails (§4.6, §4.7).
 */
export class HederaEscrowCoordinator {
  private readonly escrowService: EscrowStore;
  private readonly signer: HederaSigner;
  private readonly transport: HederaEscrowTransport;
  private readonly mirrorPollAttempts: number;
  private readonly mirrorPollIntervalMs: number;
  private readonly sleep?: ((ms: number) => Promise<void>) | undefined;

  constructor(deps: {
    escrowService: EscrowStore;
    signer: HederaSigner;
    transport: HederaEscrowTransport;
    mirrorPollAttempts?: number | undefined;
    mirrorPollIntervalMs?: number | undefined;
    sleep?: ((ms: number) => Promise<void>) | undefined;
  }) {
    this.escrowService = deps.escrowService;
    this.signer = deps.signer;
    this.transport = deps.transport;
    this.mirrorPollAttempts = deps.mirrorPollAttempts ?? DEFAULT_MIRROR_POLL_ATTEMPTS;
    this.mirrorPollIntervalMs = deps.mirrorPollIntervalMs ?? DEFAULT_MIRROR_POLL_INTERVAL_MS;
    this.sleep = deps.sleep;
  }

  private requireAccountId(role: 'shop' | 'buyer' | 'market' | 'arbiter'): string {
    const id = this.signer.getAccountId(role);
    if (!id) {
      throw new SignerPolicyError(`No Hedera account ID configured for role "${role}"`);
    }
    return id;
  }

  /**
   * Create a 2-of-3 escrow account with `maxAutomaticTokenAssociations = 0` paid by
   * `MARKET_AGENT_ACCOUNT_ID`, explicitly associate USDC `0.0.429274` (`TokenAssociateTransaction`
   * signed by `market` + `shop` + `arbiter`), insert `Created` DB row, and log combined creation costs.
   */
  async createOrderEscrowAccount(input: {
    orderId: string;
    asset: EscrowAsset;
    amountBaseUnits: bigint;
    idempotencyKey: string;
    buyerAccount?: string | undefined;
    isInternalDemoOrder?: boolean | undefined;
    inrPerUsd?: string | number | undefined;
    orderAmountPaise?: number | undefined;
    initialBalanceTinybars?: bigint | undefined;
    maxAutomaticTokenAssociations?: number | undefined;
  }): Promise<{
    escrow: EscrowRecord;
    createTxId: string;
    associateTxId: string;
    feeChargedTinybars: bigint;
  }> {
    const marketAccountId = this.requireAccountId('market');
    const orderContext = await this.escrowService.getOrderContext(input.orderId);
    const inrPerUsd = input.inrPerUsd ?? orderContext?.inrPerUsd ?? undefined;

    const rawCreateTx = buildCreateEscrowTransaction({
      signer: this.signer,
      initialBalanceTinybars: input.initialBalanceTinybars,
      maxAutomaticTokenAssociations: input.maxAutomaticTokenAssociations,
    });
    const frozenCreateTx = await this.transport.freezeTransaction(rawCreateTx, marketAccountId);
    const signedCreateTx = await this.signer.authorizeAndSignTransaction(
      {
        requestingService: 'escrow-coordinator',
        reason: `create_escrow_account:${input.orderId}`,
        role: 'market',
        txType: 'escrow_create',
        destination: marketAccountId,
        asset: input.asset,
        tokenId: input.asset === 'USDC' ? this.signer.getUsdcTokenId() : undefined,
        amountBaseUnits: input.amountBaseUnits,
        inrPerUsd,
        orderAmountPaise: input.orderAmountPaise,
        orderId: input.orderId,
        isEscrowOperation: true,
      },
      frozenCreateTx,
    );

    const createdAccount = await this.transport.submitAccountCreate(signedCreateTx);
    this.signer.allowDestination(createdAccount.accountId);

    const usdcTokenId = this.signer.getUsdcTokenId();
    const rawAssocTx = buildTokenAssociateTransaction({
      escrowAccountId: createdAccount.accountId,
      tokenIds: [usdcTokenId],
    });
    const frozenAssocTx = await this.transport.freezeTransaction(rawAssocTx, marketAccountId);
    let signedAssocTx = frozenAssocTx;
    for (const role of ['market', 'shop', 'arbiter'] as const) {
      signedAssocTx = await this.signer.authorizeAndSignTransaction(
        {
          requestingService: 'escrow-coordinator',
          reason: `associate_usdc:${input.orderId}`,
          role,
          txType: 'token_associate',
          destination: createdAccount.accountId,
          asset: 'USDC',
          tokenId: usdcTokenId,
          orderId: input.orderId,
          isEscrowOperation: true,
        },
        signedAssocTx,
      );
    }
    const associated = await this.transport.submitTokenAssociate(signedAssocTx);
    const totalFeeTinybars = createdAccount.feeChargedTinybars + associated.feeChargedTinybars;

    const created = await this.escrowService.createEscrow({
      orderId: input.orderId,
      hederaAccount: createdAccount.accountId,
      asset: input.asset,
      amountBaseUnits: input.amountBaseUnits,
      idempotencyKey: input.idempotencyKey,
    });

    await this.escrowService.recordEscrowCreationCost({
      escrowId: created.escrow.id,
      idempotencyKey: `${input.idempotencyKey}:cost`,
      payerAccount: marketAccountId,
      costTinybars: totalFeeTinybars,
      txRef: `${createdAccount.transactionId},${associated.transactionId}`,
      buyerAccount: input.buyerAccount ?? orderContext?.buyerAccount ?? undefined,
      isInternalDemoOrder:
        input.isInternalDemoOrder ?? orderContext?.isInternalDemoBuyer ?? undefined,
    });

    return {
      escrow: created.escrow,
      createTxId: createdAccount.transactionId,
      associateTxId: associated.transactionId,
      feeChargedTinybars: totalFeeTinybars,
    };
  }

  /** Transition escrow to `Disputed` and lock the arbiter signer against normal signatures. */
  async openDispute(input: {
    escrowId: string;
    idempotencyKey: string;
    reason: string;
    evidenceRef?: string | undefined;
  }): Promise<EscrowTransitionResult> {
    const res = await this.escrowService.openDispute(input);
    this.signer.setOrderDisputed(res.escrow.orderId, true);
    return res;
  }

  /**
   * Verify on Mirror Node that exact asset & amount arrived before marking `Funded`.
   * Underpaid, overpaid, or wrong-asset deposits stay un-funded (`Created`), refund to sender
   * (`buyer + arbiter`), and log to the transactional outbox.
   */
  async verifyEscrowFunding(input: { escrowId: string; idempotencyKey: string }): Promise<
    | { outcome: 'pending'; escrow: EscrowRecord }
    | { outcome: 'funded'; escrow: EscrowRecord; txId: string }
    | {
        outcome: 'rejected_refunded';
        escrow: EscrowRecord;
        reason: string;
        refundTxId: string;
      }
  > {
    const found = await this.escrowService.getEscrowWithDeadline(input.escrowId);
    if (!found) {
      throw new EscrowPolicyViolationError(`Escrow ${input.escrowId} not found`);
    }
    const { escrow } = found;
    if (escrow.state !== 'Created') {
      assertValidEscrowTransition(escrow.state, 'Funded');
    }

    const txs = await this.transport.fetchAccountTransactions(escrow.hederaAccount);
    const evaluation = evaluateMirrorFunding({
      transactions: txs,
      escrowAccountId: escrow.hederaAccount,
      expectedAsset: escrow.asset,
      expectedAmountBaseUnits: BigInt(escrow.amount),
      usdcTokenId: this.signer.getUsdcTokenId(),
    });

    if (evaluation.status === 'none') {
      return { outcome: 'pending', escrow };
    }

    if (evaluation.status === 'matched') {
      const funded = await this.escrowService.markFunded({
        escrowId: escrow.id,
        idempotencyKey: input.idempotencyKey,
        fundingTxHash: evaluation.txId,
      });
      return { outcome: 'funded', escrow: funded.escrow, txId: evaluation.txId };
    }

    const observedAsset = evaluation.observedAsset as EscrowAsset;
    if (evaluation.senderAccount === 'unknown') {
      throw new EscrowPolicyViolationError(
        `Cannot refund Mirror tx ${evaluation.txId}: sender account unknown`,
      );
    }
    this.signer.authorizeScopedRefund({
      orderId: escrow.orderId,
      escrowAccountId: escrow.hederaAccount,
      senderAccountId: evaluation.senderAccount,
      asset: observedAsset,
      tokenId: evaluation.observedTokenId,
      amountBaseUnits: evaluation.observedAmountBaseUnits,
      mirrorTxId: evaluation.txId,
    });

    const { transactionId: refundTxId } = await this.signAndSubmitTransfer({
      escrow,
      roles: ['buyer', 'arbiter'],
      destination: evaluation.senderAccount,
      mirrorTxId: evaluation.txId,
      asset: observedAsset,
      tokenId: evaluation.observedTokenId,
      totalAmountBaseUnits: evaluation.observedAmountBaseUnits,
      feeBps: 0,
      inrPerUsd: found.inrPerUsd ?? undefined,
      isDisputeResolution: false,
      reason: `refund_mismatched_funding:${evaluation.status}`,
      payouts: [
        {
          accountId: evaluation.senderAccount,
          amountBaseUnits: evaluation.observedAmountBaseUnits,
        },
      ],
    });

    const logged = await this.escrowService.logFundingRejectedRefund({
      escrowId: escrow.id,
      idempotencyKey: input.idempotencyKey,
      reason: evaluation.reason,
      senderAccount: evaluation.senderAccount,
      observedAsset: evaluation.observedTokenId ?? evaluation.observedAsset,
      observedAmount: evaluation.observedAmountBaseUnits.toString(),
      refundTxRef: refundTxId,
    });

    return {
      outcome: 'rejected_refunded',
      escrow: logged.escrow,
      reason: evaluation.reason,
      refundTxId,
    };
  }

  /**
   * Release escrowed funds on `Confirmed` via ONE atomic `TransferTransaction`
   * (`shop = amount - fee`, `market = fee`), signed by `shop + arbiter`.
   */
  async executeEscrowRelease(input: {
    escrowId: string;
    feeBps: number;
    idempotencyKey: string;
    orderAmountPaise?: number | undefined;
    buyerAccount?: string | undefined;
    isInternalDemoOrder?: boolean | undefined;
  }): Promise<{ escrow: EscrowRecord; txId: string; feeAmount: bigint; shopAmount: bigint }> {
    const found = await this.escrowService.getEscrowWithDeadline(input.escrowId);
    if (!found) {
      throw new EscrowPolicyViolationError(`Escrow ${input.escrowId} not found`);
    }
    const { escrow } = found;
    const orderContext = await this.escrowService.getOrderContext(escrow.orderId);
    const shopAccountId = this.requireAccountId('shop');
    const marketAccountId = this.requireAccountId('market');
    if (escrow.state === 'Disputed') {
      this.rejectArbiterWhileDisputed(
        escrow,
        shopAccountId,
        'release_blocked_while_disputed',
        input.feeBps,
      );
    }
    assertValidEscrowTransition(escrow.state, 'Released');

    const totalAmount = BigInt(escrow.amount);
    const { feeAmount, shopAmount } = computeEscrowFeeSplit(totalAmount, input.feeBps);

    const payouts: EscrowTransferPayout[] = [
      { accountId: shopAccountId, amountBaseUnits: shopAmount },
    ];
    if (feeAmount > 0n) {
      payouts.push({ accountId: marketAccountId, amountBaseUnits: feeAmount });
    }

    const { transactionId } = await this.signAndSubmitTransfer({
      escrow,
      pendingOp: 'release',
      roles: ['shop', 'arbiter'],
      destination: shopAccountId,
      asset: escrow.asset,
      tokenId: escrow.asset === 'USDC' ? this.signer.getUsdcTokenId() : undefined,
      totalAmountBaseUnits: totalAmount,
      feeBps: input.feeBps,
      inrPerUsd: found.inrPerUsd ?? undefined,
      orderAmountPaise: input.orderAmountPaise,
      isDisputeResolution: false,
      reason: `escrow_release:${escrow.orderId}`,
      payouts,
    });

    const released = await this.escrowService.releaseEscrow({
      escrowId: escrow.id,
      idempotencyKey: input.idempotencyKey,
      feeBaseUnits: feeAmount,
      releaseTxHash: transactionId,
      buyerAccount: input.buyerAccount ?? orderContext?.buyerAccount ?? undefined,
      isInternalDemoOrder:
        input.isInternalDemoOrder ?? orderContext?.isInternalDemoBuyer ?? undefined,
    });

    return {
      escrow: released.escrow,
      txId: transactionId,
      feeAmount,
      shopAmount,
    };
  }

  /**
   * Expire and refund after deadline (`nowMs >= deadlineMs`).
   * If expired from `Created` with zero funds received on Mirror Node, closes without any transfer.
   * Otherwise transfers full escrowed amount to `buyer` signed by `buyer + arbiter`.
   */
  async executeEscrowRefund(input: {
    escrowId: string;
    idempotencyKey: string;
    nowMs?: number | undefined;
    orderAmountPaise?: number | undefined;
  }): Promise<{ escrow: EscrowRecord; transferExecuted: boolean; txId: string | null }> {
    const found = await this.escrowService.getEscrowWithDeadline(input.escrowId);
    if (!found) {
      throw new EscrowPolicyViolationError(`Escrow ${input.escrowId} not found`);
    }
    const { escrow, deadlineMs } = found;
    const nowMs = input.nowMs ?? Date.now();
    const buyerAccountId = this.requireAccountId('buyer');

    if (escrow.state === 'Disputed') {
      this.rejectArbiterWhileDisputed(escrow, buyerAccountId, 'refund_blocked_while_disputed', 0);
    }

    if (escrow.state !== 'Expired') {
      assertValidEscrowTransition(escrow.state, 'Expired', { nowMs, deadlineMs });
    } else {
      assertValidEscrowTransition('Expired', 'Refunded', { nowMs, deadlineMs });
    }

    if (escrow.state === 'Created') {
      const txs = await this.transport.fetchAccountTransactions(escrow.hederaAccount);
      const funding = evaluateMirrorFunding({
        transactions: txs,
        escrowAccountId: escrow.hederaAccount,
        expectedAsset: escrow.asset,
        expectedAmountBaseUnits: BigInt(escrow.amount),
        usdcTokenId: this.signer.getUsdcTokenId(),
      });
      if (funding.status === 'none') {
        await this.escrowService.expireEscrow({
          escrowId: escrow.id,
          idempotencyKey: `${input.idempotencyKey}:expire`,
          nowMs,
        });
        const closed = await this.escrowService.refundEscrow({
          escrowId: escrow.id,
          idempotencyKey: `${input.idempotencyKey}:close`,
          nowMs,
          transferExecuted: false,
          reason: 'expired_without_funds',
        });
        return { escrow: closed.escrow, transferExecuted: false, txId: null };
      }
    }

    const totalAmount = BigInt(escrow.amount);
    const { transactionId } = await this.signAndSubmitTransfer({
      escrow,
      pendingOp: 'refund',
      roles: ['buyer', 'arbiter'],
      destination: buyerAccountId,
      asset: escrow.asset,
      tokenId: escrow.asset === 'USDC' ? this.signer.getUsdcTokenId() : undefined,
      totalAmountBaseUnits: totalAmount,
      feeBps: 0,
      inrPerUsd: found.inrPerUsd ?? undefined,
      orderAmountPaise: input.orderAmountPaise,
      isDisputeResolution: false,
      reason: `escrow_refund:${escrow.orderId}`,
      payouts: [{ accountId: buyerAccountId, amountBaseUnits: totalAmount }],
    });

    if (escrow.state !== 'Expired') {
      await this.escrowService.expireEscrow({
        escrowId: escrow.id,
        idempotencyKey: `${input.idempotencyKey}:expire`,
        nowMs,
      });
    }
    const refunded = await this.escrowService.refundEscrow({
      escrowId: escrow.id,
      idempotencyKey: `${input.idempotencyKey}:refund`,
      nowMs,
      refundTxHash: transactionId,
      transferExecuted: true,
    });

    return { escrow: refunded.escrow, transferExecuted: true, txId: transactionId };
  }

  /**
   * Resolve a `Disputed` escrow with mandatory settlement outcome (`released_to_shop` or
   * `refunded_to_buyer`): moves funds via atomic `TransferTransaction` before entering `Resolved`.
   */
  async executeDisputeResolution(input: {
    escrowId: string;
    outcome: EscrowResolutionOutcome;
    resolvedBy: string;
    feeBps: number;
    idempotencyKey: string;
    orderAmountPaise?: number | undefined;
  }): Promise<{ escrow: EscrowRecord; txId: string; feeAmount: bigint }> {
    const found = await this.escrowService.getEscrowWithDeadline(input.escrowId);
    if (!found) {
      throw new EscrowPolicyViolationError(`Escrow ${input.escrowId} not found`);
    }
    const { escrow } = found;
    assertValidEscrowTransition(escrow.state, 'Resolved');

    const totalAmount = BigInt(escrow.amount);
    let feeAmount = 0n;
    let txId: string;

    if (input.outcome === 'released_to_shop') {
      const split = computeEscrowFeeSplit(totalAmount, input.feeBps);
      feeAmount = split.feeAmount;
      const shopAccountId = this.requireAccountId('shop');
      const marketAccountId = this.requireAccountId('market');
      const payouts: EscrowTransferPayout[] = [
        { accountId: shopAccountId, amountBaseUnits: split.shopAmount },
      ];
      if (feeAmount > 0n) {
        payouts.push({ accountId: marketAccountId, amountBaseUnits: feeAmount });
      }
      const res = await this.signAndSubmitTransfer({
        escrow,
        pendingOp: 'resolve_released_to_shop',
        roles: ['shop', 'arbiter'],
        destination: shopAccountId,
        asset: escrow.asset,
        tokenId: escrow.asset === 'USDC' ? this.signer.getUsdcTokenId() : undefined,
        totalAmountBaseUnits: totalAmount,
        feeBps: input.feeBps,
        inrPerUsd: found.inrPerUsd ?? undefined,
        orderAmountPaise: input.orderAmountPaise,
        isDisputeResolution: true,
        reason: `dispute_resolve_release:${escrow.orderId}`,
        payouts,
      });
      txId = res.transactionId;
    } else {
      const buyerAccountId = this.requireAccountId('buyer');
      const res = await this.signAndSubmitTransfer({
        escrow,
        pendingOp: 'resolve_refunded_to_buyer',
        roles: ['buyer', 'arbiter'],
        destination: buyerAccountId,
        asset: escrow.asset,
        tokenId: escrow.asset === 'USDC' ? this.signer.getUsdcTokenId() : undefined,
        totalAmountBaseUnits: totalAmount,
        feeBps: 0,
        inrPerUsd: found.inrPerUsd ?? undefined,
        orderAmountPaise: input.orderAmountPaise,
        isDisputeResolution: true,
        reason: `dispute_resolve_refund:${escrow.orderId}`,
        payouts: [{ accountId: buyerAccountId, amountBaseUnits: totalAmount }],
      });
      txId = res.transactionId;
    }

    this.signer.setOrderDisputed(escrow.orderId, false);
    const resolved = await this.escrowService.resolveDispute({
      escrowId: escrow.id,
      outcome: input.outcome,
      resolvedBy: input.resolvedBy,
      txRef: txId,
      feeBaseUnits: feeAmount,
      idempotencyKey: input.idempotencyKey,
    });

    return { escrow: resolved.escrow, txId, feeAmount };
  }

  private rejectArbiterWhileDisputed(
    escrow: Pick<EscrowRecord, 'orderId' | 'asset' | 'amount' | 'state'>,
    destination: string,
    reason: string,
    feeBps: number,
  ): never {
    this.signer.authorize({
      requestingService: 'escrow-coordinator',
      reason,
      role: 'arbiter',
      txType: escrow.asset === 'USDC' ? 'token_transfer' : 'crypto_transfer',
      destination,
      asset: escrow.asset,
      tokenId: escrow.asset === 'USDC' ? this.signer.getUsdcTokenId() : undefined,
      amountBaseUnits: BigInt(escrow.amount),
      feeBps,
      orderId: escrow.orderId,
      escrowState: escrow.state,
      isEscrowOperation: true,
    });
    throw new EscrowPolicyViolationError('Arbiter signature refused while order is Disputed');
  }

  private async submitTransferWithDuplicateRecovery(
    tx: TransferTransaction,
    txId: string,
  ): Promise<{ transactionId: string }> {
    try {
      return await this.transport.submitTransfer(tx);
    } catch (err) {
      if (!isDuplicateTransactionError(err)) {
        throw err;
      }
      // DUPLICATE_TRANSACTION means this TransactionId already reached consensus/node memory;
      // fetch its receipt (or fall back to Mirror Node polling) instead of failing or building a new tx.
      const receipt = await this.transport.fetchTransactionReceipt(txId);
      if (receipt.status === 'SUCCESS') {
        return { transactionId: txId };
      }
      const mirrorStatus = await pollMirrorTransactionUntilSettled({
        fetchTransactionById: (id) => this.transport.fetchTransactionById(id),
        transactionId: txId,
        maxAttempts: this.mirrorPollAttempts,
        pollIntervalMs: this.mirrorPollIntervalMs,
        sleep: this.sleep,
      });
      if (mirrorStatus === 'settled') {
        return { transactionId: txId };
      }
      throw new EscrowPolicyViolationError(
        `Duplicate transaction ${txId} did not settle cleanly (receipt=${receipt.status})`,
      );
    }
  }

  private async signAndSubmitTransfer(params: {
    escrow: Pick<
      EscrowRecord,
      | 'id'
      | 'orderId'
      | 'hederaAccount'
      | 'state'
      | 'pendingTxId'
      | 'pendingTxOp'
      | 'pendingTxBytes'
    >;
    pendingOp?: PendingEscrowTxOp | undefined;
    roles: readonly ['shop' | 'buyer', 'arbiter'];
    destination: string;
    mirrorTxId?: string | undefined;
    asset: EscrowAsset;
    tokenId: string | undefined;
    totalAmountBaseUnits: bigint;
    feeBps: number;
    buyerAccount?: string | undefined;
    isInternalDemoOrder?: boolean | undefined;
    inrPerUsd?: string | number | undefined;
    orderAmountPaise?: number | undefined;
    isDisputeResolution: boolean;
    reason: string;
    payouts: readonly EscrowTransferPayout[];
  }): Promise<{ transactionId: string }> {
    if (
      params.pendingOp &&
      params.escrow.pendingTxId &&
      params.escrow.pendingTxOp === params.pendingOp
    ) {
      const mirrorStatus = await pollMirrorTransactionUntilSettled({
        fetchTransactionById: (id) => this.transport.fetchTransactionById(id),
        transactionId: params.escrow.pendingTxId,
        maxAttempts: this.mirrorPollAttempts,
        pollIntervalMs: this.mirrorPollIntervalMs,
        sleep: this.sleep,
      });
      if (mirrorStatus === 'settled') {
        return { transactionId: params.escrow.pendingTxId };
      }
      if (mirrorStatus === 'absent' && params.escrow.pendingTxBytes) {
        if (this.signer.isEscrowPaused()) {
          throw new SignerPolicyError('Escrow signing refused because ESCROW_PAUSED=true');
        }
        const deserialized = Transaction.fromBytes(
          Buffer.from(params.escrow.pendingTxBytes, 'base64'),
        );
        if (!(deserialized instanceof TransferTransaction)) {
          throw new EscrowPolicyViolationError(
            `Deserialized pending tx ${params.escrow.pendingTxId} is not a TransferTransaction`,
          );
        }
        return this.submitTransferWithDuplicateRecovery(deserialized, params.escrow.pendingTxId);
      }
    }

    const payerAccountId = this.requireAccountId('market');
    const rawTx = buildEscrowTransferTransaction({
      escrowAccountId: params.escrow.hederaAccount,
      asset: params.asset,
      tokenId: params.tokenId,
      payouts: params.payouts,
    });
    const frozenTx = await this.transport.freezeTransaction(rawTx, payerAccountId);
    const txType = params.asset === 'USDC' ? 'token_transfer' : 'crypto_transfer';

    let signedTx: TransferTransaction = frozenTx;
    for (const role of params.roles) {
      signedTx = await this.signer.authorizeAndSignTransaction(
        {
          requestingService: 'escrow-coordinator',
          reason: params.reason,
          role,
          txType,
          destination: params.destination,
          escrowAccountId: params.escrow.hederaAccount,
          mirrorTxId: params.mirrorTxId,
          asset: params.asset,
          tokenId: params.tokenId,
          amountBaseUnits: params.totalAmountBaseUnits,
          inrPerUsd: params.inrPerUsd,
          orderAmountPaise: params.orderAmountPaise,
          orderId: params.escrow.orderId,
          escrowState: params.escrow.state,
          isDisputeResolution: params.isDisputeResolution,
          feeBps: params.feeBps,
          isEscrowOperation: true,
        },
        signedTx,
      );
    }

    const plannedTxId = signedTx.transactionId?.toString();
    if (!plannedTxId) {
      throw new EscrowPolicyViolationError('Frozen TransferTransaction is missing transactionId');
    }

    if (params.pendingOp) {
      const txBytesBase64 = Buffer.from(await signedTx.toBytesAsync()).toString('base64');
      await this.escrowService.savePendingTransferTx({
        escrowId: params.escrow.id,
        op: params.pendingOp,
        txId: plannedTxId,
        txBytesBase64,
      });
    }

    return this.submitTransferWithDuplicateRecovery(signedTx, plannedTxId);
  }
}
