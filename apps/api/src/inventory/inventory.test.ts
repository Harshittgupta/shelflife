import { existsSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { computePricePaise } from '@shelflife/pricing';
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
const TEST_ADMIN_TOKEN = 'test-admin-secret-token';

describe.skipIf(!TEST_DATABASE_URL)(
  'shop onboarding, auth, and policy listings (§4.10, §4.1, §16)',
  () => {
    let pools: DbPools | undefined;
    let server: Server | undefined;
    let baseUrl = '';
    let activeShopId = '';
    let activeShopToken = '';
    let demoShopId = '';
    let demoShopToken = '';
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

      const activeServer = createAppServer({
        writePool: pools.writePool,
        readPool: pools.readPool,
        adminToken: TEST_ADMIN_TOKEN,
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

      // Onboard pilot shop -> approve (gets one-time PIN) -> log in
      const createPilot = await fetch(`${baseUrl}/shops`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shopName: 'Ramesh Pilot Kirana',
          shopType: 'pilot',
          fssaiLicence: '11223344556677',
          upiId: 'ramesh.secret@okaxis',
          coldChainApproved: false,
        }),
      });
      expect(createPilot.status).toBe(201);
      const pilotBody = (await createPilot.json()) as { shop: { id: string; status: string } };
      expect(pilotBody.shop.status).toBe('pending');
      activeShopId = pilotBody.shop.id;

      const approvePilot = await fetch(`${baseUrl}/admin/shops/${activeShopId}/approve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${TEST_ADMIN_TOKEN}`,
        },
        body: JSON.stringify({ approvedBy: 'verifier' }),
      });
      expect(approvePilot.status).toBe(200);
      const approvedBody = (await approvePilot.json()) as {
        shop: { status: string; pin_hash?: string };
        pin: string;
      };
      expect(approvedBody.shop.status).toBe('active');
      expect(approvedBody.pin).toMatch(/^\d{6}$/);

      const loginPilot = await fetch(`${baseUrl}/shops/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId: activeShopId, pin: approvedBody.pin }),
      });
      expect(loginPilot.status).toBe(200);
      const loginBody = (await loginPilot.json()) as { token: string };
      activeShopToken = loginBody.token;

      // Onboard single team_demo shop ("none (team demo shop)") -> approve -> log in
      const createDemo = await fetch(`${baseUrl}/shops`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shopName: 'Team ShelfLife Demo Store',
          shopType: 'team_demo',
          fssaiLicence: 'none (team demo shop)',
          upiId: 'teamdemo.secret@okicici',
          coldChainApproved: true,
        }),
      });
      expect(createDemo.status).toBe(201);
      const demoBody = (await createDemo.json()) as { shop: { id: string; badge: string } };
      expect(demoBody.shop.badge).toBe('Team demo shop');
      demoShopId = demoBody.shop.id;

      const approveDemo = await fetch(`${baseUrl}/admin/shops/${demoShopId}/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${TEST_ADMIN_TOKEN}` },
        body: JSON.stringify({ approvedBy: 'verifier' }),
      });
      const approvedDemoBody = (await approveDemo.json()) as { pin: string };
      const loginDemo = await fetch(`${baseUrl}/shops/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId: demoShopId, pin: approvedDemoBody.pin }),
      });
      demoShopToken = ((await loginDemo.json()) as { token: string }).token;

      // Leave one pending pilot shop
      const createPending = await fetch(`${baseUrl}/shops`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shopName: 'Pending Corner Mart',
          shopType: 'pilot',
          fssaiLicence: '99887766554433',
          upiId: 'pending.secret@okaxis',
        }),
      });
      pendingShopId = ((await createPending.json()) as { shop: { id: string } }).shop.id;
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

    it('enforces auth: rejects unauthenticated, wrong-admin, cross-shop, and pending-shop requests', async () => {
      // Admin endpoints require ADMIN_TOKEN
      expect((await fetch(`${baseUrl}/admin/shops`)).status).toBe(401);
      expect(
        (await fetch(`${baseUrl}/admin/shops/${pendingShopId}/approve`, { method: 'POST' })).status,
      ).toBe(401);
      // Double approve returns 409
      expect(
        (
          await fetch(`${baseUrl}/admin/shops/${activeShopId}/approve`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${TEST_ADMIN_TOKEN}` },
          })
        ).status,
      ).toBe(409);

      // Shop capture/list require bearer session token
      expect(
        (
          await fetch(`${baseUrl}/batches`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ shopId: activeShopId }),
          })
        ).status,
      ).toBe(401);
      expect((await fetch(`${baseUrl}/batches?shopId=${activeShopId}`)).status).toBe(401);

      // Cross-shop access blocked (403)
      const crossPost = await fetch(`${baseUrl}/batches`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${activeShopToken}`,
        },
        body: JSON.stringify({
          shopId: demoShopId,
          productName: 'Cross-shop Item',
          category: 'bakery',
          expiryDate: '2026-12-10',
          dateType: 'best_before',
          qty: 2,
          listPricePaise: 4000,
          photoBase64: SAMPLE_JPEG_BASE64,
          capturedBy: 'Owner',
          confirmed: true,
        }),
      });
      expect(crossPost.status).toBe(403);

      const crossGet = await fetch(`${baseUrl}/batches?shopId=${demoShopId}`, {
        headers: { Authorization: `Bearer ${activeShopToken}` },
      });
      expect(crossGet.status).toBe(403);

      // Pending shop cannot log in (403)
      const pendingLogin = await fetch(`${baseUrl}/shops/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shopId: pendingShopId, pin: '000000' }),
      });
      expect(pendingLogin.status).toBe(403);

      // Only one team_demo shop allowed (409)
      const secondDemo = await fetch(`${baseUrl}/shops`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shopName: 'Another Demo Shop',
          shopType: 'team_demo',
          fssaiLicence: 'none (team demo shop)',
          upiId: 'another@upi',
        }),
      });
      expect(secondDemo.status).toBe(409);
    });

    it('rejects unconfirmed, expired, missing-photo, and policy-disallowed batches cleanly', async () => {
      const authHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${activeShopToken}`,
      };

      const unconfirmed = await fetch(`${baseUrl}/batches`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          shopId: activeShopId,
          gtin: '8901000000001',
          productName: 'Unconfirmed Biscuits',
          category: 'snacks',
          expiryDate: '2026-12-10',
          dateType: 'best_before',
          qty: 4,
          listPricePaise: 4000,
          photoBase64: SAMPLE_JPEG_BASE64,
          capturedBy: 'Owner',
          confirmed: false,
        }),
      });
      expect(unconfirmed.status).toBe(400);

      // 2026-12-05 00:00 IST is in the past relative to FIXED_NOW_MS (17:30 IST Dec 5)
      const expired = await fetch(`${baseUrl}/batches`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          shopId: activeShopId,
          gtin: '8901000000002',
          productName: 'Expired Milk',
          category: 'dairy',
          expiryDate: '2026-12-05',
          dateType: 'use_by',
          qty: 2,
          listPricePaise: 5000,
          photoBase64: SAMPLE_JPEG_BASE64,
          capturedBy: 'Owner',
          confirmed: true,
        }),
      });
      expect(expired.status).toBe(400);

      // Missing photo fails
      const noPhoto = await fetch(`${baseUrl}/batches`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          shopId: activeShopId,
          productName: 'Manual Bread',
          category: 'bakery',
          expiryDate: '2026-12-10',
          dateType: 'best_before',
          qty: 2,
          listPricePaise: 3500,
          photoBase64: '',
          capturedBy: 'Owner',
          confirmed: true,
        }),
      });
      expect(noPhoto.status).toBe(400);

      // Policy rejects cold-chain dairy category on non-cold-chain shop (422 with clear reason)
      const coldChainRejected = await fetch(`${baseUrl}/batches`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          shopId: activeShopId,
          gtin: '8901000000004',
          productName: 'Fresh Paneer 200g',
          category: 'dairy',
          expiryDate: '2026-12-12',
          dateType: 'use_by',
          qty: 3,
          listPricePaise: 9000,
          photoBase64: SAMPLE_JPEG_BASE64,
          capturedBy: 'Owner',
          confirmed: true,
        }),
      });
      expect(coldChainRejected.status).toBe(422);
      const coldErr = (await coldChainRejected.json()) as { error: string };
      expect(coldErr.error).toMatch(/cold-chain/i);

      if (!pools) throw new Error('pools not initialized');
      const countRes = await pools.readPool.query<{ count: string }>(
        "SELECT COUNT(*)::text AS count FROM products WHERE gtin IN ('8901000000001', '8901000000004')",
      );
      expect(Number(countRes.rows[0]?.count ?? '0')).toBe(0);
    });

    it('auto-creates listings with live price, outbox event (no PII), and excludes team_demo from pilot counts', async () => {
      const authHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${activeShopToken}`,
      };

      expect(await (await fetch(`${baseUrl}/products/lookup?gtin=8901000000999`)).json()).toEqual({
        found: false,
        product: null,
      });

      const createPilotBatch = await fetch(`${baseUrl}/batches`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          shopId: activeShopId,
          gtin: '8901000000999',
          productName: 'Multigrain Rusk',
          category: 'bakery',
          expiryDate: '2026-12-10',
          dateType: 'best_before',
          qty: 6,
          listPricePaise: 5000,
          photoBase64: SAMPLE_JPEG_BASE64,
          capturedBy: 'Ramesh',
          confirmed: true,
        }),
      });
      expect(createPilotBatch.status).toBe(201);
      const pilotBatchBody = (await createPilotBatch.json()) as {
        batch: { id: string; productName: string; photoUrl: string; listing: { id: string } };
      };
      expect(pilotBatchBody.batch.listing.id).toBeTruthy();

      // Create a listing under team_demo shop (verifies Team demo shop badge & pilot count exclusion)
      const createDemoBatch = await fetch(`${baseUrl}/batches`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${demoShopToken}`,
        },
        body: JSON.stringify({
          shopId: demoShopId,
          productName: 'Demo Amul Butter',
          category: 'dairy',
          expiryDate: '2026-12-11',
          dateType: 'use_by',
          qty: 4,
          listPricePaise: 6000,
          photoBase64: SAMPLE_JPEG_BASE64,
          capturedBy: 'TeamDemo',
          confirmed: true,
        }),
      });
      expect(createDemoBatch.status).toBe(201);

      // Product lookup hits our products table & photo bytes served directly
      const lookup2 = (await (
        await fetch(`${baseUrl}/products/lookup?gtin=8901000000999`)
      ).json()) as { found: boolean; product: { name: string } };
      expect(lookup2.found).toBe(true);
      expect(lookup2.product.name).toBe('Multigrain Rusk');

      const photoRes = await fetch(`${baseUrl}${pilotBatchBody.batch.photoUrl}`);
      expect(photoRes.status).toBe(200);
      expect(Buffer.from(await photoRes.arrayBuffer()).toString('base64')).toBe(SAMPLE_JPEG_BASE64);

      // GET /shops & GET /listings never expose UPI IDs, FSSAI licences, or PIN hashes
      const shopsRes = await fetch(`${baseUrl}/shops`);
      const shopsRaw = await shopsRes.text();
      expect(shopsRaw).not.toContain('ramesh.secret@okaxis');
      expect(shopsRaw).not.toContain('teamdemo.secret@okicici');
      expect(shopsRaw).not.toContain('11223344556677');
      expect(shopsRaw).not.toContain('none (team demo shop)');
      const shopsData = JSON.parse(shopsRaw) as {
        pilotCount: number;
        teamDemoCount: number;
        shops: Array<{ id: string; badge: string | null }>;
      };
      expect(shopsData.pilotCount).toBe(1);
      expect(shopsData.teamDemoCount).toBe(1);
      expect(shopsData.shops.find((s) => s.id === demoShopId)?.badge).toBe('Team demo shop');
      expect(shopsData.shops.find((s) => s.id === activeShopId)?.badge).toBeNull();

      const listingsRes = await fetch(`${baseUrl}/listings`);
      expect(listingsRes.status).toBe(200);
      const listingsRaw = await listingsRes.text();
      expect(listingsRaw).not.toContain('ramesh.secret@okaxis');
      expect(listingsRaw).not.toContain('teamdemo.secret@okicici');
      expect(listingsRaw).not.toContain('11223344556677');

      const listingsData = JSON.parse(listingsRaw) as {
        pilotListingCount: number;
        teamDemoListingCount: number;
        listings: Array<{
          shopId: string;
          badge: string | null;
          productName: string;
          currentPricePaise: number;
          listPricePaise: number;
          floorPaise: number;
          delistAtIst: string;
        }>;
      };
      expect(listingsData.pilotListingCount).toBe(1);
      expect(listingsData.teamDemoListingCount).toBe(1);

      const demoListing = listingsData.listings.find((l) => l.shopId === demoShopId);
      expect(demoListing?.badge).toBe('Team demo shop');

      const pilotListing = listingsData.listings.find((l) => l.shopId === activeShopId);
      expect(pilotListing?.delistAtIst).toMatch(/\+05:30$/);
      // Live price at t=0 matches computePricePaise (10% initial discount on 5000 = 4500 paise, floor 50% = 2500)
      expect(pilotListing?.floorPaise).toBe(2500);
      expect(pilotListing?.currentPricePaise).toBe(
        computePricePaise(
          {
            floorPaise: pilotListing?.floorPaise ?? 2500,
            startDiscountBps: 1000,
            steepness: 100,
          },
          {
            listPricePaise: 5000,
            clearanceWindowMs: 1000,
            delistAtMs: FIXED_NOW_MS + 1000,
            nowMs: FIXED_NOW_MS,
          },
        ),
      );

      // Outbox recorded both batch_captured and listing_created on orders topic with zero PII
      if (!pools) throw new Error('pools not initialized');
      const outboxRes = await pools.readPool.query<{ event: string; payload: unknown }>(
        "SELECT event, payload FROM ledger_outbox WHERE event IN ('batch_captured', 'listing_created')",
      );
      const events = new Set(outboxRes.rows.map((r) => r.event));
      expect(events.has('batch_captured')).toBe(true);
      expect(events.has('listing_created')).toBe(true);
      const outboxStr = JSON.stringify(outboxRes.rows);
      expect(outboxStr).not.toContain('ramesh.secret@okaxis');
      expect(outboxStr).not.toContain('11223344556677');
    });
  },
);
