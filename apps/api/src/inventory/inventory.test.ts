import { existsSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateUp } from '../db/migrate.js';
import { createDbPools, type DbPools } from '../db/pool.js';
import { createAppServer } from '../server.js';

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
  throw new Error('TEST_DATABASE_URL must be configured in CI for inventory integration tests');
}

const SAMPLE_JPEG_BASE64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]).toString(
  'base64',
);

describe.skipIf(!TEST_DATABASE_URL)('inventory capture API end-to-end (§4.1, §16)', () => {
  let pools: DbPools | undefined;
  let server: Server | undefined;
  let baseUrl = '';
  let activeShopId = '';
  let pendingShopId = '';

  const FIXED_NOW_MS = Date.parse('2026-12-05T12:00:00.000Z'); // 17:30 IST on 2026-12-05

  beforeAll(async () => {
    if (!TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL required');
    const adminPools = createDbPools({ writeUrl: TEST_DATABASE_URL, readUrl: TEST_DATABASE_URL });
    try {
      await adminPools.writePool.query('DROP SCHEMA IF EXISTS test_inventory CASCADE');
      await adminPools.writePool.query('CREATE SCHEMA test_inventory');
    } finally {
      await adminPools.close();
    }

    pools = createDbPools({
      writeUrl: TEST_DATABASE_URL,
      readUrl: TEST_DATABASE_URL,
      poolOptions: { options: '-c search_path=test_inventory,public' },
    });
    await migrateUp(pools.writePool);

    const activeRes = await pools.writePool.query<{ id: string }>(
      `INSERT INTO shops (ens_label, upi_vpa, fssai_licence, status, approved_by, approved_at)
       VALUES ('test-shop-active', 'test@upi', 'FSSAI001', 'active', 'verifier', now())
       RETURNING id`,
    );
    activeShopId = activeRes.rows[0]?.id ?? '';

    const pendingRes = await pools.writePool.query<{ id: string }>(
      `INSERT INTO shops (ens_label, upi_vpa, fssai_licence, status)
       VALUES ('test-shop-pending', 'pending@upi', 'FSSAI002', 'pending')
       RETURNING id`,
    );
    pendingShopId = pendingRes.rows[0]?.id ?? '';

    const activeServer = createAppServer({
      writePool: pools.writePool,
      readPool: pools.readPool,
      network: 'testnet',
      nowMs: () => FIXED_NOW_MS,
    });
    server = activeServer;
    await new Promise<void>((resolveListen) => {
      activeServer.listen(0, '127.0.0.1', () => {
        resolveListen();
      });
    });
    const addr = activeServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${String(addr.port)}`;
  });

  afterAll(async () => {
    if (server) {
      const runningServer = server;
      await new Promise<void>((resolveClose, rejectClose) => {
        runningServer.close((err) => {
          if (err) rejectClose(err);
          else resolveClose();
        });
      });
    }
    if (pools) {
      await pools.writePool
        .query('DROP SCHEMA IF EXISTS test_inventory CASCADE')
        .catch(() => undefined);
      await pools.close();
    }
  });

  it('serves GET /health without auth or secrets', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({ ok: true, service: 'shelflife-api', network: 'testnet' });
  });

  it('rejects unconfirmed captures and never saves them', async () => {
    const res = await fetch(`${baseUrl}/batches`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shopId: activeShopId,
        gtin: '8901000000001',
        productName: 'Unconfirmed Biscuits',
        category: 'snacks',
        expiryDate: '2026-12-10',
        dateType: 'best_before',
        qty: 4,
        photoBase64: SAMPLE_JPEG_BASE64,
        capturedBy: 'Owner',
        confirmed: false,
      }),
    });

    expect(res.status).toBe(400);
    if (!pools) throw new Error('pools not initialized');
    const countRes = await pools.readPool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM products WHERE gtin = '8901000000001'",
    );
    expect(Number(countRes.rows[0]?.count ?? '0')).toBe(0);
  });

  it('rejects expired dates (conservative 00:00 IST) and inactive shops', async () => {
    // 2026-12-05 00:00 IST is in the past relative to FIXED_NOW_MS (17:30 IST Dec 5)
    const expiredRes = await fetch(`${baseUrl}/batches`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shopId: activeShopId,
        gtin: '8901000000002',
        productName: 'Expired Milk',
        category: 'dairy',
        expiryDate: '2026-12-05',
        dateType: 'use_by',
        qty: 2,
        photoBase64: SAMPLE_JPEG_BASE64,
        capturedBy: 'Owner',
        confirmed: true,
      }),
    });
    expect(expiredRes.status).toBe(400);

    // Inactive shop cannot create a batch
    const inactiveRes = await fetch(`${baseUrl}/batches`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shopId: pendingShopId,
        gtin: '8901000000003',
        productName: 'Pending Shop Item',
        category: 'bakery',
        expiryDate: '2026-12-10',
        dateType: 'best_before',
        qty: 3,
        photoBase64: SAMPLE_JPEG_BASE64,
        capturedBy: 'Owner',
        confirmed: true,
      }),
    });
    expect(inactiveRes.status).toBe(403);
  });

  it('rejects missing photo and creates a confirmed batch end-to-end with product lookup and outbox event', async () => {
    // Missing photo fails
    const noPhotoRes = await fetch(`${baseUrl}/batches`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shopId: activeShopId,
        productName: 'Manual Bread',
        category: 'bakery',
        expiryDate: '2026-12-10',
        dateType: 'best_before',
        qty: 2,
        photoBase64: '',
        capturedBy: 'Owner',
        confirmed: true,
      }),
    });
    expect(noPhotoRes.status).toBe(400);

    // Unknown GTIN lookup initially misses
    const lookup1 = await fetch(`${baseUrl}/products/lookup?gtin=8901000000999`);
    expect(lookup1.status).toBe(200);
    expect(await lookup1.json()).toEqual({ found: false, product: null });

    // Create batch with new product -> saves product, batch (with Postgres photo bytes), and outbox event
    const createRes = await fetch(`${baseUrl}/batches`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shopId: activeShopId,
        gtin: '8901000000999',
        productName: 'Multigrain Rusk',
        category: 'bakery',
        expiryDate: '2026-12-10',
        dateType: 'best_before',
        qty: 6,
        photoBase64: SAMPLE_JPEG_BASE64,
        capturedBy: 'Ramesh',
        confirmed: true,
      }),
    });
    expect(createRes.status).toBe(201);
    const createdBody = (await createRes.json()) as {
      batch: { id: string; productName: string; photoUrl: string; qty: number };
    };
    expect(createdBody.batch.productName).toBe('Multigrain Rusk');
    expect(createdBody.batch.qty).toBe(6);

    // Subsequent lookup hits our products table
    const lookup2 = await fetch(`${baseUrl}/products/lookup?gtin=8901000000999`);
    expect(lookup2.status).toBe(200);
    const lookup2Body = (await lookup2.json()) as {
      found: boolean;
      product: { name: string; category: string };
    };
    expect(lookup2Body.found).toBe(true);
    expect(lookup2Body.product.name).toBe('Multigrain Rusk');

    // Photo bytes served directly from Postgres
    const photoRes = await fetch(`${baseUrl}${createdBody.batch.photoUrl}`);
    expect(photoRes.status).toBe(200);
    const photoBuf = Buffer.from(await photoRes.arrayBuffer());
    expect(photoBuf.toString('base64')).toBe(SAMPLE_JPEG_BASE64);

    // Batch list includes created batch and outbox recorded batch_captured
    const listRes = await fetch(`${baseUrl}/batches?shopId=${encodeURIComponent(activeShopId)}`);
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { batches: Array<{ id: string }> };
    expect(listBody.batches.some((b) => b.id === createdBody.batch.id)).toBe(true);

    if (!pools) throw new Error('pools not initialized');
    const outboxRes = await pools.readPool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM ledger_outbox WHERE event = 'batch_captured'",
    );
    expect(Number(outboxRes.rows[0]?.count ?? '0')).toBeGreaterThanOrEqual(1);
  });
});
