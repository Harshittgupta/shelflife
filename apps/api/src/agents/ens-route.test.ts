import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool } from 'pg';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createAppServer } from '../server.js';

describe('GET /agents, POST /admin/agent/run-cycle, and / + /shop static routes', () => {
  const servers: Server[] = [];
  const tempDirs: string[] = [];
  const unusedPool = new Pool({
    connectionString: 'postgres://unused:unused@127.0.0.1:5432/unused',
  });

  afterAll(async () => {
    for (const srv of servers) {
      await new Promise<void>((res) => {
        srv.close(() => {
          res();
        });
      });
    }
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
    await unusedPool.end();
  });

  async function listenServer(server: Server): Promise<string> {
    servers.push(server);
    return new Promise<string>((res) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (!addr || typeof addr !== 'object') {
          throw new Error('Unexpected address');
        }
        res(`http://127.0.0.1:${String(addr.port)}`);
      });
    });
  }

  it('returns an empty agents list when ENS is not configured', async () => {
    const baseUrl = await listenServer(
      createAppServer({
        writePool: unusedPool,
        readPool: unusedPool,
      }),
    );

    const res = await fetch(`${baseUrl}/agents`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { configured: boolean; agents: unknown[] };
    expect(body).toEqual({
      configured: false,
      network: 'sepolia',
      parentName: null,
      agents: [],
    });
  });

  it('returns resolved ENSv2 agents from getAgents provider', async () => {
    const baseUrl = await listenServer(
      createAppServer({
        writePool: unusedPool,
        readPool: unusedPool,
        getAgents: () =>
          Promise.resolve({
            configured: true,
            network: 'sepolia',
            parentName: 'shelflife-agents.eth',
            agents: [
              {
                role: 'market',
                ensName: 'market.shelflife-agents.eth',
                ensAppUrl: 'https://sepolia.app.ens.domains/market.shelflife-agents.eth',
                resolverAddress: '0x898412a2ee395D8f3C1cdcC1Fe3A184e62f3e670',
                hederaAddressHex: '0x0000000000000000000000000000000000b34281',
                hederaAccountId: '0.0.11747969',
                texts: { 'agent-endpoint[x402]': 'https://shelflife-w5uc.onrender.com/quote' },
                paymentPreferencesHex: '0x0001000002012800',
                paymentPreferences: [],
              },
            ],
          }),
      }),
    );

    const res = await fetch(`${baseUrl}/agents`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      configured: boolean;
      parentName: string;
      agents: Array<{ ensName: string; hederaAccountId: string }>;
    };
    expect(body.configured).toBe(true);
    expect(body.parentName).toBe('shelflife-agents.eth');
    expect(body.agents[0]?.ensName).toBe('market.shelflife-agents.eth');
    expect(body.agents[0]?.hederaAccountId).toBe('0.0.11747969');
  });

  it('rejects POST /admin/agent/run-cycle without valid ADMIN_TOKEN and executes one cycle when authorized', async () => {
    const runSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 'no action',
      decision: { outcome: 'steady', reason: 'Within working band' },
    });

    const baseUrl = await listenServer(
      createAppServer({
        writePool: unusedPool,
        readPool: unusedPool,
        adminToken: 'secret-test-token-123',
        runMarketCycle: runSpy,
      }),
    );

    const missingAuth = await fetch(`${baseUrl}/admin/agent/run-cycle`, { method: 'POST' });
    expect(missingAuth.status).toBe(401);
    expect(runSpy).not.toHaveBeenCalled();

    const wrongAuth = await fetch(`${baseUrl}/admin/agent/run-cycle`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong-token' },
    });
    expect(wrongAuth.status).toBe(401);
    expect(runSpy).not.toHaveBeenCalled();

    const validAuth = await fetch(`${baseUrl}/admin/agent/run-cycle`, {
      method: 'POST',
      headers: { Authorization: 'Bearer secret-test-token-123' },
    });
    expect(validAuth.status).toBe(200);
    expect(await validAuth.json()).toEqual({
      ok: true,
      status: 'no action',
      decision: { outcome: 'steady', reason: 'Within working band' },
    });
    expect(runSpy).toHaveBeenCalledTimes(1);
  });

  it('serves dashboard at / and shop PWA at /shop from built dist directory', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shelflife-dist-'));
    tempDirs.push(dir);
    mkdirSync(join(dir, 'shop'), { recursive: true });
    writeFileSync(join(dir, 'index.html'), '<html>dashboard-root</html>');
    writeFileSync(join(dir, 'shop', 'index.html'), '<html>shop-pwa</html>');

    const baseUrl = await listenServer(
      createAppServer({
        writePool: unusedPool,
        readPool: unusedPool,
        webDistDir: dir,
      }),
    );

    const rootRes = await fetch(`${baseUrl}/`);
    expect(rootRes.status).toBe(200);
    expect(await rootRes.text()).toBe('<html>dashboard-root</html>');

    const shopRes = await fetch(`${baseUrl}/shop`);
    expect(shopRes.status).toBe(200);
    expect(await shopRes.text()).toBe('<html>shop-pwa</html>');
  });

  it('validates and serves GET /agents/resolve?name=... for ENS-driven live verification', async () => {
    const resolveSpy = vi.fn().mockResolvedValue({
      configured: true,
      network: 'sepolia',
      ensName: 'custom-vendor.eth',
      ensAppUrl: 'https://sepolia.app.ens.domains/custom-vendor.eth',
      resolverAddress: '0x00000000000000000000000000000000000000bb',
      hederaAccountId: '0.0.654321',
      hederaAddressHex: '0x000000000000000000000000000000000009fbee',
      endpoint: 'https://custom-vendor.example.test/quote',
      probeUrl: 'https://custom-vendor.example.test/quote',
      texts: {},
      paymentPreferencesHex: '0x0001000002012800',
      paymentPreferences: [],
      probe: { ok: true, httpStatus: 402, accepts: [], error: null },
      verification: {
        verified: true,
        payToMatchesEns: true,
        assetMatchesEns: true,
        badgeText: 'verified: 402 pay-to matches ENS',
        reasons: [],
        checks: [],
      },
    });

    const baseUrl = await listenServer(
      createAppServer({
        writePool: unusedPool,
        readPool: unusedPool,
        resolveAgentByName: resolveSpy,
      }),
    );

    const badReq = await fetch(`${baseUrl}/agents/resolve?name=invalid`);
    expect(badReq.status).toBe(400);
    expect(resolveSpy).not.toHaveBeenCalled();

    const goodReq = await fetch(`${baseUrl}/agents/resolve?name=Custom-Vendor.eth`);
    expect(goodReq.status).toBe(200);
    expect(resolveSpy).toHaveBeenCalledWith('custom-vendor.eth');
    const body = (await goodReq.json()) as {
      hederaAccountId: string;
      verification: { verified: boolean; badgeText: string };
    };
    expect(body.hederaAccountId).toBe('0.0.654321');
    expect(body.verification.verified).toBe(true);
    expect(body.verification.badgeText).toBe('verified: 402 pay-to matches ENS');
  });
});
