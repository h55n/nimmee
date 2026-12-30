import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  normalizeTelegramHistoryIngress, type InstallationScope,
} from '../telegram-webhook/normalize.ts';
import {
  openTelegramHistoryCache, type HistoryScope, type HistoryOperation,
} from '../../local/telegram-history/index.ts';
import { parseScope, key } from '../../local/telegram-history/validation.ts';

const limit = 65_536;
const media = 'application/json';
const sessionHeader = 'x-nimmee-fixture-session';
const secretHeader = 'x-telegram-bot-api-secret-token';
const maxTime = 253402300799999;
const instant = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= maxTime;
const sameRoute = (a: InstallationScope, b: InstallationScope) =>
  a.workspaceId === b.workspaceId && a.installationId === b.installationId &&
  a.routeId === b.routeId && a.revision === b.revision;

export interface Grant {
  readonly telegram: InstallationScope;
  readonly history: HistoryScope;
  readonly chatKind: 'private' | 'group' | 'supergroup';
  readonly secret: string;
  readonly expiresAtMs: number;
  readonly canIngest: boolean;
  readonly canRead: boolean;
}

export interface Options {
  readonly path: string;
  readonly mode: 'create-new' | 'open-existing';
  readonly binding: Grant;
  readonly currentGrant: () => Grant | undefined;
  readonly now: () => number;
  readonly onCaptured?: () => void;
}

function one(req: IncomingMessage, name: string): string | undefined {
  const values = req.headersDistinct[name];
  return values?.length === 1 ? values[0] : undefined;
}

function rawPairs(req: IncomingMessage): string[][] {
  const result: string[][] = [];
  for (let i = 0; i < req.rawHeaders.length; i += 2)
    result.push([req.rawHeaders[i], req.rawHeaders[i + 1]]);
  return result;
}

function json(res: ServerResponse, status: number, value: object) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  res.end(JSON.stringify(value));
}

function refuse(req: IncomingMessage, res: ServerResponse, status = 403) {
  res.setHeader('Connection', 'close');
  req.resume();
  json(res, status, { status: 'unavailable' });
}

const resultCodes = {
  stored: 200, duplicate: 200, stale: 409, conflict: 409,
  expired: 422, deleted: 409, capacity: 503, guarded: 503,
  suppressed: 503, denied: 403, unavailable: 503, invalid: 422,
} as const;

export async function startTelegramHistoryFixture(options: Options) {
  const parsed = parseScope(options.binding.history);
  const route = Object.freeze({ ...options.binding.telegram });
  const chatKind = options.binding.chatKind;
  const secret = options.binding.secret;
  const expiry = options.binding.expiresAtMs;

  if (!parsed || route.workspaceId !== parsed.workspaceId ||
      route.installationId !== parsed.installationId ||
      !['private', 'group', 'supergroup'].includes(chatKind) ||
      typeof secret !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(secret) ||
      !instant(expiry)) throw Error('Invalid synthetic binding');

  const selected = parsed;
  const identity = key(selected);
  const session = randomBytes(32).toString('hex');
  let opened = true, host = '', origin = '', floor = 0;
  let closing: Promise<void> | undefined;

  const authorized = (operation: HistoryOperation): boolean => {
    try {
      const observed = options.now();
      if (!instant(observed)) return false;
      floor = Math.max(floor, observed);
      const current = options.currentGrant();
      if (!current || !opened || !instant(current.expiresAtMs)) return false;
      const scope = parseScope(current.history);
      return !!scope && key(scope) === identity &&
        sameRoute(current.telegram, route) && current.chatKind === chatKind &&
        current.secret === secret && floor < Math.min(expiry, current.expiresAtMs) &&
        (operation === 'ingest' ? current.canIngest === true : current.canRead === true);
    } catch { return false; }
  };

  const cache = openTelegramHistoryCache(options.path, options.mode, {
    now: options.now,
    resolve(scope, operation) {
      return key(scope) === identity && authorized(operation)
        ? { scope: selected, allowed: true, visible: true }
        : undefined;
    },
  });

  async function handle(req: IncomingMessage, res: ServerResponse) {
    if (req.rawHeaders.length > 48) return refuse(req, res, 400);
    const supplied = one(req, sessionHeader);
    if (!supplied || !/^[a-f0-9]{64}$/.test(supplied) ||
        !timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(session, 'hex')) ||
        one(req, 'host') !== host || one(req, 'origin') !== origin)
      return refuse(req, res);

    const ingest = req.method === 'POST' && req.url === '/fixture/ingress';
    const read = req.method === 'GET' && req.url === '/fixture/history';
    if (!ingest && !read) return refuse(req, res, 404);
    const op: HistoryOperation = ingest ? 'ingest' : 'read';
    if (!authorized(op)) return refuse(req, res);

    const length = one(req, 'content-length');
    if (Object.hasOwn(req.headersDistinct, 'content-length') &&
        (length === undefined || !/^(?:0|[1-9][0-9]{0,8})$/.test(length)))
      return refuse(req, res, 400);
    const transfer = one(req, 'transfer-encoding');
    if (Object.hasOwn(req.headersDistinct, 'content-encoding') ||
        Object.hasOwn(req.headersDistinct, 'trailer') ||
        Object.hasOwn(req.headersDistinct, 'transfer-encoding') && (transfer !== 'chunked' || length !== undefined))
      return refuse(req, res, 400);

    if (read) {
      if ((length !== undefined && length !== '0') ||
          Object.hasOwn(req.headersDistinct, 'transfer-encoding') ||
          Object.hasOwn(req.headersDistinct, secretHeader))
        return refuse(req, res, 400);
      if (!authorized('read')) return refuse(req, res);
      const result = cache.search(selected, { query: '', limit: 16 });
      if (!authorized('read')) return refuse(req, res);
      if (result.status !== 'page') return json(res, 503, { status: 'unavailable' });
      return json(res, 200, {
        status: 'page',
        items: result.items.map(({ body, sentAtMs, sourceRevision }) =>
          ({ body, sentAtMs, sourceRevision })),
        truncated: result.nextCursor !== null,
      });
    }

    if (one(req, 'content-type') !== media ||
        one(req, secretHeader) === undefined ||
        (length !== undefined && Number(length) > limit))
      return refuse(req, res, 400);

    options.onCaptured?.();
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const raw of req.iterator({ destroyOnReturn: false })) {
      const chunk = raw as Buffer;
      size += chunk.byteLength;
      if (size > limit) return refuse(req, res, 413);
      chunks.push(chunk);
    }

    if (!req.complete || req.rawTrailers.length !== 0 ||
        (length !== undefined && size !== Number(length)))
      return refuse(req, res, 400);
    if (!authorized('ingest')) return refuse(req, res);

    const observation = normalizeTelegramHistoryIngress(
      route, secret, rawPairs(req), Buffer.concat(chunks, size),
    );
    if (observation.kind !== 'normalized')
      return refuse(req, res, observation.kind === 'denied' ? 403 : 422);

    const event = observation.event;
    if (!sameRoute(event.scope, route) ||
        event.chatKind !== chatKind ||
        event.chatId !== selected.chatId ||
        event.topicId !== selected.topicId ||
        event.senderId !== selected.senderId)
      return refuse(req, res);

    if (Buffer.byteLength(event.text, 'utf8') > 4096 ||
        Buffer.from(event.text, 'utf8').toString('utf8') !== event.text)
      return refuse(req, res, 422);

    if (!authorized('ingest')) return refuse(req, res);
    const result = cache.ingest(selected, {
      kind: 'message',
      capturedScope: selected,
      messageId: event.messageId,
      sentAtMs: event.sentAtMs,
      sourceRevision: 1,
      body: event.text,
    });
    if (!authorized('ingest')) return refuse(req, res);
    return json(res, resultCodes[result.status], { status: result.status });
  }

  const server = createServer({
    headersTimeout: 5000, requestTimeout: 5000,
    keepAliveTimeout: 500, connectionsCheckingInterval: 500,
  }, (req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent && !res.destroyed) refuse(req, res, 400);
    });
  });
  server.maxHeadersCount = 0;
  server.setTimeout(5000, socket => socket.destroy());

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject); resolve();
      });
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Fixture unavailable');
    host = '127.0.0.1:' + address.port;
    origin = 'http://' + host;
  } catch (error) {
    opened = false;
    server.close();
    cache.close();
    throw error;
  }

  return {
    url: origin, session,
    close() {
      opened = false;
      return closing ??= new Promise<void>((resolve, reject) => {
        server.close(error => {
          try { cache.close(); }
          catch (failure) { reject(failure); return; }
          if (error) reject(error); else resolve();
        });
        server.closeAllConnections();
      });
    },
  };
}
