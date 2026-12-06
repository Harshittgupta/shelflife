import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { AccountId, Client, Hbar, TransactionId, TransferTransaction } from '@hiero-ledger/sdk';
import {
  EscrowPolicyViolationError,
  EscrowService,
  HederaEscrowCoordinator,
  createSdkEscrowTransport,
  type EscrowRecord,
} from '@shelflife/escrow';
import {
  HederaSigner,
  MirrorNodeClient,
  buildSaleHcsRecord,
  paiseToTinybars,
  toMirrorTransactionId,
  type MirrorExchangeRate,
} from '@shelflife/hedera';
import {
  DEFAULT_POLICY_CONFIG,
  evaluateBuyerRuleForListing,
  formatIstIso,
  getIstCalendarDay,
  getShelfMargins,
  parseIstExpiryDateMs,
  type DateType,
  type PolicyConfig,
} from '@shelflife/policy';
import { computePricePaise } from '@shelflife/pricing';
import type { Pool } from 'pg';
import { buyerBadgeForType, normalizeBuyerRules } from '../buyers/service.js';
import { withOutboxTransaction } from '../db/outbox.js';
import { InventoryError } from '../inventory/service.js';
import { shopBadgeForType } from '../shops/service.js';

export interface ClaimHashscanLinks {
  escrowAccountUrl: string | null;
  createTxUrl: string | null;
  associateTxUrl: string | null;
  fundingTxUrl: string | null;
  releaseTxUrl: string | null;
  refundTxUrl: string | null;
}

export interface PublicClaimView {
  orderId: string;
  listingId: string;
  productName: string;
  category: string;
  qty: number;
  pricePaise: number;
  totalPaise: number;
  amountTinybars: string;
  asset: string;
  rail: string;
  orderStatus: string;
  escrowAccount: string | null;
  escrowState: string | null;
  shopId: string;
  shopName: string;
  shopBadge: string | null;
  buyerId: string;
  buyerName: string;
  buyerType: string;
  buyerBadge: string | null;
  internalDemoOrder: boolean;
  deadlineIst: string;
  createdAt: string;
  createTxId: string | null;
  associateTxId: string | null;
  fundingTxId: string | null;
  releaseTxId: string | null;
  refundTxId: string | null;
  hashscan: ClaimHashscanLinks;
}

export interface BuyerOrderView extends PublicClaimView {
  pickupCode: string | null;
}

export interface BuyerListingVerdict {
  listingId: string;
  shopName: string;
  shopBadge: string | null;
  productName: string;
  category: string;
  qty: number;
  currentPricePaise: number;
  listPricePaise: number;
  totalLotPaise: number;
  eligible: boolean;
  matchQty: number;
  lotValuePaise: number;
  reason: string;
}

export interface ClaimsTickSummary {
  updatedListingPrices: number;
  refundedExpiredOrders: number;
  createdClaims: Array<{
    orderId: string;
    listingId: string;
    buyerId: string;
    qty: number;
    pricePaise: number;
    totalPaise: number;
    amountTinybars: string;
    escrowAccount: string | null;
    escrowState: string;
    fundingTxId: string | null;
    reason: string;
  }>;
  errors?: Array<{
    orderId?: string | undefined;
    buyerId: string;
    listingId: string;
    message: string;
  }>;
}

export interface ClaimsCoordinatorConfig {
  writePool: Pool;
  readPool: Pool;
  mirrorNode: Pick<MirrorNodeClient, 'fetchNetworkExchangeRate'> &
    Partial<Pick<MirrorNodeClient, 'fetchAccountTransactions'>>;
  signer?: HederaSigner | undefined;
  hederaClient?: Client | undefined;
  coordinator?: HederaEscrowCoordinator | undefined;
  fundEscrowInHbar?:
    | ((input: {
        orderId: string;
        escrowAccountId: string;
        amountTinybars: bigint;
        buyerAccountId: string;
        inrPerUsd: string;
        orderAmountPaise: number;
      }) => Promise<{ txId: string }>)
    | undefined;
  policyConfig?: PolicyConfig | undefined;
  inrPerUsd?: string | undefined;
  ourAccounts?: ReadonlySet<string> | undefined;
  defaultFeeBps?: number | undefined;
  handoffCodeSecret?: string | undefined;
  network?: 'testnet' | 'mainnet' | undefined;
  mirrorPollAttempts?: number | undefined;
  mirrorPollIntervalMs?: number | undefined;
  nowMs?: (() => number) | undefined;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function isInternalDemoPair(params: {
  buyerType: string;
  buyerAccount: string | null;
  shopType: string;
  shopAccount: string | null;
  ourAccounts: ReadonlySet<string>;
}): boolean {
  const buyerInternal =
    params.buyerType === 'team_demo' ||
    Boolean(params.buyerAccount && params.ourAccounts.has(params.buyerAccount.trim()));
  const shopInternal =
    params.shopType === 'team_demo' ||
    Boolean(params.shopAccount && params.ourAccounts.has(params.shopAccount.trim()));
  return buyerInternal && shopInternal;
}

function constantTimeHashEquals(aHex: string, bHex: string): boolean {
  const bufA = Buffer.from(aHex, 'utf8');
  const bufB = Buffer.from(bHex, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function buildLinks(
  network: 'testnet' | 'mainnet',
  row: {
    escrow_account: string | null;
    create_tx_id: string | null;
    associate_tx_id: string | null;
    funding_tx_id: string | null;
    release_tx_id: string | null;
    refund_tx_id: string | null;
  },
): ClaimHashscanLinks {
  const base = `https://hashscan.io/${network}`;
  const txLink = (id: string | null): string | null =>
    id ? `${base}/transaction/${toMirrorTransactionId(id)}` : null;
  return {
    escrowAccountUrl: row.escrow_account ? `${base}/account/${row.escrow_account}` : null,
    createTxUrl: txLink(row.create_tx_id),
    associateTxUrl: txLink(row.associate_tx_id),
    fundingTxUrl: txLink(row.funding_tx_id),
    releaseTxUrl: txLink(row.release_tx_id),
    refundTxUrl: txLink(row.refund_tx_id),
  };
}

/**
 * Automated descending-price buyer claim matcher, Rail B Hedera escrow orchestrator,
 * and handoff verification + atomic release/refund coordinator (§4.6, §4.10, §4.11).
 */
export class ClaimsCoordinator {
  private readonly writePool: Pool;
  private readonly readPool: Pool;
  private readonly mirrorNode: ClaimsCoordinatorConfig['mirrorNode'];
  private readonly escrowService: EscrowService;
  private readonly signer?: HederaSigner | undefined;
  private readonly hederaClient?: Client | undefined;
  private readonly coordinator?: HederaEscrowCoordinator | undefined;
  private readonly fundEscrowFn?: ClaimsCoordinatorConfig['fundEscrowInHbar'];
  private readonly policyConfig: PolicyConfig;
  private readonly inrPerUsd: string;
  private readonly ourAccounts: ReadonlySet<string>;
  private readonly defaultFeeBps: number;
  private readonly handoffCodeSecret?: string | undefined;
  private readonly network: 'testnet' | 'mainnet';
  private readonly mirrorPollAttempts: number;
  private readonly mirrorPollIntervalMs: number;
  private readonly nowFn: () => number;
  private readonly ephemeralPickupCodes = new Map<string, string>();
  private claimsQueue: Promise<unknown> = Promise.resolve();

  constructor(config: ClaimsCoordinatorConfig) {
    this.writePool = config.writePool;
    this.readPool = config.readPool;
    this.mirrorNode = config.mirrorNode;
    this.escrowService = new EscrowService(config.writePool);
    this.signer = config.signer;
    this.hederaClient = config.hederaClient;
    this.policyConfig = config.policyConfig ?? DEFAULT_POLICY_CONFIG;
    this.inrPerUsd = config.inrPerUsd?.trim() || '85';
    this.ourAccounts = config.ourAccounts ?? new Set();
    this.defaultFeeBps = config.defaultFeeBps ?? 200;
    this.handoffCodeSecret = config.handoffCodeSecret?.trim() || undefined;
    this.network = config.network ?? 'testnet';
    this.mirrorPollAttempts = config.mirrorPollAttempts ?? 12;
    this.mirrorPollIntervalMs = config.mirrorPollIntervalMs ?? 1500;
    this.nowFn = config.nowMs ?? (() => Date.now());

    if (config.coordinator) {
      this.coordinator = config.coordinator;
    } else if (config.signer && config.hederaClient && config.mirrorNode.fetchAccountTransactions) {
      this.coordinator = new HederaEscrowCoordinator({
        escrowService: this.escrowService,
        signer: config.signer,
        transport: createSdkEscrowTransport(
          config.hederaClient,
          config.mirrorNode as MirrorNodeClient,
        ),
        mirrorPollAttempts: 3,
        mirrorPollIntervalMs: 1000,
      });
    }

    if (config.fundEscrowInHbar) {
      this.fundEscrowFn = config.fundEscrowInHbar;
    } else if (config.signer && config.hederaClient) {
      const signer = config.signer;
      const client = config.hederaClient;
      this.fundEscrowFn = async (input) => {
        signer.allowDestination(input.escrowAccountId);
        const tx = new TransferTransaction()
          .addHbarTransfer(
            input.buyerAccountId,
            Hbar.fromTinybars((-input.amountTinybars).toString()),
          )
          .addHbarTransfer(
            input.escrowAccountId,
            Hbar.fromTinybars(input.amountTinybars.toString()),
          )
          .setTransactionId(TransactionId.generate(AccountId.fromString(input.buyerAccountId)));
        const frozen = tx.freezeWith(client);
        const signed = await signer.authorizeAndSignTransaction(
          {
            requestingService: 'buyer-agent-claim',
            reason: `fund_escrow:${input.orderId}`,
            role: 'buyer',
            txType: 'crypto_transfer',
            destination: input.escrowAccountId,
            asset: 'HBAR',
            amountBaseUnits: input.amountTinybars,
            inrPerUsd: input.inrPerUsd,
            orderAmountPaise: input.orderAmountPaise,
            orderId: input.orderId,
            isEscrowOperation: true,
          },
          frozen,
        );
        const resp = await signed.execute(client);
        await resp.getReceipt(client);
        return { txId: toMirrorTransactionId(resp.transactionId.toString()) };
      };
    }
  }

  private getPickupCode(orderId: string, createdAtIso: string): string {
    if (this.handoffCodeSecret) {
      const digest = createHmac('sha256', this.handoffCodeSecret)
        .update(`${orderId}:${createdAtIso}`, 'utf8')
        .digest();
      const codeNum = (digest.readUInt32BE(0) % 900_000) + 100_000;
      return String(codeNum);
    }
    const existing = this.ephemeralPickupCodes.get(orderId);
    if (existing) return existing;
    const generated = String(randomInt(100_000, 1_000_000));
    this.ephemeralPickupCodes.set(orderId, generated);
    return generated;
  }

  private async getActiveFeeBps(): Promise<number> {
    const res = await this.readPool.query<{ fee_bps: number }>(
      "SELECT fee_bps FROM market_agent_state WHERE id = 'default'",
    );
    return res.rows[0]?.fee_bps ?? this.defaultFeeBps;
  }

  private async recomputeActiveListingPrices(nowMs: number): Promise<number> {
    const res = await this.readPool.query<{
      id: string;
      list_price_paise: number;
      current_price_paise: number;
      params: {
        startDiscountBps: number;
        steepness: number;
        floorPaise: number;
        clearanceWindowMs: number;
        delistAtMs: number;
      };
    }>(
      "SELECT id, list_price_paise, current_price_paise, params FROM listings WHERE status = 'active'",
    );

    let changed = 0;
    for (const row of res.rows) {
      if (nowMs >= row.params.delistAtMs) {
        await this.writePool.query(
          "UPDATE listings SET status = 'delisted', updated_at = now() WHERE id = $1 AND status = 'active'",
          [row.id],
        );
        changed += 1;
        continue;
      }
      const nextPrice = computePricePaise(
        {
          startDiscountBps: row.params.startDiscountBps,
          steepness: row.params.steepness,
          floorPaise: row.params.floorPaise,
        },
        {
          listPricePaise: row.list_price_paise,
          clearanceWindowMs: row.params.clearanceWindowMs,
          delistAtMs: row.params.delistAtMs,
          nowMs,
        },
      );
      if (nextPrice !== row.current_price_paise) {
        await this.writePool.query(
          'UPDATE listings SET current_price_paise = $2, updated_at = now() WHERE id = $1',
          [row.id, nextPrice],
        );
        changed += 1;
      }
    }
    return changed;
  }

  /** Refund any expired Rail B escrow claims (`nowMs >= order.deadline`) and return stock cleanly. */
  async refundExpiredClaims(nowMs = this.nowFn()): Promise<number> {
    const expiredRes = await this.readPool.query<{
      escrow_id: string;
      order_id: string;
      listing_id: string;
      qty: number;
      price_paise: number;
    }>(
      `SELECT e.id AS escrow_id, o.id AS order_id, o.listing_id, o.qty, o.price_paise
         FROM escrow_accounts e
         JOIN orders o ON o.id = e.order_id
        WHERE e.state IN ('Created', 'Funded', 'Claimed')
          AND o.deadline <= to_timestamp($1 / 1000.0)
        ORDER BY o.deadline ASC`,
      [nowMs],
    );

    let count = 0;
    for (const row of expiredRes.rows) {
      let refundTxId: string | null = null;
      if (this.coordinator) {
        const res = await this.coordinator.executeEscrowRefund({
          escrowId: row.escrow_id,
          idempotencyKey: `auto-refund:${row.escrow_id}`,
          nowMs,
          orderAmountPaise: row.qty * row.price_paise,
        });
        refundTxId = res.txId;
      } else {
        await this.escrowService.expireEscrow({
          escrowId: row.escrow_id,
          idempotencyKey: `auto-refund:${row.escrow_id}:expire`,
          nowMs,
        });
        await this.escrowService.refundEscrow({
          escrowId: row.escrow_id,
          idempotencyKey: `auto-refund:${row.escrow_id}:refund`,
          nowMs,
          transferExecuted: false,
          reason: 'pickup_deadline_expired',
        });
      }

      if (refundTxId) {
        await this.writePool.query(
          'UPDATE escrow_accounts SET refund_tx_id = COALESCE(refund_tx_id, $2) WHERE id = $1',
          [row.escrow_id, toMirrorTransactionId(refundTxId)],
        );
      }
      await this.writePool.query(
        "UPDATE orders SET status = 'Refunded' WHERE id = $1 AND status <> 'Refunded'",
        [row.order_id],
      );
      await this.writePool.query(
        "UPDATE listings SET status = 'active', updated_at = now() WHERE id = $1 AND status = 'sold_out'",
        [row.listing_id],
      );
      count += 1;
    }
    return count;
  }

  /**
   * Run on each market loop tick and upon listing price creation/change (§4.6, §4.11):
   * recomputes prices, refunds any expired orders, and matches active listings to the first eligible buyer.
   */
  async processAutoClaims(opts?: {
    nowMs?: number | undefined;
    trigger?: string | undefined;
    exchangeRate?: MirrorExchangeRate | undefined;
    targetBuyerId?: string | undefined;
  }): Promise<ClaimsTickSummary> {
    const run = this.claimsQueue.then(
      () => this.executeAutoClaimsLocked(opts),
      () => this.executeAutoClaimsLocked(opts),
    );
    this.claimsQueue = run.catch(() => undefined);
    return run;
  }

  private async cancelPreEscrowOrder(orderId: string, listingId: string): Promise<void> {
    await this.writePool.query(
      "UPDATE orders SET status = 'Cancelled' WHERE id = $1 AND status = 'Created'",
      [orderId],
    );
    await this.writePool.query(
      "UPDATE listings SET status = 'active', updated_at = now() WHERE id = $1 AND status = 'sold_out'",
      [listingId],
    );
  }

  private async executeAutoClaimsLocked(opts?: {
    nowMs?: number | undefined;
    trigger?: string | undefined;
    exchangeRate?: MirrorExchangeRate | undefined;
    targetBuyerId?: string | undefined;
  }): Promise<ClaimsTickSummary> {
    const nowMs = opts?.nowMs ?? this.nowFn();
    const trigger = opts?.trigger ?? 'market_loop_tick';
    {
      // Cancel any stale orphaned Created orders that never created an escrow account so they do not trap stock or budget.
      const orphanedRes = await this.writePool.query<{ id: string; listing_id: string }>(
        `SELECT o.id, o.listing_id
           FROM orders o
          WHERE o.status = 'Created'
            AND o.rail = 'hedera_escrow'
            AND NOT EXISTS (SELECT 1 FROM escrow_accounts e WHERE e.order_id = o.id)`,
      );
      for (const orphan of orphanedRes.rows) {
        await this.cancelPreEscrowOrder(orphan.id, orphan.listing_id);
      }

      const updatedListingPrices = await this.recomputeActiveListingPrices(nowMs);
      const refundedExpiredOrders = await this.refundExpiredClaims(nowMs);

      const listingsRes = await this.readPool.query<{
        listing_id: string;
        batch_id: string;
        shop_status: string;
        shop_type: string;
        shop_account: string | null;
        cold_chain_approved: boolean;
        floor_policy: Record<string, unknown>;
        category: string;
        date_type: DateType;
        expiry_date: string;
        list_price_paise: number;
        current_price_paise: number;
        available_qty: string;
        params: {
          floorPaise: number;
          pickupDeadlineMs?: number;
        };
      }>(
        `SELECT l.id AS listing_id, l.batch_id, s.status AS shop_status,
                s.shop_type, s.hedera_account AS shop_account,
                s.cold_chain_approved, s.floor_policy, p.category,
                b.date_type, b.expiry_date::text AS expiry_date,
                l.list_price_paise, l.current_price_paise, l.params,
                GREATEST(b.qty - COALESCE((
                  SELECT SUM(o.qty)
                    FROM orders o
                    JOIN listings l2 ON l2.id = o.listing_id
                   WHERE l2.batch_id = b.id
                     AND o.status NOT IN ('Expired', 'Refunded', 'Cancelled')
                ), 0), 0)::text AS available_qty
           FROM listings l
           JOIN batches b ON b.id = l.batch_id
           JOIN shops s ON s.id = b.shop_id
           JOIN products p ON p.id = b.product_id
          WHERE l.status = 'active'
            AND s.status = 'active'
          ORDER BY l.created_at ASC, l.id ASC`,
      );

      if (listingsRes.rows.length === 0) {
        return { updatedListingPrices, refundedExpiredOrders, createdClaims: [] };
      }

      const currentIstDay = getIstCalendarDay(nowMs);
      const buyersRes = await this.readPool.query<{
        id: string;
        buyer_type: string;
        status: string;
        hedera_account: string | null;
        daily_limit_paise: number;
        rules: unknown;
        spent_today_paise: string;
      }>(
        `SELECT byr.id, byr.buyer_type, byr.status, byr.hedera_account, byr.daily_limit_paise, byr.rules,
                COALESCE((
                  SELECT SUM(o.qty * o.price_paise)::text
                    FROM orders o
                   WHERE o.buyer_id = byr.id
                     AND o.status NOT IN ('Expired', 'Refunded', 'Cancelled')
                     AND to_char(o.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') = $1
                ), '0') AS spent_today_paise
           FROM buyers byr
          WHERE byr.status = 'active'
          ORDER BY byr.created_at ASC, byr.id ASC`,
        [currentIstDay],
      );

      if (buyersRes.rows.length === 0) {
        return { updatedListingPrices, refundedExpiredOrders, createdClaims: [] };
      }

      const spentMap = new Map<string, number>();
      for (const byr of buyersRes.rows) {
        spentMap.set(byr.id, Number(byr.spent_today_paise));
      }

      const exchangeRate = opts?.exchangeRate ?? (await this.mirrorNode.fetchNetworkExchangeRate());
      const createdClaims: ClaimsTickSummary['createdClaims'] = [];
      const errors: NonNullable<ClaimsTickSummary['errors']> = [];
      const defaultBuyerAccount = this.signer?.getAccountId('buyer') ?? null;
      const filteredBuyers = opts?.targetBuyerId
        ? buyersRes.rows.filter((b) => b.id === opts.targetBuyerId)
        : buyersRes.rows;

      for (const listing of listingsRes.rows) {
        const availableQty = Number(listing.available_qty);
        if (!Number.isSafeInteger(availableQty) || availableQty <= 0) continue;

        const excludedRaw = listing.floor_policy['excludedCategories'];
        const shopExcludedCategories = Array.isArray(excludedRaw)
          ? excludedRaw.filter((c): c is string => typeof c === 'string')
          : [];
        const expiryAtMs = parseIstExpiryDateMs(listing.expiry_date);
        const margins = getShelfMargins(listing.date_type, this.policyConfig);
        const pickupDeadlineMs =
          listing.params.pickupDeadlineMs ?? expiryAtMs - margins.minHandoffWindowMs;

        for (const buyer of filteredBuyers) {
          const rules = normalizeBuyerRules(buyer.rules, buyer.daily_limit_paise);
          const spentToday = spentMap.get(buyer.id) ?? 0;
          const exemptFromRailBMin = isInternalDemoPair({
            buyerType: buyer.buyer_type,
            buyerAccount: buyer.hedera_account,
            shopType: listing.shop_type,
            shopAccount: listing.shop_account,
            ourAccounts: this.ourAccounts,
          });

          const match = evaluateBuyerRuleForListing(
            {
              buyerStatus: buyer.status,
              rules,
              buyerSpentTodayPaise: spentToday,
              buyerSpentDayIst: currentIstDay,
              exemptFromRailBMin,
              listing: {
                shopStatus: listing.shop_status as 'active' | 'pending' | 'suspended',
                shopColdChainApproved: listing.cold_chain_approved,
                shopExcludedCategories,
                category: listing.category,
                dateType: listing.date_type,
                expiryDate: listing.expiry_date,
                nowMs,
                pickupDeadlineMs,
                listPricePaise: listing.list_price_paise,
                pricePaise: listing.current_price_paise,
                floorPaise: listing.params.floorPaise,
                availableQty,
              },
            },
            this.policyConfig,
          );

          if (!match.eligible) continue;

          const totalPaise = match.lotValuePaise;
          const amountTinybars = paiseToTinybars(totalPaise, this.inrPerUsd, exchangeRate);
          const buyerHederaAccount = buyer.hedera_account?.trim() || defaultBuyerAccount;
          const isInternalDemoOrder =
            buyer.buyer_type === 'team_demo' ||
            (buyerHederaAccount !== null && this.ourAccounts.has(buyerHederaAccount));
          const buyerBadge = buyerBadgeForType(buyer.buyer_type);

          const inserted = await withOutboxTransaction(
            this.writePool,
            async ({ client, enqueueOutbox }) => {
              const orderRes = await client.query<{ id: string; created_at: Date }>(
                `INSERT INTO orders (
                   listing_id, buyer_id, qty, price_paise, inr_per_usd, asset, amount_base_units,
                   rail, status, deadline, created_at
                 )
                 VALUES ($1, $2, $3, $4, $5::numeric, 'HBAR', $6, 'hedera_escrow', 'Created', to_timestamp($7 / 1000.0), to_timestamp($8 / 1000.0))
                 RETURNING id, created_at`,
                [
                  listing.listing_id,
                  buyer.id,
                  match.qty,
                  listing.current_price_paise,
                  this.inrPerUsd,
                  amountTinybars.toString(),
                  pickupDeadlineMs,
                  nowMs,
                ],
              );
              const orderRow = orderRes.rows[0];
              if (!orderRow) throw new Error('Failed to insert Rail B order');

              if (availableQty - match.qty <= 0) {
                await client.query(
                  "UPDATE listings SET status = 'sold_out', updated_at = now() WHERE id = $1",
                  [listing.listing_id],
                );
              }

              const decisionInputsHash = sha256Hex(
                JSON.stringify({
                  listingId: listing.listing_id,
                  buyerId: buyer.id,
                  qty: match.qty,
                  pricePaise: listing.current_price_paise,
                  totalPaise,
                  amountTinybars: amountTinybars.toString(),
                }),
              );
              const decisionTs = new Date(nowMs).toISOString();
              await client.query(
                `INSERT INTO agent_decisions (agent, prompt_version, inputs_hash, tool_call, outcome, ts)
                 VALUES ('market', 'buyer-matcher-v1', $1, 'auto_claim_rail_b', 'claim_order_created', $2::timestamptz)`,
                [decisionInputsHash, decisionTs],
              );
              enqueueOutbox({
                event: 'buyer_claim_matched',
                hcsTopic: 'agent-decisions',
                payload: {
                  v: 1,
                  type: 'agent_decision',
                  event: 'buyer_claim_matched',
                  agent: 'market',
                  toolCall: 'auto_claim_rail_b',
                  outcome: 'claim_order_created',
                  trigger,
                  orderId: orderRow.id,
                  listingId: listing.listing_id,
                  buyerId: buyer.id,
                  buyerType: buyer.buyer_type,
                  ...(buyerBadge ? { buyerBadge } : {}),
                  internalDemoOrder: isInternalDemoOrder,
                  qty: match.qty,
                  pricePaise: listing.current_price_paise,
                  lotValuePaise: totalPaise,
                  asset: 'HBAR',
                  amountTinybars: amountTinybars.toString(),
                  inrPerUsd: this.inrPerUsd,
                  reason: match.reason,
                  inputsHash: decisionInputsHash,
                  ts: decisionTs,
                },
              });

              return { orderId: orderRow.id, createdAtIso: orderRow.created_at.toISOString() };
            },
          );

          spentMap.set(buyer.id, spentToday + totalPaise);

          let escrowRecord: EscrowRecord | null = null;
          let fundingTxId: string | null = null;
          if (this.coordinator) {
            try {
              const createdEscrow = await this.coordinator.createOrderEscrowAccount({
                orderId: inserted.orderId,
                asset: 'HBAR',
                amountBaseUnits: amountTinybars,
                idempotencyKey: `claim-create:${inserted.orderId}`,
                inrPerUsd: this.inrPerUsd,
                orderAmountPaise: totalPaise,
                buyerAccount: buyerHederaAccount ?? undefined,
                isInternalDemoOrder,
              });
              escrowRecord = createdEscrow.escrow;
              await this.writePool.query(
                `UPDATE escrow_accounts
                    SET create_tx_id = $2,
                        associate_tx_id = $3
                  WHERE id = $1`,
                [
                  escrowRecord.id,
                  toMirrorTransactionId(createdEscrow.createTxId),
                  toMirrorTransactionId(createdEscrow.associateTxId),
                ],
              );

              if (this.fundEscrowFn && buyerHederaAccount) {
                const funded = await this.fundEscrowFn({
                  orderId: inserted.orderId,
                  escrowAccountId: escrowRecord.hederaAccount,
                  amountTinybars,
                  buyerAccountId: buyerHederaAccount,
                  inrPerUsd: this.inrPerUsd,
                  orderAmountPaise: totalPaise,
                });
                fundingTxId = toMirrorTransactionId(funded.txId);
                await this.writePool.query(
                  'UPDATE escrow_accounts SET funding_tx_id = $2 WHERE id = $1',
                  [escrowRecord.id, fundingTxId],
                );

                let fundedConfirmed = false;
                for (let attempt = 0; attempt < this.mirrorPollAttempts; attempt += 1) {
                  const verifyRes = await this.coordinator.verifyEscrowFunding({
                    escrowId: escrowRecord.id,
                    idempotencyKey: `claim-fund:${inserted.orderId}`,
                  });
                  escrowRecord = verifyRes.escrow;
                  if (verifyRes.outcome === 'funded') {
                    fundedConfirmed = true;
                    break;
                  }
                  if (verifyRes.outcome === 'rejected_refunded') {
                    throw new EscrowPolicyViolationError(verifyRes.reason);
                  }
                  if (attempt + 1 < this.mirrorPollAttempts && this.mirrorPollIntervalMs > 0) {
                    await new Promise((r) => setTimeout(r, this.mirrorPollIntervalMs));
                  }
                }

                if (!fundedConfirmed) {
                  throw new Error(
                    `Escrow funding tx ${fundingTxId} not yet visible on Mirror Node for ${escrowRecord.hederaAccount}`,
                  );
                }

                await this.writePool.query("UPDATE orders SET status = 'Funded' WHERE id = $1", [
                  inserted.orderId,
                ]);

                const pickupCode = this.getPickupCode(inserted.orderId, inserted.createdAtIso);
                const claimed = await this.escrowService.issueHandoffClaimed({
                  escrowId: escrowRecord.id,
                  idempotencyKey: `claim-code:${inserted.orderId}`,
                  codeHash: sha256Hex(pickupCode),
                });
                escrowRecord = claimed.escrow;
                await this.writePool.query("UPDATE orders SET status = 'Claimed' WHERE id = $1", [
                  inserted.orderId,
                ]);
              }
            } catch (err: unknown) {
              if (!escrowRecord) {
                await this.cancelPreEscrowOrder(inserted.orderId, listing.listing_id);
                spentMap.set(buyer.id, spentToday);
              }
              errors.push({
                orderId: inserted.orderId,
                buyerId: buyer.id,
                listingId: listing.listing_id,
                message: err instanceof Error ? err.message : 'Escrow creation/funding failed',
              });
              continue;
            }
          }

          createdClaims.push({
            orderId: inserted.orderId,
            listingId: listing.listing_id,
            buyerId: buyer.id,
            qty: match.qty,
            pricePaise: listing.current_price_paise,
            totalPaise,
            amountTinybars: amountTinybars.toString(),
            escrowAccount: escrowRecord?.hederaAccount ?? null,
            escrowState: escrowRecord?.state ?? 'Created',
            fundingTxId,
            reason: match.reason,
          });
          break; // Move to next listing once first eligible buyer claims
        }
      }

      return { updatedListingPrices, refundedExpiredOrders, createdClaims, errors };
    }
  }

  /**
   * Verify shop-submitted pickup code against `handoffs.code_hash` (`Claimed -> Confirmed`)
   * and atomically release Hedera escrow (`shop = amount - fee`, `market = fee`) (§4.6, §4.11).
   */
  async confirmAndReleaseHandoff(input: {
    orderId: string;
    shopId: string;
    pickupCode: string;
    buyerConfirmed?: boolean | undefined;
    nowMs?: number | undefined;
  }): Promise<{
    orderId: string;
    escrowState: string;
    releaseTxId: string | null;
    feeAmount: string;
    shopAmount: string;
  }> {
    const code = input.pickupCode.trim();
    if (!code) {
      throw new InventoryError('pickupCode is required', 400);
    }
    const nowMs = input.nowMs ?? this.nowFn();

    const res = await this.readPool.query<{
      order_id: string;
      shop_id: string;
      shop_ens: string | null;
      batch_id: string;
      qty: number;
      price_paise: number;
      amount_base_units: string;
      deadline: Date;
      escrow_id: string | null;
      escrow_account: string | null;
      escrow_state: string | null;
      code_hash: string | null;
      buyer_type: string;
      buyer_account: string | null;
    }>(
      `SELECT o.id AS order_id, b.shop_id, s.ens_label AS shop_ens, l.batch_id,
              o.qty, o.price_paise, o.amount_base_units::text AS amount_base_units, o.deadline,
              e.id AS escrow_id, e.hedera_account AS escrow_account, e.state AS escrow_state,
              h.code_hash, byr.buyer_type, byr.hedera_account AS buyer_account
         FROM orders o
         JOIN listings l ON l.id = o.listing_id
         JOIN batches b ON b.id = l.batch_id
         JOIN shops s ON s.id = b.shop_id
         JOIN buyers byr ON byr.id = o.buyer_id
         LEFT JOIN escrow_accounts e ON e.order_id = o.id
         LEFT JOIN handoffs h ON h.order_id = o.id
        WHERE o.id = $1`,
      [input.orderId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new InventoryError('Order not found', 404);
    }
    if (row.shop_id !== input.shopId) {
      throw new InventoryError('Forbidden: order does not belong to this shop', 403);
    }
    if (!row.escrow_id || !row.code_hash) {
      throw new InventoryError('Order does not have an active handoff code yet', 409);
    }
    if (row.escrow_state !== 'Claimed') {
      throw new InventoryError(
        `Cannot confirm handoff when escrow is in "${row.escrow_state ?? 'unknown'}" state`,
        409,
      );
    }
    if (nowMs >= row.deadline.getTime()) {
      throw new InventoryError('Pickup window expired; order is eligible for refund only', 409);
    }

    const submittedHash = sha256Hex(code);
    if (!constantTimeHashEquals(submittedHash, row.code_hash)) {
      throw new InventoryError('Invalid pickup code', 403);
    }

    await this.escrowService.confirmHandoff({
      escrowId: row.escrow_id,
      idempotencyKey: `handoff-confirm:${row.order_id}`,
      buyerConfirmed: input.buyerConfirmed,
    });
    await this.writePool.query("UPDATE orders SET status = 'Confirmed' WHERE id = $1", [
      row.order_id,
    ]);

    const feeBps = await this.getActiveFeeBps();
    const buyerHederaAccount =
      row.buyer_account?.trim() || this.signer?.getAccountId('buyer') || undefined;
    const isInternalDemoOrder =
      row.buyer_type === 'team_demo' ||
      (buyerHederaAccount !== undefined && this.ourAccounts.has(buyerHederaAccount));

    let releaseTxId: string | null = null;
    let feeAmount = '0';
    let shopAmount = row.amount_base_units;

    if (this.coordinator) {
      const releaseRes = await this.coordinator.executeEscrowRelease({
        escrowId: row.escrow_id,
        feeBps,
        idempotencyKey: `handoff-release:${row.order_id}`,
        orderAmountPaise: row.qty * row.price_paise,
        buyerAccount: buyerHederaAccount,
        isInternalDemoOrder,
      });
      releaseTxId = toMirrorTransactionId(releaseRes.txId);
      feeAmount = releaseRes.feeAmount.toString();
      shopAmount = releaseRes.shopAmount.toString();
      await this.writePool.query('UPDATE escrow_accounts SET release_tx_id = $2 WHERE id = $1', [
        row.escrow_id,
        releaseTxId,
      ]);
    } else {
      await this.escrowService.releaseEscrow({
        escrowId: row.escrow_id,
        idempotencyKey: `handoff-release:${row.order_id}`,
        buyerAccount: buyerHederaAccount,
        isInternalDemoOrder,
      });
    }

    await withOutboxTransaction(this.writePool, async ({ client, enqueueOutbox }) => {
      await client.query("UPDATE orders SET status = 'Released' WHERE id = $1", [row.order_id]);
      const saleRecord = buildSaleHcsRecord({
        orderId: row.order_id,
        shopEns: row.shop_ens?.trim() || row.shop_id,
        batchHash: sha256Hex(row.batch_id),
        amount: row.amount_base_units,
        asset: 'HBAR',
        rail: 'hedera_escrow',
        feeAmount,
        paymentRef: sha256Hex(releaseTxId ?? row.order_id),
        ts: new Date(nowMs).toISOString(),
      });
      enqueueOutbox({
        event: 'order_sale_settled',
        hcsTopic: 'sales',
        payload: saleRecord as unknown as Record<string, unknown>,
      });
    });

    this.ephemeralPickupCodes.delete(row.order_id);

    return {
      orderId: row.order_id,
      escrowState: 'Released',
      releaseTxId,
      feeAmount,
      shopAmount,
    };
  }

  /** List public Rail B claims + escrow status + HashScan links for Dashboard (`GET /claims`, zero PII/secrets). */
  async listPublicClaims(): Promise<{ claims: PublicClaimView[] }> {
    const res = await this.readPool.query<{
      order_id: string;
      listing_id: string;
      product_name: string;
      category: string;
      qty: number;
      price_paise: number;
      amount_base_units: string;
      asset: string;
      rail: string;
      order_status: string;
      escrow_account: string | null;
      escrow_state: string | null;
      shop_id: string;
      shop_name: string | null;
      shop_type: string;
      buyer_id: string;
      buyer_name: string | null;
      buyer_type: string;
      buyer_account: string | null;
      deadline: Date;
      created_at: Date;
      create_tx_id: string | null;
      associate_tx_id: string | null;
      funding_tx_id: string | null;
      release_tx_id: string | null;
      refund_tx_id: string | null;
    }>(
      `SELECT o.id AS order_id, o.listing_id, p.name AS product_name, p.category,
              o.qty, o.price_paise, o.amount_base_units::text AS amount_base_units,
              o.asset, o.rail, o.status AS order_status,
              e.hedera_account AS escrow_account, e.state AS escrow_state,
              s.id AS shop_id, s.name AS shop_name, s.shop_type,
              byr.id AS buyer_id, byr.name AS buyer_name, byr.buyer_type,
              byr.hedera_account AS buyer_account,
              o.deadline, o.created_at,
              e.create_tx_id, e.associate_tx_id, e.funding_tx_id, e.release_tx_id, e.refund_tx_id
         FROM orders o
         JOIN listings l ON l.id = o.listing_id
         JOIN batches b ON b.id = l.batch_id
         JOIN products p ON p.id = b.product_id
         JOIN shops s ON s.id = b.shop_id
         JOIN buyers byr ON byr.id = o.buyer_id
         LEFT JOIN escrow_accounts e ON e.order_id = o.id
        WHERE s.status <> 'test_entry'
          AND byr.status <> 'test_entry'
        ORDER BY o.created_at DESC
        LIMIT 50`,
    );

    const claims: PublicClaimView[] = res.rows.map((r) => ({
      orderId: r.order_id,
      listingId: r.listing_id,
      productName: r.product_name,
      category: r.category,
      qty: r.qty,
      pricePaise: r.price_paise,
      totalPaise: r.qty * r.price_paise,
      amountTinybars: r.amount_base_units,
      asset: r.asset,
      rail: r.rail,
      orderStatus: r.order_status,
      escrowAccount: r.escrow_account,
      escrowState: r.escrow_state,
      shopId: r.shop_id,
      shopName: r.shop_name?.trim() || r.shop_id.slice(0, 8),
      shopBadge: shopBadgeForType(r.shop_type),
      buyerId: r.buyer_id,
      buyerName: r.buyer_name?.trim() || r.buyer_id.slice(0, 8),
      buyerType: r.buyer_type,
      buyerBadge: buyerBadgeForType(r.buyer_type),
      internalDemoOrder:
        r.buyer_type === 'team_demo' ||
        Boolean(r.buyer_account && this.ourAccounts.has(r.buyer_account)),
      deadlineIst: formatIstIso(r.deadline.getTime()),
      createdAt: r.created_at.toISOString(),
      createTxId: r.create_tx_id,
      associateTxId: r.associate_tx_id,
      fundingTxId: r.funding_tx_id,
      releaseTxId: r.release_tx_id,
      refundTxId: r.refund_tx_id,
      hashscan: buildLinks(this.network, r),
    }));
    return { claims };
  }

  /** List orders for a specific buyer, including the active 6-digit pickup code while `Claimed` (`/buyer`). */
  async listBuyerOrders(buyerId: string): Promise<{ orders: BuyerOrderView[] }> {
    const { claims } = await this.listPublicClaims();
    const res = await this.readPool.query<{
      id: string;
      created_at: Date;
      escrow_state: string | null;
    }>(
      `SELECT o.id, o.created_at, e.state AS escrow_state
         FROM orders o
         LEFT JOIN escrow_accounts e ON e.order_id = o.id
        WHERE o.buyer_id = $1`,
      [buyerId],
    );
    const metaById = new Map(res.rows.map((r) => [r.id, r]));
    const orders: BuyerOrderView[] = claims
      .filter((c) => c.buyerId === buyerId)
      .map((c) => {
        const meta = metaById.get(c.orderId);
        const isClaimed = meta?.escrow_state === 'Claimed';
        return {
          ...c,
          pickupCode: isClaimed
            ? this.getPickupCode(c.orderId, meta.created_at.toISOString())
            : null,
        };
      });
    return { orders };
  }

  /** Evaluate all active listings against a specific buyer's deterministic rules (`/buyer`). */
  async listBuyerMatches(
    buyerId: string,
    nowMs = this.nowFn(),
  ): Promise<{ listings: BuyerListingVerdict[] }> {
    const currentIstDay = getIstCalendarDay(nowMs);
    const buyerRes = await this.readPool.query<{
      id: string;
      status: string;
      buyer_type: string;
      hedera_account: string | null;
      daily_limit_paise: number;
      rules: unknown;
      spent_today_paise: string;
    }>(
      `SELECT byr.id, byr.status, byr.buyer_type, byr.hedera_account, byr.daily_limit_paise, byr.rules,
              COALESCE((
                SELECT SUM(o.qty * o.price_paise)::text
                  FROM orders o
                 WHERE o.buyer_id = byr.id
                   AND o.status NOT IN ('Expired', 'Refunded', 'Cancelled')
                   AND to_char(o.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') = $2
              ), '0') AS spent_today_paise
         FROM buyers byr
        WHERE byr.id = $1`,
      [buyerId, currentIstDay],
    );
    const buyer = buyerRes.rows[0];
    if (!buyer) {
      throw new InventoryError('Buyer not found', 404);
    }

    const listingsRes = await this.readPool.query<{
      listing_id: string;
      shop_name: string | null;
      shop_type: string;
      shop_account: string | null;
      shop_status: string;
      cold_chain_approved: boolean;
      floor_policy: Record<string, unknown>;
      product_name: string;
      category: string;
      date_type: DateType;
      expiry_date: string;
      list_price_paise: number;
      current_price_paise: number;
      available_qty: string;
      params: { floorPaise: number; pickupDeadlineMs?: number };
    }>(
      `SELECT l.id AS listing_id, s.name AS shop_name, s.shop_type, s.hedera_account AS shop_account, s.status AS shop_status,
              s.cold_chain_approved, s.floor_policy, p.name AS product_name, p.category,
              b.date_type, b.expiry_date::text AS expiry_date,
              l.list_price_paise, l.current_price_paise, l.params,
              GREATEST(b.qty - COALESCE((
                SELECT SUM(o.qty)
                  FROM orders o
                  JOIN listings l2 ON l2.id = o.listing_id
                 WHERE l2.batch_id = b.id
                   AND o.status NOT IN ('Expired', 'Refunded', 'Cancelled')
              ), 0), 0)::text AS available_qty
         FROM listings l
         JOIN batches b ON b.id = l.batch_id
         JOIN shops s ON s.id = b.shop_id
         JOIN products p ON p.id = b.product_id
        WHERE l.status = 'active'
          AND s.status = 'active'
        ORDER BY l.created_at DESC`,
    );

    const rules = normalizeBuyerRules(buyer.rules, buyer.daily_limit_paise);
    const spentToday = Number(buyer.spent_today_paise);

    const listings: BuyerListingVerdict[] = listingsRes.rows
      .filter((row) => Number(row.available_qty) > 0)
      .map((row) => {
        const availableQty = Number(row.available_qty);
        const excludedRaw = row.floor_policy['excludedCategories'];
        const shopExcludedCategories = Array.isArray(excludedRaw)
          ? excludedRaw.filter((c): c is string => typeof c === 'string')
          : [];
        const expiryAtMs = parseIstExpiryDateMs(row.expiry_date);
        const margins = getShelfMargins(row.date_type, this.policyConfig);
        const pickupDeadlineMs =
          row.params.pickupDeadlineMs ?? expiryAtMs - margins.minHandoffWindowMs;
        const exemptFromRailBMin = isInternalDemoPair({
          buyerType: buyer.buyer_type,
          buyerAccount: buyer.hedera_account,
          shopType: row.shop_type,
          shopAccount: row.shop_account,
          ourAccounts: this.ourAccounts,
        });

        const match = evaluateBuyerRuleForListing(
          {
            buyerStatus: buyer.status,
            rules,
            buyerSpentTodayPaise: spentToday,
            buyerSpentDayIst: currentIstDay,
            exemptFromRailBMin,
            listing: {
              shopStatus: row.shop_status as 'active' | 'pending' | 'suspended',
              shopColdChainApproved: row.cold_chain_approved,
              shopExcludedCategories,
              category: row.category,
              dateType: row.date_type,
              expiryDate: row.expiry_date,
              nowMs,
              pickupDeadlineMs,
              listPricePaise: row.list_price_paise,
              pricePaise: row.current_price_paise,
              floorPaise: row.params.floorPaise,
              availableQty,
            },
          },
          this.policyConfig,
        );

        return {
          listingId: row.listing_id,
          shopName: row.shop_name?.trim() || 'Shop',
          shopBadge: shopBadgeForType(row.shop_type),
          productName: row.product_name,
          category: row.category,
          qty: availableQty,
          currentPricePaise: row.current_price_paise,
          listPricePaise: row.list_price_paise,
          totalLotPaise: availableQty * row.current_price_paise,
          eligible: match.eligible,
          matchQty: match.qty,
          lotValuePaise: match.lotValuePaise,
          reason: match.reason,
        };
      });

    return { listings };
  }

  /** List active/recent claimed orders belonging to a specific shop (for `/shop` handoff confirmation). */
  async listShopClaims(shopId: string): Promise<{ claims: PublicClaimView[] }> {
    const { claims } = await this.listPublicClaims();
    return { claims: claims.filter((c) => c.shopId === shopId) };
  }
}
