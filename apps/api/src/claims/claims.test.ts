import { existsSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { AccountId, PrivateKey, TransactionId } from '@hiero-ledger/sdk';
import {
  EscrowService,
  HederaEscrowCoordinator,
  type HederaEscrowTransport,
} from '@shelflife/escrow';
import { HederaSigner, type MirrorExchangeRate, type MirrorTransaction } from '@shelflife/hedera';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateUp } from '../db/migrate.js';
import { createDbPools, type DbPools } from '../db/pool.js';
import { createAppServer } from '../server.js';
import { ClaimsCoordinator } from './service.js';

function resolveTestDatabaseUrl(): string | undefined {
  const fromEnv = process.env['TEST_DATABASE_URL']?.trim();
  if (fromEnv) return fromEnv;

  const envPath = resolve(process.cwd(), '.env');
  if (!existsSync(envPath)) return undefined;
  for (const line of readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (trimmed.startsWith('TEST_DATABASE_URL=')) {
      const val = trimmed.slice('TEST_DATABASE_URL='.length).trim();
      return val || undefined;
    }
  }
  return undefined;
}

const TEST_DATABASE_URL = resolveTestDatabaseUrl();
if (process.env['CI'] === 'true' && !TEST_DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL must be configured in CI for claims integration tests');
}

const SAMPLE_JPEG_BASE64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]).toString(
  'base64',
);
const ADMIN_TOKEN = 'claims-test-admin-secret';

const TEST_EXCHANGE_RATE: MirrorExchangeRate = {
  current_rate: { cent_equivalent: 150_000, hbar_equivalent: 30_000, expiration_time: 1900000000 },
  next_rate: { cent_equivalent: 150_000, hbar_equivalent: 30_000, expiration_time: 1900003600 },
  timestamp: '1796550000.000000000',
};

describe.skipIf(!TEST_DATABASE_URL)(
  'Option B buyer claims, Hedera escrow, handoff release & timeout refund (§4.6, §4.11)',
  () => {
    let pools: DbPools | undefined;
    let server: Server | undefined;
    let baseUrl = '';
    let nowMs = Date.parse('2026-12-06T06:00:00.000Z');
    let shopId = '';
    let shopPin = '';
    let shopToken = '';
    let buyerId = '';
    let txSeq = 0;

    const escrowLedgers = new Map<string, MirrorTransaction[]>();
    const transferSubmissions: Array<{
      txId: string;
      escrowAccount: string;
      transfers: Array<{ account: string; amount: string }>;
    }> = [];

    beforeAll(async () => {
      if (!TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL required');
      const adminPools = createDbPools({
        writeUrl: TEST_DATABASE_URL,
        readUrl: TEST_DATABASE_URL,
      });
      try {
        await adminPools.writePool.query('DROP SCHEMA IF EXISTS test_claims CASCADE');
        await adminPools.writePool.query('CREATE SCHEMA test_claims');
      } finally {
        await adminPools.close();
      }

      pools = createDbPools({
        writeUrl: TEST_DATABASE_URL,
        readUrl: TEST_DATABASE_URL,
        poolOptions: { options: '-c search_path=test_claims,public' },
      });
      await migrateUp(pools.writePool);

      const shopAcct = '0.0.11747966';
      const buyerAcct = '0.0.11747967';
      const marketAcct = '0.0.11747969';
      const arbiterAcct = '0.0.11747971';

      const signer = new HederaSigner({
        accounts: {
          shop: { accountId: shopAcct, privateKey: PrivateKey.generateECDSA().toStringDer() },
          buyer: { accountId: buyerAcct, privateKey: PrivateKey.generateECDSA().toStringDer() },
          market: { accountId: marketAcct, privateKey: PrivateKey.generateECDSA().toStringDer() },
          arbiter: { accountId: arbiterAcct, privateKey: PrivateKey.generateECDSA().toStringDer() },
        },
        perTxMaxTinybars: 30_000_000_000n,
        rolePerTxMaxTinybars: { market: 200_000_000n },
        perTxMaxUsdcUnits: 50_000_000n,
        perOrderMaxPaise: 500_000,
        maxFeeBps: 500,
        escrowPaused: false,
      });

      const escrowService = new EscrowService(pools.writePool);
      const mockTransport: HederaEscrowTransport = {
        freezeTransaction: (tx, payerAccountId) => {
          if (!tx.transactionId) {
            tx.setTransactionId(TransactionId.generate(AccountId.fromString(payerAccountId)));
          }
          return tx.setNodeAccountIds([AccountId.fromString('0.0.3')]).freeze();
        },
        submitAccountCreate: () => {
          txSeq += 1;
          const accountId = `0.0.1999${String(txSeq).padStart(3, '0')}`;
          escrowLedgers.set(accountId, []);
          return Promise.resolve({
            accountId,
            transactionId: `${marketAcct}-1796560000-${String(txSeq).padStart(9, '0')}`,
            feeChargedTinybars: 80_000_000n,
          });
        },
        submitTokenAssociate: () => {
          txSeq += 1;
          return Promise.resolve({
            transactionId: `${marketAcct}-1796560001-${String(txSeq).padStart(9, '0')}`,
            feeChargedTinybars: 50_000_000n,
          });
        },
        submitTransfer: (tx) => {
          txSeq += 1;
          const txId = `0.0.1999000-1796560002-${String(txSeq).padStart(9, '0')}`;
          const list: Array<{ account: string; amount: string }> = [];
          let escrowAccount = '';
          for (const [acct, amt] of tx.hbarTransfers) {
            const id = acct.toString();
            const val = amt.toTinybars();
            if (val.isNegative()) escrowAccount = id;
            list.push({ account: id, amount: val.toString() });
          }
          transferSubmissions.push({ txId, escrowAccount, transfers: list });
          return Promise.resolve({ transactionId: txId });
        },
        fetchAccountTransactions: (accountId) =>
          Promise.resolve(escrowLedgers.get(accountId) ?? []),
        fetchTransactionById: () => Promise.resolve([]),
        fetchTransactionReceipt: () => Promise.resolve({ status: 'SUCCESS' }),
      };

      const coordinator = new HederaEscrowCoordinator({
        escrowService,
        signer,
        transport: mockTransport,
        mirrorPollAttempts: 1,
        mirrorPollIntervalMs: 0,
      });

      const claimsCoordinator = new ClaimsCoordinator({
        writePool: pools.writePool,
        readPool: pools.readPool,
        mirrorNode: {
          fetchNetworkExchangeRate: () => Promise.resolve(TEST_EXCHANGE_RATE),
          fetchAccountTransactions: (acct) => Promise.resolve(escrowLedgers.get(acct) ?? []),
        },
        coordinator,
        signer,
        fundEscrowInHbar: (input) => {
          signer.allowDestination(input.escrowAccountId);
          signer.authorize({
            requestingService: 'test-buyer-fund',
            reason: `fund:${input.orderId}`,
            role: 'buyer',
            txType: 'crypto_transfer',
            destination: input.escrowAccountId,
            asset: 'HBAR',
            amountBaseUnits: input.amountTinybars,
            inrPerUsd: input.inrPerUsd,
            orderAmountPaise: input.orderAmountPaise,
            orderId: input.orderId,
            isEscrowOperation: true,
          });
          txSeq += 1;
          const fundTxId = `${input.buyerAccountId}-1796560000-${String(txSeq).padStart(9, '0')}`;
          const existing = escrowLedgers.get(input.escrowAccountId) ?? [];
          existing.push({
            transaction_id: fundTxId,
            consensus_timestamp: `1796560000.${String(txSeq).padStart(9, '0')}`,
            result: 'SUCCESS',
            name: 'CRYPTOTRANSFER',
            transfers: [
              { account: input.buyerAccountId, amount: Number(-input.amountTinybars) },
              { account: input.escrowAccountId, amount: Number(input.amountTinybars) },
            ],
          });
          escrowLedgers.set(input.escrowAccountId, existing);
          return Promise.resolve({ txId: fundTxId });
        },
        inrPerUsd: '85',
        ourAccounts: new Set([buyerAcct, marketAcct]),
        handoffCodeSecret: 'test-handoff-hmac-secret',
        network: 'testnet',
        mirrorPollAttempts: 2,
        mirrorPollIntervalMs: 0,
        nowMs: () => nowMs,
      });

      const app = createAppServer({
        writePool: pools.writePool,
        readPool: pools.readPool,
        adminToken: ADMIN_TOKEN,
        claimsCoordinator,
        network: 'testnet',
        nowMs: () => nowMs,
      });
      server = app;
      await new Promise<void>((resListen) => {
        app.listen(0, '127.0.0.1', () => {
          resListen();
        });
      });
      const addr = app.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${String(addr.port)}`;

      // Onboard & approve team_demo shop + log in
      const sRes = await fetch(`${baseUrl}/shops`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shopName: 'Demo Kirana Shop',
          shopType: 'team_demo',
          fssaiLicence: 'none (team demo shop)',
          upiId: 'demokirana@okaxis',
          floorPolicy: {
            minFloorPaise: 5000,
            defaultFloorPaise: 10000,
            defaultStartDiscountBps: 2000,
            maxStartDiscountBps: 7000,
            defaultSteepness: 100,
          },
        }),
      });
      shopId = ((await sRes.json()) as { shop: { id: string } }).shop.id;
      const sApprove = await fetch(`${baseUrl}/admin/shops/${shopId}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      });
      const sPin = ((await sApprove.json()) as { pin: string }).pin;
      shopPin = sPin;
      const sLogin = await fetch(`${baseUrl}/shops/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId, pin: sPin }),
      });
      shopToken = ((await sLogin.json()) as { token: string }).token;

      // Onboard & approve team_demo buyer
      const bRes = await fetch(`${baseUrl}/buyers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Team Demo Hostel',
          type: 'hostel',
          buyerType: 'team_demo',
          hederaAccount: buyerAcct,
          rules: {
            categories: ['bakery', 'staples'],
            maxPricePerUnitPaise: 22_000, // Rs 220 max per unit
            minQty: 5,
            dailyBudgetPaise: 150_000, // Rs 1,500 daily cap
          },
        }),
      });
      expect(bRes.status).toBe(201);
      const bJson = (await bRes.json()) as { buyer: { id: string; badge: string; status: string } };
      expect(bJson.buyer.badge).toBe('Team demo buyer');
      expect(bJson.buyer.status).toBe('pending');
      buyerId = bJson.buyer.id;

      // Second team_demo buyer blocked (409); unauthenticated approve rejected (401)
      expect(
        (
          await fetch(`${baseUrl}/buyers`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: 'Dup Demo Buyer',
              type: 'ngo',
              buyerType: 'team_demo',
              rules: {
                categories: ['staples'],
                maxPricePerUnitPaise: 20_000,
                minQty: 1,
                dailyBudgetPaise: 200_000,
              },
            }),
          })
        ).status,
      ).toBe(409);
      expect(
        (await fetch(`${baseUrl}/admin/buyers/${buyerId}/approve`, { method: 'POST' })).status,
      ).toBe(401);

      const bApprove = await fetch(`${baseUrl}/admin/buyers/${buyerId}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      });
      expect(bApprove.status).toBe(200);
      expect(
        ((await bApprove.json()) as { buyer: { status: string; badge: string } }).buyer,
      ).toMatchObject({
        status: 'active',
        badge: 'Team demo buyer',
      });
    });

    afterAll(async () => {
      if (server) {
        const running = server;
        await new Promise<void>((resClose, rejClose) => {
          running.close((err) => {
            if (err) rejClose(err);
            else resClose();
          });
        });
      }
      if (pools) {
        await pools.writePool
          .query('DROP SCHEMA IF EXISTS test_claims CASCADE')
          .catch(() => undefined);
        await pools.close();
      }
    });

    it('matches descending price only within rules/min lot/budget, issues hashed code, releases only on valid code, and refunds on timeout', async () => {
      if (!pools) throw new Error('pools not initialized');

      // 1) Create a pilot buyer + small snacks lot below RAIL_B_MIN_ORDER_PAISE (5 * 16,000 = 80,000 < 100,000):
      //    Real/pilot buyers MUST keep the Rs 1,000 minimum -> NOT claimed
      const pilotBuyerCreate = await fetch(`${baseUrl}/buyers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Pilot Snacks Hostel',
          type: 'hostel',
          buyerType: 'pilot',
          hederaAccount: '0.0.555999',
          rules: {
            categories: ['snacks'],
            maxPricePerUnitPaise: 22_000,
            minQty: 1,
            dailyBudgetPaise: 500_000,
          },
        }),
      });
      expect(pilotBuyerCreate.status).toBe(201);
      const pilotBuyerId = ((await pilotBuyerCreate.json()) as { buyer: { id: string } }).buyer.id;
      await fetch(`${baseUrl}/admin/buyers/${pilotBuyerId}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      });

      await fetch(`${baseUrl}/batches`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${shopToken}` },
        body: JSON.stringify({
          shopId,
          productName: 'Small Cookies Lot',
          category: 'snacks',
          expiryDate: '2026-12-10',
          dateType: 'best_before',
          qty: 5,
          listPricePaise: 20_000, // starts at 16,000 -> total 80,000 < 100,000
          photoBase64: SAMPLE_JPEG_BASE64,
          capturedBy: 'DemoShop',
          confirmed: true,
        }),
      });

      const pilotMatchesRes = await fetch(`${baseUrl}/buyers/${pilotBuyerId}/matches`);
      const pilotMatches = (await pilotMatchesRes.json()) as {
        listings: Array<{ productName: string; eligible: boolean; reason: string }>;
      };
      const cookiesForPilot = pilotMatches.listings.find(
        (l) => l.productName === 'Small Cookies Lot',
      );
      expect(cookiesForPilot?.eligible).toBe(false);
      expect(cookiesForPilot?.reason).toContain('below RAIL_B_MIN_ORDER_PAISE');

      // 2) Eligible bulk lot starting ABOVE buyer max: listPrice 35,000 -> starts at 28,000 > 22,000 buyer max
      const bulkRes = await fetch(`${baseUrl}/batches`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${shopToken}` },
        body: JSON.stringify({
          shopId,
          productName: 'Wholesale Atta 5kg',
          category: 'staples',
          expiryDate: '2026-12-08', // delists 2026-12-07T18:00+05:30 = 2026-12-07T12:30Z
          dateType: 'best_before',
          qty: 5,
          listPricePaise: 35_000, // initial price 28,000; floor 10,000
          photoBase64: SAMPLE_JPEG_BASE64,
          capturedBy: 'DemoShop',
          confirmed: true,
        }),
      });
      expect(bulkRes.status).toBe(201);

      // Tick at t=0: price is 28,000 > buyer max 22,000 -> ZERO claims
      const tick1Res = await fetch(`${baseUrl}/admin/claims/run-tick`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      });
      const tick1 = (await tick1Res.json()) as { createdClaims: unknown[] };
      expect(tick1.createdClaims.length).toBe(0);

      // Advance clock so price drops below 22,000 while lot >= 100,000 (~25.4% through window -> ~20,888 paise * 5)
      nowMs = Date.parse('2026-12-06T13:45:00.000Z');
      const tick2Res = await fetch(`${baseUrl}/admin/claims/run-tick`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      });
      const tick2Raw = await tick2Res.text();
      expect(tick2Res.status, tick2Raw).toBe(200);
      const tick2 = JSON.parse(tick2Raw) as {
        createdClaims: Array<{
          orderId: string;
          qty: number;
          pricePaise: number;
          totalPaise: number;
          escrowState: string;
          fundingTxId: string;
        }>;
      };
      expect(tick2.createdClaims.length, tick2Raw).toBe(1);
      const claim1 = tick2.createdClaims[0];
      expect(claim1?.qty).toBe(5);
      expect(claim1?.pricePaise).toBeLessThanOrEqual(22_000);
      expect(claim1?.totalPaise).toBeGreaterThanOrEqual(100_000);
      expect(claim1?.escrowState).toBe('Claimed');
      expect(claim1?.fundingTxId).toBeTruthy();

      // Re-running tick creates NO duplicate claim for the already-claimed listing quantity
      const tick3Res = await fetch(`${baseUrl}/admin/claims/run-tick`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      });
      expect(((await tick3Res.json()) as { createdClaims: unknown[] }).createdClaims.length).toBe(
        0,
      );

      // Verify only code_hash is stored in DB handoffs (no plaintext code in DB or GET /claims)
      const handoffDb = await pools.readPool.query<{ code_hash: string }>(
        'SELECT code_hash FROM handoffs WHERE order_id = $1',
        [claim1?.orderId],
      );
      expect(handoffDb.rows[0]?.code_hash).toMatch(/^[a-f0-9]{64}$/);

      // /buyers/:id/orders returns the 6-digit pickup code while /claims never exposes it
      const buyerOrdersRes = await fetch(`${baseUrl}/buyers/${buyerId}/orders`);
      const buyerOrders = (await buyerOrdersRes.json()) as {
        orders: Array<{ orderId: string; pickupCode: string | null }>;
      };
      const pickupCode = buyerOrders.orders.find((o) => o.orderId === claim1?.orderId)?.pickupCode;
      expect(pickupCode).toMatch(/^\d{6}$/);

      const publicClaimsRaw = await (await fetch(`${baseUrl}/claims`)).text();
      expect(publicClaimsRaw).not.toContain(pickupCode ?? 'NONE');
      expect(publicClaimsRaw).toContain('Team demo buyer');
      expect(publicClaimsRaw).toContain('Team demo shop');

      // Budget cap enforcement: remaining budget = 150,000 - claim1.totalPaise (< 50,000),
      // so another Rs 1,000 listing cannot be claimed by this buyer
      await fetch(`${baseUrl}/batches`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${shopToken}` },
        body: JSON.stringify({
          shopId,
          productName: 'Budget Blocking Lot',
          category: 'staples',
          expiryDate: '2026-12-09',
          dateType: 'best_before',
          qty: 5,
          listPricePaise: 25_000, // starts at 20,000 -> total 100,000 > remaining budget
          floorPaise: 20_000,
          photoBase64: SAMPLE_JPEG_BASE64,
          capturedBy: 'DemoShop',
          confirmed: true,
        }),
      });
      const overBudgetTick = (await (
        await fetch(`${baseUrl}/admin/claims/run-tick`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
        })
      ).json()) as { createdClaims: unknown[] };
      expect(overBudgetTick.createdClaims.length).toBe(0);

      // Invalid pickup code is rejected (403) and NEVER releases funds
      const wrongCodeRes = await fetch(`${baseUrl}/orders/${claim1?.orderId ?? ''}/handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${shopToken}` },
        body: JSON.stringify({ pickupCode: '000000' }),
      });
      expect(wrongCodeRes.status).toBe(403);
      expect(transferSubmissions.length).toBe(0);

      // Valid pickup code confirms handoff & executes ONE atomic release transfer (shop + market fee)
      const validCodeRes = await fetch(`${baseUrl}/orders/${claim1?.orderId ?? ''}/handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${shopToken}` },
        body: JSON.stringify({ pickupCode, buyerConfirmed: true }),
      });
      expect(validCodeRes.status).toBe(200);
      const releasedBody = (await validCodeRes.json()) as {
        escrowState: string;
        releaseTxId: string;
        feeAmount: string;
        shopAmount: string;
      };
      expect(releasedBody.escrowState).toBe('Released');
      expect(releasedBody.releaseTxId).toBeTruthy();
      expect(BigInt(releasedBody.feeAmount)).toBeGreaterThan(0n);
      expect(transferSubmissions.length).toBe(1);
      expect(transferSubmissions[0]?.transfers.some((t) => t.account === '0.0.11747966')).toBe(
        true,
      );
      expect(transferSubmissions[0]?.transfers.some((t) => t.account === '0.0.11747969')).toBe(
        true,
      );

      // Re-submitting the pickup code after release must NOT double-release (409 Conflict)
      const secondReleaseRes = await fetch(`${baseUrl}/orders/${claim1?.orderId ?? ''}/handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${shopToken}` },
        body: JSON.stringify({ pickupCode, buyerConfirmed: true }),
      });
      expect(secondReleaseRes.status).toBe(409);
      expect(transferSubmissions.length).toBe(1);

      // /buyers/:id/matches shows why remaining listings are eligible or blocked
      const matchesRes = await fetch(`${baseUrl}/buyers/${buyerId}/matches`);
      expect(matchesRes.status).toBe(200);
      const matchesBody = (await matchesRes.json()) as {
        listings: Array<{ productName: string; eligible: boolean; reason: string }>;
      };
      expect(
        matchesBody.listings.some((l) => l.productName === 'Small Cookies Lot' && !l.eligible),
      ).toBe(true);
      expect(
        matchesBody.listings.some((l) => l.productName === 'Budget Blocking Lot' && !l.eligible),
      ).toBe(true);

      // Verify internalDemoOrder fee & decision outbox events were recorded
      const outboxRes = await pools.readPool.query<{
        event: string;
        payload: Record<string, unknown>;
      }>(
        "SELECT event, payload FROM ledger_outbox WHERE event IN ('buyer_claim_matched', 'escrow_fee_collected', 'order_sale_settled')",
      );
      const feeEvt = outboxRes.rows.find((r) => r.event === 'escrow_fee_collected');
      expect(feeEvt?.payload['internalDemoOrder']).toBe(true);
      expect(feeEvt?.payload['buyerAccount']).toBe('0.0.11747967');

      // 3) Timeout refund test: advance IST day to reset buyer budget, trigger via POST /buyers/:id/run, then pass deadline
      nowMs = Date.parse('2026-12-07T19:00:00.000Z'); // 2026-12-08 00:30 IST (new IST day)
      const claimBeforeTimeoutRes = await fetch(`${baseUrl}/buyers/${buyerId}/run`, {
        method: 'POST',
      });
      const claimTimeout = (await claimBeforeTimeoutRes.json()) as {
        createdClaims: Array<{ orderId: string }>;
      };
      expect(claimTimeout.createdClaims.length).toBe(1);
      const secondOrderId = claimTimeout.createdClaims[0]?.orderId ?? '';

      // Advance past 2026-12-09 best_before pickup deadline (2026-12-08T16:30Z = 22:00 IST Dec 8)
      nowMs = Date.parse('2026-12-08T17:00:00.000Z');
      const refundRes = await fetch(`${baseUrl}/admin/claims/refund-expired`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      });
      expect(refundRes.status).toBe(200);
      expect(((await refundRes.json()) as { refunded: number }).refunded).toBe(1);

      const finalClaims = (await (await fetch(`${baseUrl}/claims`)).json()) as {
        claims: Array<{ orderId: string; escrowState: string; refundTxId: string | null }>;
      };
      const refundedClaim = finalClaims.claims.find((c) => c.orderId === secondOrderId);
      expect(refundedClaim?.escrowState).toBe('Refunded');
      expect(refundedClaim?.refundTxId).toBeTruthy();

      // 4) Internal demo exemption: team_demo shop + team_demo buyer IS exempt from RAIL_B_MIN_ORDER_PAISE.
      //    Start above buyer max (29,000 * 0.8 = 23,200 > 22,000) so POST /batches doesn't claim yet,
      //    then decay below max while lot remains < Rs 1,000 (floor 14,500 * 5 = 72,500 < 100,000).
      nowMs = Date.parse('2026-12-09T19:00:00.000Z'); // 2026-12-10 00:30 IST
      // Re-login after clock advance past initial session TTL
      const reloginRes = await fetch(`${baseUrl}/shops/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId, pin: shopPin }),
      });
      expect(reloginRes.status).toBe(200);
      shopToken = ((await reloginRes.json()) as { token: string }).token;

      const miniBatchRes = await fetch(`${baseUrl}/batches`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${shopToken}` },
        body: JSON.stringify({
          shopId,
          productName: 'Internal Mini Bread Lot',
          category: 'bakery',
          expiryDate: '2026-12-12',
          dateType: 'best_before',
          qty: 5,
          listPricePaise: 29_000, // starts at 23,200 > 22,000; floor 14,500
          floorPaise: 14_500,
          photoBase64: SAMPLE_JPEG_BASE64,
          capturedBy: 'DemoShop',
          confirmed: true,
        }),
      });
      expect(miniBatchRes.status).toBe(201);
      // Allow async on-listing processAutoClaims tick (no-op at 23,200 > 22,000) to settle
      await fetch(`${baseUrl}/admin/claims/run-tick`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      });

      // Advance clock so price decays <= 22,000 (lot < 100,000)
      nowMs = Date.parse('2026-12-10T07:00:00.000Z');
      const demoMatches = (await (await fetch(`${baseUrl}/buyers/${buyerId}/matches`)).json()) as {
        listings: Array<{
          productName: string;
          eligible: boolean;
          lotValuePaise: number;
          reason: string;
        }>;
      };
      const miniBread = demoMatches.listings.find(
        (l) => l.productName === 'Internal Mini Bread Lot',
      );
      expect(miniBread?.eligible).toBe(true);
      expect(miniBread?.lotValuePaise).toBeLessThan(100_000);
      expect(miniBread?.reason).toContain('internal demo order: minimum not applied');

      const exemptRunRes = await fetch(`${baseUrl}/buyers/${buyerId}/run`, { method: 'POST' });
      const exemptRun = (await exemptRunRes.json()) as {
        createdClaims: Array<{ totalPaise: number; escrowState: string; reason: string }>;
      };
      expect(exemptRun.createdClaims.length).toBe(1);
      expect(exemptRun.createdClaims[0]?.totalPaise).toBeLessThan(100_000);
      expect(exemptRun.createdClaims[0]?.escrowState).toBe('Claimed');
      expect(exemptRun.createdClaims[0]?.reason).toContain(
        'internal demo order: minimum not applied',
      );

      // 5) test_entry exclusion: marking a pilot buyer & shop as test_entry excludes them from counts, listings, and matches
      const testShopCreate = await fetch(`${baseUrl}/shops`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shopName: 'Stale Dev Shop',
          shopType: 'pilot',
          fssaiLicence: '99887766554433',
          upiId: 'devshop@okicici',
        }),
      });
      const devShopId = ((await testShopCreate.json()) as { shop: { id: string } }).shop.id;
      const devApprove = (await (
        await fetch(`${baseUrl}/admin/shops/${devShopId}/approve`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
        })
      ).json()) as { pin: string };
      const devToken = (
        (await (
          await fetch(`${baseUrl}/shops/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ shopId: devShopId, pin: devApprove.pin }),
          })
        ).json()) as { token: string }
      ).token;
      await fetch(`${baseUrl}/batches`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${devToken}` },
        body: JSON.stringify({
          shopId: devShopId,
          productName: 'Dev Hidden Biscuit',
          category: 'snacks',
          expiryDate: '2026-12-12',
          dateType: 'best_before',
          qty: 5,
          listPricePaise: 10_000,
          photoBase64: SAMPLE_JPEG_BASE64,
          capturedBy: 'Dev',
          confirmed: true,
        }),
      });

      const markShopRes = await fetch(`${baseUrl}/admin/shops/${devShopId}/test-entry`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      });
      expect(markShopRes.status).toBe(200);
      const markBuyerRes = await fetch(`${baseUrl}/admin/buyers/${pilotBuyerId}/test-entry`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      });
      expect(markBuyerRes.status).toBe(200);

      const shopsPublic = (await (await fetch(`${baseUrl}/shops`)).json()) as {
        pilotCount: number;
        testEntryCount: number;
        testEntries: Array<{ id: string }>;
      };
      expect(shopsPublic.pilotCount).toBe(0);
      expect(shopsPublic.testEntryCount).toBe(1);
      expect(shopsPublic.testEntries[0]?.id).toBe(devShopId);

      const buyersPublic = (await (await fetch(`${baseUrl}/buyers`)).json()) as {
        pilotCount: number;
        testEntryCount: number;
      };
      expect(buyersPublic.pilotCount).toBe(0);
      expect(buyersPublic.testEntryCount).toBe(1);

      const publicListings = (await (await fetch(`${baseUrl}/listings`)).json()) as {
        listings: Array<{ productName: string }>;
      };
      expect(publicListings.listings.some((l) => l.productName === 'Dev Hidden Biscuit')).toBe(
        false,
      );
    });
  },
);
