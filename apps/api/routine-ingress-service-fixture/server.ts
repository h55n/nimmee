import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createRoutineIngress } from '../../local/routines-ingress/ingress.ts';

const bodyLimit = 4_096;
const sessionHeader = 'x-nimmee-fixture-session';
const timestampHeader = 'x-nimmee-event-timestamp';
const revisionHeader = 'x-nimmee-secret-revision';
const tagHeader = 'x-nimmee-event-tag';
const commonHeaders = new Set(['host', 'origin', sessionHeader, 'connection', 'accept', 'accept-language',
  'accept-encoding', 'user-agent', 'sec-fetch-mode', 'content-length']);
const writeHeaders = new Set([...commonHeaders, 'content-type', 'transfer-encoding', timestampHeader, revisionHeader, tagHeader]);
const maxClock = 253402300799999;
const token = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}(?![\s\S])/;
const instant = (value: number) => Number.isSafeInteger(value) && value >= 0 && value <= maxClock;

export interface Scope {
  readonly workspaceId: string;
  readonly routeId: string;
  readonly generation: string;
}
export interface Grant extends Scope {
  readonly expiresAtMs: number;
  readonly canAdmit: boolean;
  readonly canRead: boolean;
}
export interface FixtureOptions {
  readonly path: string;
  readonly scope: Scope;
  readonly enrolled: Readonly<Pick<Scope, 'workspaceId' | 'routeId'>>;
  readonly currentGrant: () => Grant | undefined;
  readonly now: () => number;
  readonly resolveKey: (keyRef: string, secretRevision: number) => Uint8Array | undefined;
}

function json(response: ServerResponse, code: number, body: object) {
  response.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin' });
  response.end(JSON.stringify(body));
}
function refuse(request: IncomingMessage, response: ServerResponse, status: number, code: string) {
  response.setHeader('Connection', 'close');
  request.resume();
  json(response, status, { status: code });
}
function single(request: IncomingMessage, name: string): string | undefined {
  const values = request.headersDistinct[name];
  return values?.length === 1 ? values[0] : undefined;
}
function unsigned(value: string | undefined): number | undefined {
  if (value === undefined || !/^(?:0|[1-9][0-9]{0,15})(?![\s\S])/.test(value)) return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : undefined;
}
function proof(request: IncomingMessage) {
  const sentAtMs = unsigned(single(request, timestampHeader));
  const secretRevision = unsigned(single(request, revisionHeader));
  const tag = single(request, tagHeader);
  if (sentAtMs === undefined || !instant(sentAtMs) || secretRevision === undefined || !secretRevision ||
      tag === undefined || !/^[a-f0-9]{64}(?![\s\S])/.test(tag)) return undefined;
  return { sentAtMs, secretRevision, tag };
}
const admissionCodes = {
  accepted: 202, duplicate: 200, rejected: 403, conflict: 409,
  'rate-limited': 429, 'at-capacity': 503, unavailable: 503,
} as const;

export async function startRoutineIngressFixture(options: FixtureOptions) {
  const scope = Object.freeze({ ...options.scope });
  if (!token.test(scope.routeId) || !token.test(scope.workspaceId) || !token.test(scope.generation) ||
      options.enrolled?.routeId !== scope.routeId || options.enrolled.workspaceId !== scope.workspaceId) throw Error('Invalid fixture scope');
  const { currentGrant, now, resolveKey } = options;
  const session = randomBytes(32).toString('hex');
  let closing: Promise<void> | undefined;
  let opened = true;
  let lose = false;
  let host = '';
  let origin = '';
  const authorized = (operation: 'admit' | 'read') => {
    try {
      const grant = currentGrant(), clock = now();
      return opened && grant?.workspaceId === scope.workspaceId && grant.routeId === scope.routeId &&
        grant.generation === scope.generation && instant(clock) && instant(grant.expiresAtMs) &&
        clock < grant.expiresAtMs && (operation === 'admit' ? grant.canAdmit === true : grant.canRead === true);
    } catch { return false; }
  };
  const db = new DatabaseSync(options.path);
  let ingress: ReturnType<typeof createRoutineIngress>;
  try {
    ingress = createRoutineIngress(db, { now, resolveKey: (keyRef, revision) => {
      if (!authorized('admit')) return undefined;
      const key = resolveKey(keyRef, revision);
      return authorized('admit') ? key : undefined;
    } });
  } catch (error) { db.close(); throw error; }
  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const requestedSession = single(request, sessionHeader);
    const correctSession = requestedSession !== undefined && /^[a-f0-9]{64}(?![\s\S])/.test(requestedSession) &&
      timingSafeEqual(Buffer.from(session, 'hex'), Buffer.from(requestedSession, 'hex'));
    if (!correctSession || single(request, 'host') !== host || single(request, 'origin') !== origin) {
      return refuse(request, response, 403, 'unavailable');
    }
    const write = request.method === 'POST' && request.url === '/fixture/ingress';
    const read = request.method === 'GET' && request.url === '/fixture/pending';
    if (!write && !read) return refuse(request, response, 404, 'unavailable');
    const operation = write ? 'admit' : 'read';
    if (!authorized(operation)) return refuse(request, response, 403, 'unavailable');
    if (request.rawHeaders.length > 48 || Object.keys(request.headersDistinct).some(name => !(write ? writeHeaders : commonHeaders).has(name))) {
      return refuse(request, response, 400, 'invalid');
    }
    const length = single(request, 'content-length');
    if (request.headersDistinct['content-length'] && (unsigned(length) === undefined)) return refuse(request, response, 400, 'invalid');
    if (read) {
      if (length !== undefined && length !== '0') return refuse(request, response, 400, 'invalid');
      for await (const _part of request.iterator({ destroyOnReturn: false })) return refuse(request, response, 400, 'invalid');
      if (!request.complete) return refuse(request, response, 400, 'invalid');
      if (!authorized('read')) return refuse(request, response, 403, 'unavailable');
      const events = ingress.listPending(scope.workspaceId).filter(event => event.workspaceId === scope.workspaceId && event.routeId === scope.routeId);
      if (!authorized('read')) return refuse(request, response, 403, 'unavailable');
      return json(response, 200, { events, boundedSample: true });
    }
    if (request.headersDistinct['transfer-encoding'] && (length !== undefined || single(request, 'transfer-encoding') !== 'chunked')) {
      return refuse(request, response, 400, 'invalid');
    }
    if (length !== undefined && Number(length) > bodyLimit) return refuse(request, response, 413, 'input-limit');
    if (single(request, 'content-type') !== 'application/json; charset=utf-8') return refuse(request, response, 400, 'invalid');
    const signed = proof(request);
    if (!signed) return refuse(request, response, 400, 'invalid');
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const part of request.iterator({ destroyOnReturn: false })) {
      const chunk = part as Buffer;
      bytes += chunk.length;
      if (bytes > bodyLimit) return refuse(request, response, 413, 'input-limit');
      chunks.push(chunk);
    }
    if (!request.complete || !bytes) return refuse(request, response, 400, 'invalid');
    if (!authorized('admit')) return refuse(request, response, 403, 'unavailable');
    const result = ingress.admit({ routeId: scope.routeId, ...signed, body: Buffer.concat(chunks, bytes) });
    if (result.status === 'accepted' && lose) { lose = false; response.destroy(); return; }
    return json(response, admissionCodes[result.status], result);
  };
  const server = createServer({ requestTimeout: 5_000, headersTimeout: 5_000, keepAliveTimeout: 500,
    connectionsCheckingInterval: 500, maxHeaderSize: 8_192 }, (request, response) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent && !response.destroyed) json(response, 503, { status: 'unavailable' });
    });
  });
  server.setTimeout(5_000, socket => socket.destroy());
  server.maxHeadersCount = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
    });
  } catch (error) { db.close(); throw error; }
  const address = server.address();
  if (!address || typeof address === 'string') { server.close(); db.close(); throw Error('Fixture unavailable'); }
  host = `127.0.0.1:${address.port}`;
  origin = `http://${host}`;
  return { url: origin, session,
    loseNextAcceptedResponse() { lose = true; },
    close() {
      opened = false;
      return closing ??= new Promise<void>((resolve, reject) => {
        server.close(error => {
          try { db.close(); }
          catch (closeError) { reject(closeError); return; }
          error ? reject(error) : resolve();
        });
        server.closeAllConnections();
      });
    },
  };
}
