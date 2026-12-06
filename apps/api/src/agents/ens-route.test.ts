import type { Server } from 'node:http';
import { Pool } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createAppServer } from '../server.js';

describe('GET /agents endpoint (§4.9)', () => {
  const servers: Server[] = [];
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
});
