import { timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import type { EnsX402DiscoveryResult, ResolvedEnsAgentsResult } from '@shelflife/ens';
import { MirrorNodeClient } from '@shelflife/hedera';
import type { Pool } from 'pg';
import {
  approveBuyer,
  createPendingBuyer,
  listAdminBuyers,
  listPublicBuyers,
  markBuyerAsTestEntry,
  type CreateBuyerInput,
} from './buyers/service.js';
import { ClaimsCoordinator } from './claims/service.js';
import {
  InventoryError,
  createBatchCapture,
  getBatchPhotoBytes,
  getLedgerPayloadByHash,
  listActiveShops,
  listPublicListings,
  listShopBatches,
  lookupProductByGtin,
  type CreateBatchInput,
} from './inventory/service.js';
import {
  approveShop,
  createPendingShop,
  listAdminShops,
  loginShopWithPin,
  markShopAsTestEntry,
  verifyShopSession,
  type CreateShopInput,
  type ShopFloorPolicyConfig,
  type ShopSession,
} from './shops/service.js';
import type { X402Service } from './x402/service.js';

const MAX_JSON_BODY_BYTES = 700_000;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export interface AppServerOptions {
  writePool: Pool;
  readPool: Pool;
  x402?: X402Service | undefined;
  getAgentLedger?: (() => Promise<Record<string, unknown>>) | undefined;
  getAgents?: (() => Promise<ResolvedEnsAgentsResult>) | undefined;
  resolveAgentByName?: ((ensName: string) => Promise<EnsX402DiscoveryResult>) | undefined;
  adminToken?: string | undefined;
  runMarketCycle?: (() => Promise<Record<string, unknown>>) | undefined;
  claimsCoordinator?: ClaimsCoordinator | undefined;
  onClaimsChanged?: (() => Promise<void>) | undefined;
  webDistDir?: string | undefined;
  network?: string | undefined;
  nowMs?: (() => number) | undefined;
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(payload)),
    ...(extraHeaders ?? {}),
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    total += buf.length;
    if (total > MAX_JSON_BODY_BYTES) {
      throw new InventoryError('Request body too large', 413);
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new InventoryError('Invalid JSON request body', 400);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new InventoryError('JSON request body must be an object', 400);
  }
  return parsed as Record<string, unknown>;
}

function tryServeStatic(res: ServerResponse, webDistDir: string, pathname: string): boolean {
  if (!existsSync(webDistDir)) return false;

  const cleanRel = normalize(pathname === '/' ? 'index.html' : pathname).replace(/^[/\\]+/, '');
  const candidate = resolve(webDistDir, cleanRel);
  const rootResolved = resolve(webDistDir);
  if (!candidate.startsWith(rootResolved)) return false;

  let target = candidate;
  if (!existsSync(target) || statSync(target).isDirectory()) {
    const dirIndex =
      existsSync(target) && statSync(target).isDirectory() ? join(target, 'index.html') : null;
    if (dirIndex && existsSync(dirIndex)) {
      target = dirIndex;
    } else {
      const fallback = join(rootResolved, 'index.html');
      if (!existsSync(fallback)) return false;
      target = fallback;
    }
  }

  const data = readFileSync(target);
  const mime = MIME_TYPES[extname(target).toLowerCase()] ?? 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': String(data.length),
  });
  res.end(data);
  return true;
}

function parseOptionalInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return undefined;
}

function parseFloorPolicyInput(raw: unknown): Partial<ShopFloorPolicyConfig> | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const policy: Partial<ShopFloorPolicyConfig> = {};
  const fields = [
    'minFloorPaise',
    'minStartDiscountBps',
    'maxStartDiscountBps',
    'minSteepness',
    'maxSteepness',
    'defaultStartDiscountBps',
    'defaultSteepness',
    'defaultFloorPaise',
  ] as const;
  for (const field of fields) {
    const num = parseOptionalInt(obj[field]);
    if (num !== undefined) policy[field] = num;
  }
  if (Array.isArray(obj['excludedCategories'])) {
    policy.excludedCategories = obj['excludedCategories'].filter(
      (v): v is string => typeof v === 'string',
    );
  }
  return policy;
}

function parseCreateShopBody(body: Record<string, unknown>): CreateShopInput {
  const excludedCategories = Array.isArray(body['excludedCategories'])
    ? body['excludedCategories'].filter((v): v is string => typeof v === 'string')
    : undefined;
  return {
    shopName: typeof body['shopName'] === 'string' ? body['shopName'] : '',
    shopType: typeof body['shopType'] === 'string' ? body['shopType'] : 'pilot',
    fssaiLicence: typeof body['fssaiLicence'] === 'string' ? body['fssaiLicence'] : '',
    upiId: typeof body['upiId'] === 'string' ? body['upiId'] : '',
    coldChainApproved: body['coldChainApproved'] === true,
    hederaAccount: typeof body['hederaAccount'] === 'string' ? body['hederaAccount'] : undefined,
    floorPolicy: parseFloorPolicyInput(body['floorPolicy']),
    excludedCategories,
  };
}

function parseCreateBuyerBody(body: Record<string, unknown>): CreateBuyerInput {
  const rulesObj =
    typeof body['rules'] === 'object' && body['rules'] !== null && !Array.isArray(body['rules'])
      ? (body['rules'] as Record<string, unknown>)
      : {};
  const catsRaw = rulesObj['categories'] ?? body['categories'];
  const categories = Array.isArray(catsRaw)
    ? catsRaw.filter((v): v is string => typeof v === 'string')
    : undefined;
  return {
    name: typeof body['name'] === 'string' ? body['name'] : '',
    type: typeof body['type'] === 'string' ? body['type'] : 'household',
    buyerType: typeof body['buyerType'] === 'string' ? body['buyerType'] : 'pilot',
    hederaAccount: typeof body['hederaAccount'] === 'string' ? body['hederaAccount'] : undefined,
    rules: {
      categories,
      maxPricePerUnitPaise:
        parseOptionalInt(rulesObj['maxPricePerUnitPaise'] ?? body['maxPricePerUnitPaise']) ?? 0,
      minQty: parseOptionalInt(rulesObj['minQty'] ?? body['minQty']) ?? 0,
      maxQty: parseOptionalInt(rulesObj['maxQty'] ?? body['maxQty']),
      dailyBudgetPaise:
        parseOptionalInt(rulesObj['dailyBudgetPaise'] ?? body['dailyBudgetPaise']) ?? 0,
    },
  };
}

function parseCreateBatchBody(
  body: Record<string, unknown>,
  sessionShopId: string,
): CreateBatchInput {
  const rawShopId = typeof body['shopId'] === 'string' ? body['shopId'].trim() : '';
  return {
    shopId: rawShopId || sessionShopId,
    gtin: typeof body['gtin'] === 'string' ? body['gtin'] : undefined,
    productName: typeof body['productName'] === 'string' ? body['productName'] : undefined,
    category: typeof body['category'] === 'string' ? body['category'] : undefined,
    expiryDate: typeof body['expiryDate'] === 'string' ? body['expiryDate'] : '',
    dateType: typeof body['dateType'] === 'string' ? body['dateType'] : '',
    qty: typeof body['qty'] === 'number' ? body['qty'] : Number(body['qty']),
    listPricePaise:
      typeof body['listPricePaise'] === 'number'
        ? body['listPricePaise']
        : Number(body['listPricePaise']),
    floorPaise: parseOptionalInt(body['floorPaise']),
    photoBase64: typeof body['photoBase64'] === 'string' ? body['photoBase64'] : '',
    photoRef: typeof body['photoRef'] === 'string' ? body['photoRef'] : undefined,
    capturedBy: typeof body['capturedBy'] === 'string' ? body['capturedBy'] : '',
    confirmed: body['confirmed'] === true,
  };
}

function normalizeTxForHashscan(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const atMatch = /^([^@]+)@(\d+)\.(\d+)$/.exec(trimmed);
  if (atMatch?.[1] && atMatch[2] && atMatch[3]) {
    return `${atMatch[1]}-${atMatch[2]}-${atMatch[3]}`;
  }
  return trimmed.includes('@') ? trimmed.replaceAll('@', '-') : trimmed;
}

function formatDemoEventRow(
  row: {
    id: string;
    event: string;
    payload: Record<string, unknown>;
    hcs_topic: string;
    hcs_seq: string | null;
    created_at: Date | string;
  },
  network: 'testnet' | 'mainnet',
  topicMap: Record<string, string | undefined>,
): {
  id: string;
  ts: string;
  istTime: string;
  actor: 'SHOP' | 'BUYER' | 'MARKET' | 'ESCROW' | 'EXTERNAL';
  message: string;
  hashscanUrl: string | null;
} {
  const p = row.payload ?? {};
  const created = row.created_at instanceof Date ? row.created_at : new Date(row.created_at);
  const istTime = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(created);

  let actor: 'SHOP' | 'BUYER' | 'MARKET' | 'ESCROW' | 'EXTERNAL' = 'MARKET';
  if (row.event === 'forecast_call_paid') {
    actor = p['internal'] === true || p['isInternal'] === true ? 'BUYER' : 'EXTERNAL';
  } else if (row.event === 'buyer_claim_matched' || row.event === 'claim_order_created') {
    actor = 'BUYER';
  } else if (row.event === 'listing_created' || row.event === 'order_handoff_confirmed') {
    actor = 'SHOP';
  } else if (
    row.event.startsWith('escrow_') ||
    row.event === 'order_sale_settled' ||
    row.hcs_topic === 'orders'
  ) {
    actor = 'ESCROW';
  }

  let message = typeof p['reason'] === 'string' && p['reason'].trim() ? p['reason'].trim() : '';
  if (!message) {
    if (row.event === 'forecast_call_paid') {
      const asset = typeof p['asset'] === 'string' ? p['asset'] : 'HBAR';
      const amt = typeof p['amount'] === 'string' ? p['amount'] : '?';
      message = `Paid /quote call (${amt} ${asset} units)`;
    } else if (row.event === 'listing_created') {
      const name = typeof p['productName'] === 'string' ? p['productName'] : 'Listing';
      const qty = typeof p['qty'] === 'number' ? String(p['qty']) : '?';
      message = `Listed ${name} (qty ${qty})`;
    } else {
      const outcome = typeof p['outcome'] === 'string' ? p['outcome'] : row.event;
      const acct = typeof p['escrowAccount'] === 'string' ? ` (${p['escrowAccount']})` : '';
      message = `${outcome}${acct}`;
    }
  }

  const txRef =
    normalizeTxForHashscan(p['releaseTxId']) ??
    normalizeTxForHashscan(p['refundTxId']) ??
    normalizeTxForHashscan(p['fundingTxId']) ??
    normalizeTxForHashscan(p['txRef']) ??
    normalizeTxForHashscan(p['txId']);

  const topicId = topicMap[row.hcs_topic];
  const hashscanUrl = txRef
    ? `https://hashscan.io/${network}/transaction/${txRef}`
    : topicId && row.hcs_seq
      ? `https://hashscan.io/${network}/topic/${topicId}`
      : null;

  return {
    id: String(row.id),
    ts: created.toISOString(),
    istTime,
    actor,
    message,
    hashscanUrl,
  };
}

function extractBearerOrAdminToken(req: IncomingMessage): string | null {
  const headerToken = req.headers['x-admin-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  const auth = req.headers['authorization'];
  if (typeof auth === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match?.[1]) return match[1].trim();
  }
  return null;
}

function safeTokenEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function requireAdminToken(
  req: IncomingMessage,
  options: AppServerOptions,
  res: ServerResponse,
): boolean {
  const expectedToken = options.adminToken?.trim();
  const providedToken = extractBearerOrAdminToken(req);
  if (!expectedToken || !providedToken || !safeTokenEquals(providedToken, expectedToken)) {
    sendJson(res, 401, { error: 'Unauthorized' });
    return false;
  }
  return true;
}

async function requireShopSession(
  req: IncomingMessage,
  readPool: Pool,
  nowMs: number,
  res: ServerResponse,
): Promise<ShopSession | null> {
  const auth = req.headers['authorization'];
  const rawToken =
    typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')
      ? auth.slice(7).trim()
      : '';
  if (!rawToken) {
    sendJson(res, 401, { error: 'Shop session token required' });
    return null;
  }
  const session = await verifyShopSession(readPool, rawToken, nowMs);
  if (!session) {
    sendJson(res, 401, { error: 'Invalid or expired shop session' });
    return null;
  }
  return session;
}

/** Create the modular ShelfLife HTTP server serving both API routes and built PWA assets (§4.2, §16). */
export function createAppServer(options: AppServerOptions): Server {
  const nowFn = options.nowMs ?? (() => Date.now());
  const networkLabel = options.network ?? 'testnet';
  const claims =
    options.claimsCoordinator ??
    new ClaimsCoordinator({
      writePool: options.writePool,
      readPool: options.readPool,
      mirrorNode: new MirrorNodeClient(),
      network: networkLabel === 'mainnet' ? 'mainnet' : 'testnet',
      handoffCodeSecret: options.adminToken,
      nowMs: nowFn,
    });

  return createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? '/', 'http://localhost');
        const method = (req.method ?? 'GET').toUpperCase();

        // Health endpoint for Render uptime pinger (no auth, no secrets; §16)
        if (method === 'GET' && url.pathname === '/health') {
          sendJson(res, 200, {
            ok: true,
            service: 'shelflife-api',
            network: networkLabel,
          });
          return;
        }

        if (method === 'GET' && url.pathname === '/events') {
          const outboxRes = await options.readPool.query<{
            id: string;
            event: string;
            payload: Record<string, unknown>;
            hcs_topic: string;
            hcs_seq: string | null;
            created_at: Date;
          }>(
            `SELECT id::text AS id, event, payload, hcs_topic, hcs_seq::text AS hcs_seq, created_at
               FROM ledger_outbox
              WHERE event NOT IN ('hcs_relay_smoke_check', 'system_check')
              ORDER BY id DESC
              LIMIT 30`,
          );
          const topicMap: Record<string, string | undefined> = {
            sales: process.env['HCS_TOPIC_SALES'],
            orders: process.env['HCS_TOPIC_ORDERS'],
            fees: process.env['HCS_TOPIC_FEES'],
            costs: process.env['HCS_TOPIC_COSTS'],
            'forecast-calls': process.env['HCS_TOPIC_FORECAST_CALLS'],
            'agent-decisions': process.env['HCS_TOPIC_AGENT_DECISIONS'],
          };
          const net = options.network ?? 'testnet';
          const events = [...outboxRes.rows]
            .reverse()
            .map((r) => formatDemoEventRow(r, net, topicMap));
          sendJson(res, 200, { events }, { 'Cache-Control': 'no-store' });
          return;
        }

        if (method === 'GET' && url.pathname === '/agent/ledger') {
          if (!options.getAgentLedger) {
            sendJson(res, 503, { error: 'Agent ledger not configured' });
            return;
          }
          const ledger = await options.getAgentLedger();
          sendJson(res, 200, ledger, { 'Cache-Control': 'no-store' });
          return;
        }

        if (method === 'GET' && url.pathname === '/agents') {
          const result: ResolvedEnsAgentsResult = options.getAgents
            ? await options.getAgents()
            : { configured: false, network: 'sepolia', parentName: null, agents: [] };
          sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
          return;
        }

        if (method === 'GET' && url.pathname === '/agents/resolve') {
          const ensName = url.searchParams.get('name')?.trim().toLowerCase() ?? '';
          if (!ensName || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(ensName)) {
            sendJson(res, 400, {
              error: 'Valid ENS name query parameter (?name=...) is required',
            });
            return;
          }
          if (!options.resolveAgentByName) {
            sendJson(res, 503, {
              error: 'ENS resolver is not configured (requires SEPOLIA_RPC_URL)',
            });
            return;
          }
          const resolved = await options.resolveAgentByName(ensName);
          sendJson(res, 200, resolved, { 'Cache-Control': 'no-store' });
          return;
        }

        if (method === 'POST' && url.pathname === '/admin/agent/run-cycle') {
          if (!requireAdminToken(req, options, res)) return;
          if (!options.runMarketCycle) {
            sendJson(res, 503, { error: 'Market agent loop not configured' });
            return;
          }
          const result = await options.runMarketCycle();
          sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
          return;
        }

        if (method === 'GET' && url.pathname === '/admin/shops') {
          if (!requireAdminToken(req, options, res)) return;
          const result = await listAdminShops(options.readPool);
          sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
          return;
        }

        const approveMatch = /^\/admin\/shops\/([^/]+)\/approve$/.exec(url.pathname);
        if (method === 'POST' && approveMatch) {
          if (!requireAdminToken(req, options, res)) return;
          const shopId = decodeURIComponent(approveMatch[1] ?? '');
          const body = await readJsonBody(req);
          const result = await approveShop(options.writePool, shopId, {
            approvedBy: typeof body['approvedBy'] === 'string' ? body['approvedBy'] : undefined,
            coldChainApproved:
              typeof body['coldChainApproved'] === 'boolean'
                ? body['coldChainApproved']
                : undefined,
          });
          sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
          return;
        }

        const testShopMatch = /^\/admin\/shops\/([^/]+)\/test-entry$/.exec(url.pathname);
        if (method === 'POST' && testShopMatch) {
          if (!requireAdminToken(req, options, res)) return;
          const shopId = decodeURIComponent(testShopMatch[1] ?? '');
          const result = await markShopAsTestEntry(options.writePool, shopId);
          sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
          return;
        }

        if (method === 'GET' && url.pathname === '/shops') {
          const result = await listActiveShops(options.readPool);
          sendJson(res, 200, result);
          return;
        }

        if (method === 'POST' && url.pathname === '/shops') {
          const body = await readJsonBody(req);
          const shop = await createPendingShop(options.writePool, parseCreateShopBody(body));
          sendJson(res, 201, { shop });
          return;
        }

        if (method === 'POST' && url.pathname === '/shops/login') {
          const body = await readJsonBody(req);
          const shopId = typeof body['shopId'] === 'string' ? body['shopId'] : '';
          const pin = typeof body['pin'] === 'string' ? body['pin'] : '';
          const result = await loginShopWithPin(options.writePool, { shopId, pin }, nowFn());
          sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
          return;
        }

        if (method === 'GET' && url.pathname === '/listings') {
          const result = await listPublicListings(options.readPool, nowFn());
          sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
          return;
        }

        if (method === 'GET' && url.pathname === '/buyers') {
          const result = await listPublicBuyers(options.readPool, nowFn());
          sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
          return;
        }

        if (method === 'POST' && url.pathname === '/buyers') {
          const body = await readJsonBody(req);
          const buyer = await createPendingBuyer(options.writePool, parseCreateBuyerBody(body));
          sendJson(res, 201, { buyer });
          return;
        }

        if (method === 'GET' && url.pathname === '/admin/buyers') {
          if (!requireAdminToken(req, options, res)) return;
          const result = await listAdminBuyers(options.readPool);
          sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
          return;
        }

        const approveBuyerMatch = /^\/admin\/buyers\/([^/]+)\/approve$/.exec(url.pathname);
        if (method === 'POST' && approveBuyerMatch) {
          if (!requireAdminToken(req, options, res)) return;
          const buyerId = decodeURIComponent(approveBuyerMatch[1] ?? '');
          const body = await readJsonBody(req);
          const result = await approveBuyer(options.writePool, buyerId, {
            approvedBy: typeof body['approvedBy'] === 'string' ? body['approvedBy'] : undefined,
            hederaAccount:
              typeof body['hederaAccount'] === 'string' ? body['hederaAccount'] : undefined,
          });
          sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
          return;
        }

        const testBuyerMatch = /^\/admin\/buyers\/([^/]+)\/test-entry$/.exec(url.pathname);
        if (method === 'POST' && testBuyerMatch) {
          if (!requireAdminToken(req, options, res)) return;
          const buyerId = decodeURIComponent(testBuyerMatch[1] ?? '');
          const result = await markBuyerAsTestEntry(options.writePool, buyerId);
          sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
          return;
        }

        if (method === 'GET' && url.pathname === '/claims') {
          const result = await claims.listPublicClaims();
          sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
          return;
        }

        const buyerOrdersMatch = /^\/buyers\/([^/]+)\/orders$/.exec(url.pathname);
        if (method === 'GET' && buyerOrdersMatch) {
          const buyerId = decodeURIComponent(buyerOrdersMatch[1] ?? '');
          const result = await claims.listBuyerOrders(buyerId);
          sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
          return;
        }

        const buyerMatchesMatch = /^\/buyers\/([^/]+)\/matches$/.exec(url.pathname);
        if (method === 'GET' && buyerMatchesMatch) {
          const buyerId = decodeURIComponent(buyerMatchesMatch[1] ?? '');
          const result = await claims.listBuyerMatches(buyerId);
          sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
          return;
        }

        const buyerRunMatch = /^\/buyers\/([^/]+)\/run$/.exec(url.pathname);
        if (method === 'POST' && buyerRunMatch) {
          const buyerId = decodeURIComponent(buyerRunMatch[1] ?? '');
          const result = await claims.processAutoClaims({
            trigger: 'buyer_run_now',
            targetBuyerId: buyerId,
          });
          await options.onClaimsChanged?.().catch(() => undefined);
          const matches = await claims.listBuyerMatches(buyerId);
          sendJson(res, 200, { ok: true, ...result, ...matches }, { 'Cache-Control': 'no-store' });
          return;
        }

        if (method === 'GET' && url.pathname === '/shop/claims') {
          const session = await requireShopSession(req, options.readPool, nowFn(), res);
          if (!session) return;
          const result = await claims.listShopClaims(session.shopId);
          sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
          return;
        }

        const handoffMatch = /^\/orders\/([^/]+)\/handoff$/.exec(url.pathname);
        if (method === 'POST' && handoffMatch) {
          const session = await requireShopSession(req, options.readPool, nowFn(), res);
          if (!session) return;
          const orderId = decodeURIComponent(handoffMatch[1] ?? '');
          const body = await readJsonBody(req);
          const pickupCode = typeof body['pickupCode'] === 'string' ? body['pickupCode'] : '';
          const buyerConfirmed = body['buyerConfirmed'] === true;
          const result = await claims.confirmAndReleaseHandoff({
            orderId,
            shopId: session.shopId,
            pickupCode,
            buyerConfirmed,
          });
          await options.onClaimsChanged?.().catch(() => undefined);
          sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
          return;
        }

        if (method === 'POST' && url.pathname === '/admin/claims/run-tick') {
          if (!requireAdminToken(req, options, res)) return;
          const result = await claims.processAutoClaims({ trigger: 'manual_admin_tick' });
          await options.onClaimsChanged?.().catch(() => undefined);
          sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
          return;
        }

        if (method === 'POST' && url.pathname === '/admin/claims/refund-expired') {
          if (!requireAdminToken(req, options, res)) return;
          const refunded = await claims.refundExpiredClaims();
          await options.onClaimsChanged?.().catch(() => undefined);
          sendJson(res, 200, { refunded }, { 'Cache-Control': 'no-store' });
          return;
        }

        if (method === 'GET' && url.pathname === '/products/lookup') {
          const gtin = url.searchParams.get('gtin') ?? '';
          const product = await lookupProductByGtin(options.readPool, gtin);
          sendJson(res, 200, { found: product !== null, product });
          return;
        }

        if (method === 'POST' && url.pathname === '/batches') {
          const session = await requireShopSession(req, options.readPool, nowFn(), res);
          if (!session) return;
          const body = await readJsonBody(req);
          const input = parseCreateBatchBody(body, session.shopId);
          if (input.shopId !== session.shopId) {
            sendJson(res, 403, {
              error: 'Forbidden: shop session cannot create batches for another shop',
            });
            return;
          }
          const batch = await createBatchCapture(options.writePool, input, nowFn());
          sendJson(res, 201, { batch });
          if (options.claimsCoordinator) {
            void options.claimsCoordinator
              .processAutoClaims({ trigger: 'listing_created' })
              .then(() => options.onClaimsChanged?.())
              .catch(() => undefined);
          }
          return;
        }

        if (method === 'GET' && (url.pathname === '/forecast' || url.pathname === '/quote')) {
          if (!options.x402) {
            sendJson(res, 503, { error: 'x402 service not configured' });
            return;
          }
          const host = typeof req.headers['host'] === 'string' ? req.headers['host'] : 'localhost';
          const forwardedProto =
            typeof req.headers['x-forwarded-proto'] === 'string'
              ? req.headers['x-forwarded-proto'].split(',')[0]?.trim()
              : undefined;
          const scheme = forwardedProto || url.protocol.replace(/:$/, '');
          const requestUrl = `${scheme}://${host}${req.url ?? url.pathname}`;
          const result =
            url.pathname === '/forecast'
              ? await options.x402.handleForecastRequest({
                  searchParams: url.searchParams,
                  headers: req.headers,
                  requestUrl,
                })
              : await options.x402.handleQuoteRequest({
                  searchParams: url.searchParams,
                  headers: req.headers,
                  requestUrl,
                });
          sendJson(res, result.statusCode, result.body, result.headers);
          return;
        }

        if (method === 'GET' && url.pathname === '/batches') {
          const session = await requireShopSession(req, options.readPool, nowFn(), res);
          if (!session) return;
          const requestedShopId = url.searchParams.get('shopId')?.trim() || session.shopId;
          if (requestedShopId !== session.shopId) {
            sendJson(res, 403, { error: 'Forbidden: shop session cannot view another shop' });
            return;
          }
          const batches = await listShopBatches(options.readPool, requestedShopId, nowFn());
          sendJson(res, 200, { batches }, { 'Cache-Control': 'no-store' });
          return;
        }

        const photoMatch = /^\/batches\/([^/]+)\/photo$/.exec(url.pathname);
        if (method === 'GET' && photoMatch) {
          const batchId = photoMatch[1] ?? '';
          const bytes = await getBatchPhotoBytes(options.readPool, batchId);
          if (!bytes) {
            sendJson(res, 404, { error: 'Photo not found' });
            return;
          }
          res.writeHead(200, {
            'Content-Type': 'image/jpeg',
            'Content-Length': String(bytes.length),
            'Cache-Control': 'public, max-age=3600',
          });
          res.end(bytes);
          return;
        }

        const ledgerPayloadMatch = /^\/ledger\/payloads\/([^/]+)$/.exec(url.pathname);
        if (method === 'GET' && ledgerPayloadMatch) {
          const hash = decodeURIComponent(ledgerPayloadMatch[1] ?? '');
          const payload = await getLedgerPayloadByHash(options.readPool, hash);
          if (!payload) {
            sendJson(res, 404, { error: 'Payload not found' });
            return;
          }
          sendJson(res, 200, { hash, json: payload });
          return;
        }

        if (
          method === 'GET' &&
          options.webDistDir &&
          tryServeStatic(res, options.webDistDir, url.pathname)
        ) {
          return;
        }

        sendJson(res, 404, { error: 'Not found' });
      } catch (err: unknown) {
        if (err instanceof InventoryError) {
          sendJson(res, err.statusCode, { error: err.message });
          return;
        }
        const message = err instanceof Error ? err.message : 'Internal server error';
        sendJson(res, 500, { error: message });
      }
    })();
  });
}
