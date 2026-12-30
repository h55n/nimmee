import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { TextDecoder } from 'node:util';
import { parseMcpInstallPreview, type DiagnosticCode } from '../../../packages/connectors/src/mcp-install.ts';

const limit = 65_536;
const route = '/fixture/review';
const sessionHeader = 'x-nimmee-fixture-session';
const decoder = new TextDecoder('utf-8', { fatal: true });
const codes = new Set<DiagnosticCode>([
  'invalid-input', 'input-limit', 'invalid-json', 'duplicate-key', 'unknown-field',
  'ambiguous-transport', 'invalid-field', 'unsupported-form', 'unsafe-shell',
  'unsafe-url', 'literal-secret', 'unresolved-variable', 'package-unpinned',
  'executable-review', 'package-review', 'destination-review', 'loopback-review',
]);
const assets = [
  ['/', 'preview.html', 'text/html; charset=utf-8'],
  ['/preview.css', 'preview.css', 'text/css; charset=utf-8'],
  ['/panel.mjs', 'panel.mjs', 'text/javascript; charset=utf-8'],
] as const;

function respond(response: ServerResponse, status: number, type: string, body: string) {
  response.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  response.end(body);
}
function json(response: ServerResponse, status: number, body: object) {
  respond(response, status, 'application/json; charset=utf-8', JSON.stringify(body));
}
function discard(request: IncomingMessage, response: ServerResponse) {
  response.setHeader('Connection', 'close');
  request.resume();
}
function projection(input: string) {
  const result = parseMcpInstallPreview(input);
  const diagnostics = [...new Set(result.diagnostics.map(({ code }) => code).filter(code => codes.has(code)))];
  const counts = { stdio: 0, 'streamable-http': 0, sse: 0 };
  if (result.status !== 'rejected') {
    for (const { transport } of result.candidates) {
      if (transport === 'stdio' || transport === 'streamable-http' || transport === 'sse') counts[transport]++;
    }
  }
  return { status: result.status, diagnostics, counts };
}

export async function startMcpReviewFixture() {
  const files = new Map(await Promise.all(assets.map(async ([path, file, type]) =>
    [path, { type, text: await readFile(new URL(file, import.meta.url), 'utf8') }] as const)));
  const session = randomUUID();
  let admitted = true;
  let origin = '';
  let host = '';
  let closing: Promise<void> | undefined;
  const review = async (request: IncomingMessage, response: ServerResponse) => {
    const validSession = () => admitted && request.rawHeaders.length <= 48 && request.headersDistinct.host?.length === 1 && request.headers.host === host &&
      request.headersDistinct[sessionHeader]?.length === 1 && request.headers[sessionHeader] === session;
    if (!validSession()) {
      discard(request, response);
      return json(response, 403, { code: 'unavailable' });
    }
    const asset = files.get(request.url as '/' | '/preview.css' | '/panel.mjs');
    if (request.method === 'GET' && asset) return respond(response, 200, asset.type, asset.text);
    if (request.method !== 'POST' || request.url !== route) {
      discard(request, response);
      return json(response, 404, { code: 'unavailable' });
    }
    if (request.headersDistinct.origin?.length !== 1 || request.headers.origin !== origin) {
      discard(request, response);
      return json(response, 403, { code: 'unavailable' });
    }
    const length = request.headers['content-length'];
    if (typeof length === 'string' && Number(length) > limit) {
      discard(request, response);
      return json(response, 413, { code: 'input-limit' });
    }
    if (request.headersDistinct['content-type']?.length !== 1 ||
        request.headers['content-type'] !== 'text/plain; charset=utf-8' ||
        Object.hasOwn(request.headersDistinct, 'content-encoding')) {
      discard(request, response);
      return json(response, 400, { code: 'invalid-input' });
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      const data = chunk as Buffer;
      bytes += data.length;
      if (bytes > limit) {
        discard(request, response);
        return json(response, 413, { code: 'input-limit' });
      }
      chunks.push(data);
    }
    if (!validSession()) return json(response, 403, { code: 'unavailable' });
    if (!request.complete) return json(response, 400, { code: 'invalid-input' });
    let input: string;
    try {
      input = decoder.decode(Buffer.concat(chunks, bytes));
    } catch {
      return json(response, 400, { code: 'invalid-input' });
    }
    return json(response, 200, projection(input));
  };
  const server = createServer({ headersTimeout: 5_000, requestTimeout: 5_000, keepAliveTimeout: 500, connectionsCheckingInterval: 500 }, (request, response) => {
    void review(request, response).catch(() => {
      if (!response.headersSent && !response.destroyed) json(response, 400, { code: 'invalid-input' });
    });
  });
  server.maxHeadersCount = 0;
  server.setTimeout(5_000, socket => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Fixture unavailable');
  }
  host = `127.0.0.1:${address.port}`;
  origin = `http://${host}`;
  return {
    url: origin,
    session,
    revoke() { admitted = false; },
    close() {
      admitted = false;
      return closing ??= new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    },
  };
}
