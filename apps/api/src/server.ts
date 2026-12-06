import { timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import type { ResolvedEnsAgentsResult } from '@shelflife/ens';
import type { Pool } from 'pg';
import {
  InventoryError,
  createBatchCapture,
  getBatchPhotoBytes,
  getLedgerPayloadByHash,
  listActiveShops,
  listShopBatches,
  lookupProductByGtin,
  type CreateBatchInput,
} from './inventory/service.js';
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
  adminToken?: string | undefined;
  runMarketCycle?: (() => Promise<Record<string, unknown>>) | undefined;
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

function parseCreateBatchBody(body: Record<string, unknown>): CreateBatchInput {
  return {
    shopId: typeof body['shopId'] === 'string' ? body['shopId'] : '',
    gtin: typeof body['gtin'] === 'string' ? body['gtin'] : undefined,
    productName: typeof body['productName'] === 'string' ? body['productName'] : undefined,
    category: typeof body['category'] === 'string' ? body['category'] : undefined,
    expiryDate: typeof body['expiryDate'] === 'string' ? body['expiryDate'] : '',
    dateType: typeof body['dateType'] === 'string' ? body['dateType'] : '',
    qty: typeof body['qty'] === 'number' ? body['qty'] : Number(body['qty']),
    photoBase64: typeof body['photoBase64'] === 'string' ? body['photoBase64'] : '',
    photoRef: typeof body['photoRef'] === 'string' ? body['photoRef'] : undefined,
    capturedBy: typeof body['capturedBy'] === 'string' ? body['capturedBy'] : '',
    confirmed: body['confirmed'] === true,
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

/** Create the modular ShelfLife HTTP server serving both API routes and built PWA assets (§4.2, §16). */
export function createAppServer(options: AppServerOptions): Server {
  const nowFn = options.nowMs ?? (() => Date.now());
  const networkLabel = options.network ?? 'testnet';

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

        if (method === 'POST' && url.pathname === '/admin/agent/run-cycle') {
          const expectedToken = options.adminToken?.trim();
          const providedToken = extractBearerOrAdminToken(req);
          if (!expectedToken || !providedToken || !safeTokenEquals(providedToken, expectedToken)) {
            sendJson(res, 401, { error: 'Unauthorized' });
            return;
          }
          if (!options.runMarketCycle) {
            sendJson(res, 503, { error: 'Market agent loop not configured' });
            return;
          }
          const result = await options.runMarketCycle();
          sendJson(res, 200, result, { 'Cache-Control': 'no-store' });
          return;
        }

        if (method === 'GET' && url.pathname === '/shops') {
          const shops = await listActiveShops(options.readPool);
          sendJson(res, 200, { shops });
          return;
        }

        if (method === 'GET' && url.pathname === '/products/lookup') {
          const gtin = url.searchParams.get('gtin') ?? '';
          const product = await lookupProductByGtin(options.readPool, gtin);
          sendJson(res, 200, { found: product !== null, product });
          return;
        }

        if (method === 'POST' && url.pathname === '/batches') {
          const body = await readJsonBody(req);
          const batch = await createBatchCapture(
            options.writePool,
            parseCreateBatchBody(body),
            nowFn(),
          );
          sendJson(res, 201, { batch });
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
          const shopId = url.searchParams.get('shopId')?.trim() ?? '';
          if (!shopId) {
            sendJson(res, 400, { error: 'shopId query parameter is required' });
            return;
          }
          const batches = await listShopBatches(options.readPool, shopId);
          sendJson(res, 200, { batches });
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
