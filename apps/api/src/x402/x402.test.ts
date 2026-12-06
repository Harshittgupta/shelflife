import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Server } from 'node:http';
import {
  AccountId,
  Client,
  Hbar,
  PrivateKey,
  Transaction,
  TransactionId,
  TransferTransaction,
} from '@hiero-ledger/sdk';
import {
  decodePaymentRequiredHeader,
  decodePaymentResponseHeader,
  decodePaymentSignatureHeader,
  encodePaymentResponseHeader,
  encodePaymentSignatureHeader,
} from '@x402/core/http';
import type { PaymentPayload } from '@x402/core/types';
import { HBAR_ASSET_ID } from '@x402/hedera';
import {
  HEDERA_COIN_TYPE,
  encodeEnsip31HederaPaymentPreferences,
  hederaIdToLongZeroHex,
  type EnsReadClient,
} from '@shelflife/ens';
import {
  HederaSigner,
  SHOPPER_SERVICE_ACCOUNT_ID,
  SHOPPER_SERVICE_MAX_TINYBARS,
  TESTNET_USDC_TOKEN_ID,
  assertNoPiiPayload,
  summarizeRevenueAndCosts,
  toMirrorTransactionId,
  type MirrorTransaction,
} from '@shelflife/hedera';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_BLOCKY402_FEE_PAYER,
  DEFAULT_FORECAST_PRICE_USDC_UNITS,
  DEFAULT_QUOTE_PRICE_TINYBARS,
  X402Service,
  createAppServer,
  migrateUp,
  parseOurAccountsSet,
  runShopperDoubleChargeAudit,
  runX402SelfTest,
} from '../index.js';
import { payByEns } from './pay-by-ens.js';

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
  throw new Error('TEST_DATABASE_URL must be configured in CI for x402 API tests');
}

async function buildSignedUsdcPaymentHeaderAsync(params: {
  payerAccountId: string;
  payerKey: PrivateKey;
  payToAccountId: string;
  feePayerAccountId: string;
  amountUsdcUnits: bigint;
}): Promise<{ encodedHeader: string; txId: string }> {
  const tx = new TransferTransaction()
    .addTokenTransfer(TESTNET_USDC_TOKEN_ID, params.payerAccountId, -params.amountUsdcUnits)
    .addTokenTransfer(TESTNET_USDC_TOKEN_ID, params.payToAccountId, params.amountUsdcUnits)
    .setNodeAccountIds([AccountId.fromString('0.0.3')])
    .setTransactionId(TransactionId.generate(AccountId.fromString(params.feePayerAccountId)))
    .freeze();
  await tx.sign(params.payerKey);
  const txBytesB64 = Buffer.from(await tx.toBytesAsync()).toString('base64');
  const txId = tx.transactionId?.toString() ?? '';

  const payload: PaymentPayload = {
    x402Version: 2,
    resource: {
      url: 'http://localhost/quote',
      description: 'quote',
      mimeType: 'application/json',
    },
    accepted: {
      scheme: 'exact',
      network: 'hedera:testnet',
      asset: TESTNET_USDC_TOKEN_ID,
      amount: params.amountUsdcUnits.toString(),
      payTo: params.payToAccountId,
      maxTimeoutSeconds: 120,
      extra: {
        feePayer: params.feePayerAccountId,
        assetTransferMethod: 'cryptoTransfer',
      },
    },
    payload: { transaction: txBytesB64 },
  };
  return {
    encodedHeader: encodePaymentSignatureHeader(payload),
    txId,
  };
}

async function buildSignedHbarPaymentHeaderAsync(params: {
  payerAccountId: string;
  payerKey: PrivateKey;
  payToAccountId: string;
  feePayerAccountId: string;
  amountTinybars: bigint;
}): Promise<{ encodedHeader: string; txId: string }> {
  const tx = new TransferTransaction()
    .addHbarTransfer(params.payerAccountId, Hbar.fromTinybars((-params.amountTinybars).toString()))
    .addHbarTransfer(params.payToAccountId, Hbar.fromTinybars(params.amountTinybars.toString()))
    .setNodeAccountIds([AccountId.fromString('0.0.3')])
    .setTransactionId(TransactionId.generate(AccountId.fromString(params.feePayerAccountId)))
    .freeze();
  await tx.sign(params.payerKey);
  const txBytesB64 = Buffer.from(await tx.toBytesAsync()).toString('base64');
  const txId = tx.transactionId?.toString() ?? '';

  const payload: PaymentPayload = {
    x402Version: 2,
    resource: {
      url: 'http://localhost/quote',
      description: 'quote',
      mimeType: 'application/json',
    },
    accepted: {
      scheme: 'exact',
      network: 'hedera:testnet',
      asset: HBAR_ASSET_ID,
      amount: params.amountTinybars.toString(),
      payTo: params.payToAccountId,
      maxTimeoutSeconds: 120,
      extra: {
        feePayer: params.feePayerAccountId,
        assetTransferMethod: 'cryptoTransfer',
      },
    },
    payload: { transaction: txBytesB64 },
  };
  return {
    encodedHeader: encodePaymentSignatureHeader(payload),
    txId,
  };
}

describe.skipIf(!TEST_DATABASE_URL)(
  'x402 /forecast, /quote, and shopper audit integration (§4.8)',
  () => {
    let pool: Pool | undefined;
    let server: Server | undefined;
    let baseUrl = '';

    const marketAccountId = '0.0.11747969';
    const internalBuyerAccount = '0.0.11747967';
    const outsideCallerAccount = '0.0.11727234';
    const internalBuyerKey = PrivateKey.generateECDSA();
    const outsideCallerKey = PrivateKey.generateECDSA();

    const mirrorStore = new Map<string, MirrorTransaction[]>();
    let settleCount = 0;

    const thinShopLabel = 'thin-kirana.shelflife.eth';
    const richShopLabel = 'rich-kirana.shelflife.eth';
    let x402Service: X402Service;

    beforeAll(async () => {
      if (!TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL required');

      const adminPool = new Pool({ connectionString: TEST_DATABASE_URL });
      try {
        await adminPool.query('DROP SCHEMA IF EXISTS test_x402 CASCADE');
        await adminPool.query('CREATE SCHEMA test_x402');
      } finally {
        await adminPool.end();
      }

      pool = new Pool({
        connectionString: TEST_DATABASE_URL,
        options: '-c search_path=test_x402,public',
      });

      await migrateUp(pool);

      // Seed active shops: thinShop (<5 samples) & richShop (6 completed samples)
      const thinShopRes = await pool.query<{ id: string }>(
        `INSERT INTO shops (ens_label, upi_vpa, fssai_licence, status, approved_by, approved_at)
         VALUES ($1, 'thin@upi', 'FSSAI-THIN', 'active', 'team', now())
         RETURNING id`,
        [thinShopLabel],
      );
      const richShopRes = await pool.query<{ id: string }>(
        `INSERT INTO shops (ens_label, upi_vpa, fssai_licence, status, approved_by, approved_at)
         VALUES ($1, 'rich@upi', 'FSSAI-RICH', 'active', 'team', now())
         RETURNING id`,
        [richShopLabel],
      );
      const prodRes = await pool.query<{ id: string }>(
        `INSERT INTO products (gtin, name, category) VALUES ('8900000000001', 'Atta 5kg', 'staples') RETURNING id`,
      );
      const buyerRes = await pool.query<{ id: string }>(
        `INSERT INTO buyers (type, daily_limit_paise, verified) VALUES ('household', 500000, true) RETURNING id`,
      );

      const thinShopId = thinShopRes.rows[0]?.id ?? '';
      const richShopId = richShopRes.rows[0]?.id ?? '';
      const productId = prodRes.rows[0]?.id ?? '';
      const buyerId = buyerRes.rows[0]?.id ?? '';

      // 2 samples for thinShop (insufficient history < 5)
      for (let i = 0; i < 2; i += 1) {
        const bRes = await pool.query<{ id: string }>(
          `INSERT INTO batches (shop_id, product_id, expiry_date, date_type, qty, photo_ref, captured_by)
           VALUES ($1, $2, '2026-12-20', 'best_before', 5, 'pg:photo:thin', 'owner')
           RETURNING id`,
          [thinShopId, productId],
        );
        await pool.query(
          `INSERT INTO listings (batch_id, list_price_paise, params, current_price_paise, status)
           VALUES ($1, 10000, '{"floorRatio":0.3,"steepness":1.5}'::jsonb, 8000, 'active')`,
          [bRes.rows[0]?.id ?? ''],
        );
      }

      // 6 completed samples for richShop (sufficient history >= 5)
      for (let i = 0; i < 6; i += 1) {
        const bRes = await pool.query<{ id: string }>(
          `INSERT INTO batches (shop_id, product_id, expiry_date, date_type, qty, photo_ref, captured_by)
           VALUES ($1, $2, '2026-12-20', 'best_before', 10, 'pg:photo:rich', 'owner')
           RETURNING id`,
          [richShopId, productId],
        );
        const lRes = await pool.query<{ id: string }>(
          `INSERT INTO listings (batch_id, list_price_paise, params, current_price_paise, status)
           VALUES ($1, 10000, '{"floorRatio":0.3,"steepness":1.5}'::jsonb, 8000, 'active')
           RETURNING id`,
          [bRes.rows[0]?.id ?? ''],
        );
        await pool.query(
          `INSERT INTO orders (listing_id, buyer_id, qty, price_paise, inr_per_usd, asset, amount_base_units, rail, status, deadline)
           VALUES ($1, $2, 6, 8000, 85.000000, 'INR', 48000, 'upi_direct', 'Released', now() + interval '1 day')`,
          [lRes.rows[0]?.id ?? '', buyerId],
        );
      }

      x402Service = new X402Service({
        writePool: pool,
        readPool: pool,
        marketAccountId,
        priceUsdcUnits: DEFAULT_FORECAST_PRICE_USDC_UNITS,
        ourAccounts: parseOurAccountsSet({
          OUR_ACCOUNTS: `${internalBuyerAccount}, ${marketAccountId}`,
        }),
        mirrorPollAttempts: 2,
        mirrorPollIntervalMs: 0,
        sleep: () => Promise.resolve(),
        nowMs: () => Date.parse('2026-12-06T00:00:00.000Z'),
        mirrorNode: {
          fetchTransactionById(txId: string) {
            return Promise.resolve(mirrorStore.get(toMirrorTransactionId(txId)) ?? []);
          },
        },
        facilitator: {
          verify() {
            return Promise.resolve({ isValid: true });
          },
          settle(payload) {
            settleCount += 1;
            const rawB64 = payload.payload['transaction'];
            if (typeof rawB64 !== 'string') {
              return Promise.resolve({
                success: false,
                transaction: '',
                network: 'hedera:testnet' as const,
                errorReason: 'missing_tx',
              });
            }
            const parsedTx = Transaction.fromBytes(Buffer.from(rawB64, 'base64'));
            if (!(parsedTx instanceof TransferTransaction)) {
              throw new Error('Expected TransferTransaction in mock settle');
            }
            const txId = parsedTx.transactionId?.toString() ?? '';
            const normId = toMirrorTransactionId(txId);
            const tokenTransfers: Array<{ token_id: string; account: string; amount: number }> = [];
            for (const [tid, acctMap] of parsedTx.tokenTransfers) {
              for (const [acct, amt] of acctMap) {
                tokenTransfers.push({
                  token_id: tid.toString(),
                  account: acct.toString(),
                  amount: Number(amt.toString()),
                });
              }
            }
            const hbarTransfers: Array<{ account: string; amount: number }> = [];
            for (const [acct, amt] of parsedTx.hbarTransfers) {
              hbarTransfers.push({
                account: acct.toString(),
                amount: Number(amt.toTinybars().toString()),
              });
            }
            if (hbarTransfers.length > 0) {
              hbarTransfers.push({ account: DEFAULT_BLOCKY402_FEE_PAYER, amount: -500_000 });
            }
            mirrorStore.set(normId, [
              {
                transaction_id: txId,
                consensus_timestamp: '1796500000.000000001',
                result: 'SUCCESS',
                name: 'CRYPTOTRANSFER',
                transfers: hbarTransfers,
                token_transfers: tokenTransfers,
              },
            ]);
            return Promise.resolve({
              success: true,
              transaction: txId,
              network: 'hedera:testnet' as const,
            });
          },
        },
      });

      server = createAppServer({
        writePool: pool,
        readPool: pool,
        x402: x402Service,
      });

      await new Promise<void>((resolveListen) => {
        server?.listen(0, '127.0.0.1', () => {
          const addr = server?.address();
          if (addr && typeof addr === 'object') {
            baseUrl = `http://127.0.0.1:${String(addr.port)}`;
          }
          resolveListen();
        });
      });
    });

    beforeEach(async () => {
      settleCount = 0;
      if (pool) {
        await x402Service.setSalesPaused(false, null);
      }
    });

    afterAll(async () => {
      if (server) {
        await new Promise<void>((res) => {
          server?.close(() => {
            res();
          });
        });
      }
      if (pool) {
        await pool.query('DROP SCHEMA IF EXISTS test_x402 CASCADE').catch(() => undefined);
        await pool.end();
      }
    });

    it('returns free insufficient-history response on GET /forecast without charging 402', async () => {
      const res = await fetch(`${baseUrl}/forecast?shop=${thinShopLabel}&date=2026-12-07`);
      expect(res.status).toBe(200);
      expect(res.headers.get('PAYMENT-REQUIRED')).toBeNull();
      const body = (await res.json()) as Record<string, unknown>;
      expect(body['charged']).toBe(false);
      expect(body['sufficientHistory']).toBe(false);
      expect(body['status']).toBe('insufficient_history');
      expect(settleCount).toBe(0);
    });

    it('rejects invalid /quote and /forecast inputs cleanly with 400 before ever returning 402 or charging', async () => {
      const badQuote1 = await fetch(
        `${baseUrl}/quote?listPricePaise=0&category=dairy&dateType=use_by&expiryDate=2026-12-10`,
      );
      expect(badQuote1.status).toBe(400);
      expect(badQuote1.headers.get('PAYMENT-REQUIRED')).toBeNull();

      const badQuote2 = await fetch(
        `${baseUrl}/quote?listPricePaise=5000&category=dairy&dateType=invalid_type&expiryDate=2026-12-10`,
      );
      expect(badQuote2.status).toBe(400);

      const badQuote3 = await fetch(
        `${baseUrl}/quote?listPricePaise=5000&category=dairy&dateType=use_by&expiryDate=2026-02-30`,
      );
      expect(badQuote3.status).toBe(400);

      const badForecast = await fetch(`${baseUrl}/forecast?shop=${richShopLabel}&date=bad-date`);
      expect(badForecast.status).toBe(400);
      expect(settleCount).toBe(0);
    });

    it('returns HTTP 402 with x402 v2 requirements on unpaid /quote and /forecast requests', async () => {
      const quoteRes = await fetch(
        `${baseUrl}/quote?listPricePaise=12000&category=dairy&dateType=use_by&expiryDate=2026-12-10`,
      );
      expect(quoteRes.status).toBe(402);
      const prHdr = quoteRes.headers.get('PAYMENT-REQUIRED');
      expect(prHdr).toBeTruthy();
      const decodedPr = decodePaymentRequiredHeader(prHdr ?? '');
      expect(decodedPr.x402Version).toBe(2);
      expect(decodedPr.accepts[0]?.scheme).toBe('exact');
      expect(decodedPr.accepts[0]?.network).toBe('hedera:testnet');
      expect(decodedPr.accepts[0]?.asset).toBe(TESTNET_USDC_TOKEN_ID);
      expect(decodedPr.accepts[0]?.amount).toBe('50000');
      expect(decodedPr.accepts[0]?.payTo).toBe(marketAccountId);
      expect(decodedPr.accepts[0]?.extra['feePayer']).toBe(DEFAULT_BLOCKY402_FEE_PAYER);
      expect(decodedPr.accepts[1]?.scheme).toBe('exact');
      expect(decodedPr.accepts[1]?.network).toBe('hedera:testnet');
      expect(decodedPr.accepts[1]?.asset).toBe(HBAR_ASSET_ID);
      expect(decodedPr.accepts[1]?.amount).toBe(DEFAULT_QUOTE_PRICE_TINYBARS.toString());
      expect(decodedPr.accepts[1]?.payTo).toBe(marketAccountId);

      const forecastRes = await fetch(`${baseUrl}/forecast?shop=${richShopLabel}&date=2026-12-07`);
      expect(forecastRes.status).toBe(402);
      const forecastPrHdr = forecastRes.headers.get('PAYMENT-REQUIRED') ?? '';
      expect(forecastPrHdr).toBeTruthy();
      const forecastPr = decodePaymentRequiredHeader(forecastPrHdr);
      expect(forecastPr.accepts.some((a) => a.asset === HBAR_ASSET_ID)).toBe(true);
      expect(decodedPr.extensions?.['payment-identifier']).toEqual({
        info: { required: false },
        schema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          properties: {
            required: { type: 'boolean' },
            id: { type: 'string', minLength: 16, maxLength: 128 },
          },
          required: ['required'],
        },
      });
    });

    it('rejects invalid PAYMENT-SIGNATURE headers and invalid payment-identifier ids before settling', async () => {
      const badSigRes = await fetch(
        `${baseUrl}/quote?listPricePaise=12000&category=staples&dateType=best_before&expiryDate=2026-12-10`,
        { headers: { 'PAYMENT-SIGNATURE': 'not-valid-base64-json' } },
      );
      expect(badSigRes.status).toBe(402);
      const badSigBody = (await badSigRes.json()) as Record<string, unknown>;
      expect(badSigBody['reason']).toBe('invalid_payment_header');

      const proofWithBadExt = await buildSignedUsdcPaymentHeaderAsync({
        payerAccountId: outsideCallerAccount,
        payerKey: outsideCallerKey,
        payToAccountId: marketAccountId,
        feePayerAccountId: DEFAULT_BLOCKY402_FEE_PAYER,
        amountUsdcUnits: 50_000n,
      });
      const decodedBad = decodePaymentSignatureHeader(proofWithBadExt.encodedHeader);
      decodedBad.extensions = {
        'payment-identifier': { info: { required: false, id: 'short' } },
      };
      const badExtRes = await fetch(
        `${baseUrl}/quote?listPricePaise=12000&category=staples&dateType=best_before&expiryDate=2026-12-10`,
        { headers: { 'PAYMENT-SIGNATURE': encodePaymentSignatureHeader(decodedBad) } },
      );
      expect(badExtRes.status).toBe(400);
      const badExtBody = (await badExtRes.json()) as Record<string, unknown>;
      expect(badExtBody['reason']).toBe('invalid_payment_identifier');
      expect(settleCount).toBe(0);
    });

    it('rejects underpaid proofs without settling or serving paid content', async () => {
      const underpaid = await buildSignedUsdcPaymentHeaderAsync({
        payerAccountId: outsideCallerAccount,
        payerKey: outsideCallerKey,
        payToAccountId: marketAccountId,
        feePayerAccountId: DEFAULT_BLOCKY402_FEE_PAYER,
        amountUsdcUnits: 49_999n,
      });

      const res = await fetch(
        `${baseUrl}/quote?listPricePaise=12000&category=staples&dateType=best_before&expiryDate=2026-12-10`,
        { headers: { 'PAYMENT-SIGNATURE': underpaid.encodedHeader } },
      );
      expect(res.status).toBe(402);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body['reason']).toBe('underpaid_proof');
      expect(settleCount).toBe(0);

      const underpaidHbar = await buildSignedHbarPaymentHeaderAsync({
        payerAccountId: outsideCallerAccount,
        payerKey: outsideCallerKey,
        payToAccountId: marketAccountId,
        feePayerAccountId: DEFAULT_BLOCKY402_FEE_PAYER,
        amountTinybars: DEFAULT_QUOTE_PRICE_TINYBARS - 1n,
      });
      const hbarRes = await fetch(
        `${baseUrl}/quote?listPricePaise=12000&category=staples&dateType=best_before&expiryDate=2026-12-10`,
        { headers: { 'PAYMENT-SIGNATURE': underpaidHbar.encodedHeader } },
      );
      expect(hbarRes.status).toBe(402);
      const hbarBody = (await hbarRes.json()) as Record<string, unknown>;
      expect(hbarBody['reason']).toBe('underpaid_proof');
      expect(settleCount).toBe(0);
    });

    it('settles valid x402 payment, checks Mirror Node, serves /quote (cold-chain & schedule) and /forecast, tags OUR_ACCOUNTS, and blocks proof reuse', async () => {
      if (!pool) throw new Error('pool missing');

      // 1) Outside caller pays for /quote (cold-chain category "dairy" without cold-chain approval)
      const quoteProof = await buildSignedUsdcPaymentHeaderAsync({
        payerAccountId: outsideCallerAccount,
        payerKey: outsideCallerKey,
        payToAccountId: marketAccountId,
        feePayerAccountId: DEFAULT_BLOCKY402_FEE_PAYER,
        amountUsdcUnits: 50_000n,
      });

      const quoteUrl = `${baseUrl}/quote?listPricePaise=12000&category=dairy&dateType=use_by&expiryDate=2026-12-10`;
      const qRes = await fetch(quoteUrl, {
        headers: { 'PAYMENT-SIGNATURE': quoteProof.encodedHeader },
      });
      expect(qRes.status).toBe(200);
      expect(qRes.headers.get('PAYMENT-RESPONSE')).toBeTruthy();
      expect(settleCount).toBe(1);

      const qBody = (await qRes.json()) as {
        delistAtIst: string;
        pickupDeadlineIst: string;
        policyVerdict: { allowed: boolean; reasons: Array<{ code: string }> };
        markdownSchedule: Array<{ pricePaise: number }>;
      };
      expect(qBody.delistAtIst).toBe('2026-12-09T00:00:00+05:30');
      expect(qBody.pickupDeadlineIst).toBe('2026-12-09T12:00:00+05:30');
      expect(qBody.policyVerdict.allowed).toBe(false);
      expect(qBody.policyVerdict.reasons.some((r) => r.code === 'COLD_CHAIN_NOT_APPROVED')).toBe(
        true,
      );
      expect(qBody.markdownSchedule.length).toBe(5);

      // Reusing the SAME proof with the SAME params returns the identical 200 response and NEVER calls settle() again
      const replayRes = await fetch(quoteUrl, {
        headers: { 'PAYMENT-SIGNATURE': quoteProof.encodedHeader },
      });
      expect(replayRes.status).toBe(200);
      expect(replayRes.headers.get('PAYMENT-RESPONSE')).toBe(qRes.headers.get('PAYMENT-RESPONSE'));
      const replayBody = (await replayRes.json()) as Record<string, unknown>;
      expect(replayBody).toEqual(qBody);
      expect(settleCount).toBe(1);

      // Reusing the SAME proof with DIFFERENT parameters is rejected without settling
      const mismatchRes = await fetch(
        `${baseUrl}/quote?listPricePaise=12000&category=staples&dateType=use_by&expiryDate=2026-12-10`,
        { headers: { 'PAYMENT-SIGNATURE': quoteProof.encodedHeader } },
      );
      expect(mismatchRes.status).toBe(409);
      const mismatchBody = (await mismatchRes.json()) as Record<string, unknown>;
      expect(mismatchBody['reason']).toBe('reused_proof');
      expect(settleCount).toBe(1);

      const coldChainMismatchRes = await fetch(`${quoteUrl}&shopColdChainApproved=true`, {
        headers: { 'PAYMENT-SIGNATURE': quoteProof.encodedHeader },
      });
      expect(coldChainMismatchRes.status).toBe(409);
      expect(settleCount).toBe(1);

      // Stored proof row persisted the 200 status, response body, headers, and settlement tx reference
      const storedProof = await pool.query<{
        response_status: number;
        response_body: Record<string, unknown>;
        settlement_tx_id: string;
      }>(
        `SELECT response_status, response_body, settlement_tx_id FROM x402_payment_proofs WHERE tx_id = $1`,
        [toMirrorTransactionId(quoteProof.txId)],
      );
      expect(storedProof.rows[0]?.response_status).toBe(200);
      expect(storedProof.rows[0]?.response_body).toEqual(qBody);
      expect(storedProof.rows[0]?.settlement_tx_id).toBe(toMirrorTransactionId(quoteProof.txId));

      // 2) Internal OUR_ACCOUNTS caller pays for /forecast
      const internalProof = await buildSignedUsdcPaymentHeaderAsync({
        payerAccountId: internalBuyerAccount,
        payerKey: internalBuyerKey,
        payToAccountId: marketAccountId,
        feePayerAccountId: DEFAULT_BLOCKY402_FEE_PAYER,
        amountUsdcUnits: 50_000n,
      });

      const fRes = await fetch(`${baseUrl}/forecast?shop=${richShopLabel}&date=2026-12-07`, {
        headers: { 'PAYMENT-SIGNATURE': internalProof.encodedHeader },
      });
      expect(fRes.status).toBe(200);
      const fBody = (await fRes.json()) as Record<string, unknown>;
      expect(fBody['sufficientHistory']).toBe(true);
      expect(fBody['sampleCount']).toBe(6);

      // Verify forecast-calls outbox events tagged outside vs internal
      const outbox = await pool.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM ledger_outbox WHERE hcs_topic = 'forecast-calls' ORDER BY id ASC`,
      );
      const externalEvent = outbox.rows.find(
        (r) => r.payload['payerAccount'] === outsideCallerAccount,
      );
      const internalEvent = outbox.rows.find(
        (r) => r.payload['payerAccount'] === internalBuyerAccount,
      );
      expect(externalEvent?.payload['isInternal']).toBe(false);
      expect(internalEvent?.payload['isInternal']).toBe(true);
    });

    it('runs standard x402 client for external shopper audit and pauses /quote & /forecast sales when double charge is reported', async () => {
      if (!pool) throw new Error('pool missing');

      const marketKey = PrivateKey.generateECDSA();
      const signer = new HederaSigner({
        accounts: {
          market: { accountId: marketAccountId, privateKey: marketKey.toStringDer() },
        },
        perTxMaxTinybars: 100_000_000n,
        perTxMaxUsdcUnits: 10_000_000n,
        maxFeeBps: 500,
        escrowPaused: false,
      });
      signer.allowDestinationWithHbarCap(SHOPPER_SERVICE_ACCOUNT_ID, SHOPPER_SERVICE_MAX_TINYBARS);

      const hederaClient = Client.forTestnet();
      hederaClient.setOperator(AccountId.fromString(marketAccountId), marketKey);

      let callCount = 0;
      const mockShopperFetch: typeof fetch = (input, init) => {
        callCount += 1;
        const hdrs = input instanceof Request ? input.headers : new Headers(init?.headers);
        const paymentSig = hdrs.get('PAYMENT-SIGNATURE') ?? hdrs.get('X-PAYMENT');

        if (!paymentSig) {
          const pr = {
            x402Version: 2 as const,
            resource: {
              url: 'https://shopper-service-xi.vercel.app/test',
              description: 'x402 double-charge audit',
              mimeType: 'application/json',
            },
            accepts: [
              {
                scheme: 'exact',
                network: 'hedera:testnet' as const,
                asset: '0.0.0',
                amount: Hbar.fromTinybars('100000000').toTinybars().toString(),
                payTo: SHOPPER_SERVICE_ACCOUNT_ID,
                maxTimeoutSeconds: 120,
                extra: {
                  feePayer: '0.0.7162784',
                  assetTransferMethod: 'cryptoTransfer',
                },
              },
            ],
          };
          const prEncoded = Buffer.from(JSON.stringify(pr), 'utf8').toString('base64');
          // Sanity check decode round-trip matches @x402/core
          expect(decodePaymentRequiredHeader(prEncoded).x402Version).toBe(2);
          return Promise.resolve(
            new Response(JSON.stringify({ error: 'Payment Required' }), {
              status: 402,
              headers: {
                'Content-Type': 'application/json',
                'PAYMENT-REQUIRED': prEncoded,
              },
            }),
          );
        }

        const settleHdr = encodePaymentResponseHeader({
          success: true,
          transaction: '0.0.11747969@1796501000.000000001',
          network: 'hedera:testnet',
          payer: marketAccountId,
        });
        expect(decodePaymentResponseHeader(settleHdr).transaction).toBeTruthy();

        return Promise.resolve(
          new Response(
            JSON.stringify({
              doubleCharge: true,
              reason: 'Seller charged twice on retry with identical idempotency header',
            }),
            {
              status: 200,
              headers: {
                'Content-Type': 'application/json',
                'PAYMENT-RESPONSE': settleHdr,
              },
            },
          ),
        );
      };

      try {
        const audit = await runShopperDoubleChargeAudit({
          quoteUrl: `${baseUrl}/quote?listPricePaise=10000&category=staples&dateType=best_before&expiryDate=2026-12-10`,
          signer,
          hederaClient,
          writePool: pool,
          fetchImpl: mockShopperFetch,
        });

        expect(callCount).toBe(2); // Initial 402 + @x402/fetch signed retry
        expect(audit.doubleChargeDetected).toBe(true);
        expect(audit.salesPaused).toBe(true);
        expect(audit.paymentTxId).toBe('0.0.11747969-1796501000-000000001');

        // Verify agent_decisions row + agent-decisions outbox event
        const decisionRes = await pool.query<{ tool_call: string; outcome: string }>(
          `SELECT tool_call, outcome FROM agent_decisions ORDER BY ts DESC LIMIT 1`,
        );
        expect(decisionRes.rows[0]?.tool_call).toBe('shopper_double_charge_audit');
        expect(decisionRes.rows[0]?.outcome).toBe('pause_x402_sales');

        const decisionOutbox = await pool.query<{ payload: Record<string, unknown> }>(
          `SELECT payload FROM ledger_outbox WHERE hcs_topic = 'agent-decisions' ORDER BY id DESC LIMIT 1`,
        );
        expect(decisionOutbox.rows[0]?.payload['doubleChargeDetected']).toBe(true);
        expect(decisionOutbox.rows[0]?.payload['reason']).toContain('charged twice');
        expect(() => {
          assertNoPiiPayload(decisionOutbox.rows[0]?.payload ?? {});
        }).not.toThrow();

        // Verify BOTH /quote and /forecast now return 503 while paused
        const pausedQuote = await fetch(
          `${baseUrl}/quote?listPricePaise=10000&category=staples&dateType=best_before&expiryDate=2026-12-10`,
        );
        expect(pausedQuote.status).toBe(503);

        const pausedForecast = await fetch(
          `${baseUrl}/forecast?shop=${richShopLabel}&date=2026-12-07`,
        );
        expect(pausedForecast.status).toBe(503);
      } finally {
        hederaClient.close();
      }
    });

    it('pays /quote once in HBAR from BUYER account via runX402SelfTest, prints HashScan link, and excludes internal call from revenue', async () => {
      if (!pool) throw new Error('pool missing');

      const buyerSigner = new HederaSigner({
        accounts: {
          buyer: {
            accountId: internalBuyerAccount,
            privateKey: internalBuyerKey.toStringDer(),
          },
          market: {
            accountId: marketAccountId,
            privateKey: PrivateKey.generateECDSA().toStringDer(),
          },
        },
        perTxMaxTinybars: 1_000_000_000n,
        perTxMaxUsdcUnits: 10_000_000n,
        maxFeeBps: 500,
        escrowPaused: false,
      });

      const hederaClient = Client.forTestnet();
      try {
        const result = await runX402SelfTest({
          baseUrl,
          signer: buyerSigner,
          hederaClient,
          ourAccounts: parseOurAccountsSet({
            OUR_ACCOUNTS: `${internalBuyerAccount}, ${marketAccountId}`,
          }),
          maxTinybars: 1_000_000_000n,
          expiryDateYmd: '2026-12-10',
        });

        expect(result.statusCode).toBe(200);
        expect(result.payerAccountId).toBe(internalBuyerAccount);
        expect(result.isInternalAccount).toBe(true);
        expect(result.transactionId).toBeTruthy();
        expect(result.hashScanUrl).toMatch(/^https:\/\/hashscan\.io\/testnet\/transaction\/0\.0\./);

        const proofRes = await pool.query<{
          asset: string;
          amount_base_units: string;
          payer_account: string;
          is_internal: boolean;
        }>(
          `SELECT asset, amount_base_units, payer_account, is_internal
             FROM x402_payment_proofs
            WHERE tx_id = $1`,
          [result.transactionId],
        );
        expect(proofRes.rows[0]?.asset).toBe('HBAR');
        expect(proofRes.rows[0]?.amount_base_units).toBe(DEFAULT_QUOTE_PRICE_TINYBARS.toString());
        expect(proofRes.rows[0]?.payer_account).toBe(internalBuyerAccount);
        expect(proofRes.rows[0]?.is_internal).toBe(true);

        const outboxRes = await pool.query<{ payload: Record<string, unknown> }>(
          `SELECT payload FROM ledger_outbox WHERE hcs_topic = 'forecast-calls' AND payload->>'txId' = $1`,
          [result.transactionId],
        );
        const hcsPayload = outboxRes.rows[0]?.payload;
        expect(hcsPayload?.['asset']).toBe('HBAR');
        expect(hcsPayload?.['isInternal']).toBe(true);

        // Verify summarizeRevenueAndCosts excludes this internal HBAR payment
        const summary = summarizeRevenueAndCosts([hcsPayload ?? {}]);
        expect(summary.revenueByAsset['HBAR']).toBeUndefined();
      } finally {
        hederaClient.close();
      }
    });

    it('settles concurrent duplicate /quote proofs exactly once and supports Idempotency-Key + x402 payment-identifier', async () => {
      if (!pool) throw new Error('pool missing');

      const beforeSettle = settleCount;
      const concProof = await buildSignedUsdcPaymentHeaderAsync({
        payerAccountId: outsideCallerAccount,
        payerKey: outsideCallerKey,
        payToAccountId: marketAccountId,
        feePayerAccountId: DEFAULT_BLOCKY402_FEE_PAYER,
        amountUsdcUnits: 50_000n,
      });

      const concUrl = `${baseUrl}/quote?listPricePaise=8000&category=staples&dateType=best_before&expiryDate=2026-12-10`;
      const [resA, resB] = await Promise.all([
        fetch(concUrl, { headers: { 'PAYMENT-SIGNATURE': concProof.encodedHeader } }),
        fetch(concUrl, { headers: { 'PAYMENT-SIGNATURE': concProof.encodedHeader } }),
      ]);
      expect(resA.status).toBe(200);
      expect(resB.status).toBe(200);
      expect(settleCount - beforeSettle).toBe(1);

      const bodyA = (await resA.json()) as Record<string, unknown>;
      const bodyB = (await resB.json()) as Record<string, unknown>;
      expect(bodyB).toEqual(bodyA);
      expect(resB.headers.get('PAYMENT-RESPONSE')).toBe(resA.headers.get('PAYMENT-RESPONSE'));

      // Idempotency-Key + payment-identifier extension test
      const extProof = await buildSignedUsdcPaymentHeaderAsync({
        payerAccountId: outsideCallerAccount,
        payerKey: outsideCallerKey,
        payToAccountId: marketAccountId,
        feePayerAccountId: DEFAULT_BLOCKY402_FEE_PAYER,
        amountUsdcUnits: 50_000n,
      });
      const extId = 'pay_7d5d747be160e280504c099d984bcfe0';
      const decodedExt = decodePaymentSignatureHeader(extProof.encodedHeader);
      decodedExt.extensions = {
        'payment-identifier': {
          info: { required: false, id: extId },
        },
      };
      const extUrl = `${baseUrl}/quote?listPricePaise=9000&category=bakery&dateType=best_before&expiryDate=2026-12-10`;
      const firstExtRes = await fetch(extUrl, {
        headers: {
          'PAYMENT-SIGNATURE': encodePaymentSignatureHeader(decodedExt),
          'Idempotency-Key': extId,
        },
      });
      expect(firstExtRes.status).toBe(200);
      expect(settleCount - beforeSettle).toBe(2);
      const firstExtBody = (await firstExtRes.json()) as Record<string, unknown>;

      // Retry with Idempotency-Key alone (even before resending payment header) returns stored 200
      const idempReplay = await fetch(extUrl, {
        headers: { 'Idempotency-Key': extId },
      });
      expect(idempReplay.status).toBe(200);
      expect((await idempReplay.json()) as Record<string, unknown>).toEqual(firstExtBody);
      expect(settleCount - beforeSettle).toBe(2);

      // Same Idempotency-Key with different parameters is rejected with 409 Conflict
      const idempConflict = await fetch(
        `${baseUrl}/quote?listPricePaise=9500&category=bakery&dateType=best_before&expiryDate=2026-12-10`,
        { headers: { 'Idempotency-Key': extId } },
      );
      expect(idempConflict.status).toBe(409);
      expect(settleCount - beforeSettle).toBe(2);
    });

    it('payByEns refuses mismatched 402 pay-to before signing and pays matching arbitrary ENS name', async () => {
      const prefHex = encodeEnsip31HederaPaymentPreferences(TESTNET_USDC_TOKEN_ID);
      const paddedPref = prefHex.slice(2).padEnd(128, '0');
      const encodedDataReturn =
        `0x${'0'.repeat(62)}20${(36).toString(16).padStart(64, '0')}${paddedPref}` as `0x${string}`;

      const mismatchedAccount = '0.0.888888';
      const matchingAccount = marketAccountId;
      const makeMockEnsClient = (hederaAcct: string): EnsReadClient => ({
        chain: {
          contracts: {
            ensUniversalResolver: { address: '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe' },
          },
        },
        getEnsAddress: ({ coinType }) => {
          expect(coinType).toBe(HEDERA_COIN_TYPE);
          return Promise.resolve(hederaIdToLongZeroHex(hederaAcct));
        },
        getEnsText: ({ key }) => {
          if (key === 'agent-endpoint[x402]') {
            return Promise.resolve(`${baseUrl}/quote`);
          }
          return Promise.resolve(null);
        },
        getEnsResolver: () => Promise.resolve('0x00000000000000000000000000000000000000cc'),
        readContract: () =>
          Promise.resolve([encodedDataReturn, '0x00000000000000000000000000000000000000cc']),
      });

      const buyerAcct = '0.0.990101';
      const buyerKeyPair = PrivateKey.generateECDSA();
      const signer = new HederaSigner({
        accounts: {
          buyer: { accountId: buyerAcct, privateKey: buyerKeyPair.toStringDer() },
          market: {
            accountId: marketAccountId,
            privateKey: PrivateKey.generateECDSA().toStringDer(),
          },
        },
        perTxMaxTinybars: 1_000_000_000n,
        perTxMaxUsdcUnits: 50_000_000n,
        maxFeeBps: 500,
        escrowPaused: false,
      });

      const hederaClient = Client.forTestnet();
      const settlesBefore = settleCount;
      try {
        // Mismatched coin-3030 vs 402 payTo -> MUST refuse before signing or settling
        await expect(
          payByEns({
            ensName: 'fake-mismatch.eth',
            ensClient: makeMockEnsClient(mismatchedAccount),
            signer,
            hederaClient,
            ourAccounts: new Set([buyerAcct]),
            preferredAsset: 'HBAR',
            expiryDateYmd: '2026-12-10',
          }),
        ).rejects.toThrow(/Refusing to pay "fake-mismatch\.eth".*does not match ENS coin-3030/);
        expect(settleCount).toBe(settlesBefore);

        // Matching non-hardcoded ENS name -> pays once, marks internal OUR_ACCOUNTS
        const paid = await payByEns({
          ensName: 'verified-dynamic-agent.eth',
          ensClient: makeMockEnsClient(matchingAccount),
          signer,
          hederaClient,
          ourAccounts: new Set([buyerAcct]),
          preferredAsset: 'HBAR',
          expiryDateYmd: '2026-12-10',
        });
        expect(paid.ensName).toBe('verified-dynamic-agent.eth');
        expect(paid.discovery.hederaAccountId).toBe(matchingAccount);
        expect(paid.discovery.verification.verified).toBe(true);
        expect(paid.statusCode).toBe(200);
        expect(paid.isInternalAccount).toBe(true);
        expect(paid.transactionId).toBeTruthy();
        expect(paid.hashScanUrl).toContain('https://hashscan.io/testnet/transaction/');
        expect(settleCount).toBe(settlesBefore + 1);
      } finally {
        hederaClient.close();
      }
    });
  },
);
