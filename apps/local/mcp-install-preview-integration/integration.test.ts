import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startMcpReviewFixture } from './server.ts';

const media = 'text/plain; charset=utf-8';
const blank = { stdio: 0, 'streamable-http': 0, sse: 0 };
const projection = (status: string, diagnostics: string[], counts = blank) => ({ status, diagnostics, counts });
function raw(url: string, headers: Record<string, string> | string[], chunks: Buffer[] = []) {
  return new Promise<{ status: number | undefined; text: string }>((resolve, reject) => {
    const req = request(`${url}/fixture/review`, { method: 'POST', headers }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (data: string) => { text += data; });
      res.on('end', () => resolve({ status: res.statusCode, text }));
      res.on('error', reject);
    });
    req.on('error', reject);
    for (const chunk of chunks) req.write(chunk);
    req.end();
  });
}

test('actual HTTP review projects native results without any candidate details or effects', async () => {
  const fixture = await startMcpReviewFixture();
  const headers = { 'x-nimmee-fixture-session': fixture.session, 'Content-Type': media, Origin: fixture.url };
  const send = (body: string) => fetch(`${fixture.url}/fixture/review`, { method: 'POST', body, headers });
  let destinationHits = 0;
  const destination = createServer((_request, response) => { destinationHits++; response.end(); });
  const dir = await mkdtemp(join(tmpdir(), 'nimmee-mcp-review-'));
  try {
    await new Promise<void>((resolve, reject) => {
      destination.once('error', reject);
      destination.listen(0, '127.0.0.1', resolve);
    });
    const address = destination.address();
    assert.ok(address && typeof address !== 'string');
    const marker = join(dir, 'effect.txt');
    const executable = join(dir, 'synthetic-marker.mjs');
    await writeFile(executable, `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'unexpected');\n`);
    const endpoint = `http://127.0.0.1:${address.port}/synthetic-canary`;
    const cases: [string, object][] = [
      ['https://example.invalid/synthetic-canonical', projection('review-required', ['destination-review'], { ...blank, 'streamable-http': 1 })],
      ['npx synthetic-package@1.2.3 synthetic-arg', projection('review-required', ['executable-review', 'package-review'], { ...blank, stdio: 1 })],
      [JSON.stringify({ mcpServers: { sample_a: { command: process.execPath, args: [executable] }, sample_b: { type: 'sse', url: endpoint } } }), projection('review-required', ['executable-review', 'loopback-review'], { ...blank, stdio: 1, sse: 1 })],
      ['node -e "synthetic()"', projection('rejected', ['unsafe-shell'])],
      ['{"url":"https://example.invalid/synthetic","headers":{"Authorization":"synthetic-literal-value"}}', projection('rejected', ['literal-secret'])],
      ['{"url":"https://example.invalid/one","url":"https://example.invalid/two"}', projection('rejected', ['duplicate-key'])],
      [JSON.stringify({ command: 'node', args: ['q'.repeat(4_097)] }), projection('rejected', ['input-limit'])],
      ['{"command":"node","args":["demo.mjs"],"env":{"DEMO_KEY":"${env:SYNTHETIC_REF}"}}', projection('blocked', ['executable-review', 'unresolved-variable'], { ...blank, stdio: 1 })],
      ['npx synthetic-package@latest', projection('blocked', ['executable-review', 'package-unpinned', 'package-review'], { ...blank, stdio: 1 })],
      ['{"<synthetic-bad-field>":"<synthetic-bad-value>"}', projection('rejected', ['unknown-field'])],
      ['{"url":', projection('rejected', ['invalid-json'])],
    ];
    for (const [input, expected] of cases) {
      const response = await send(input);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await response.json(), expected);
    }
    assert.equal(destinationHits, 0);
    assert.equal(existsSync(marker), false);
  } finally {
    await fixture.close();
    await new Promise<void>(resolve => destination.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});

test('session, host, origin, content framing and byte limits fail closed on the wire', async () => {
  const fixture = await startMcpReviewFixture();
  const headers = { 'x-nimmee-fixture-session': fixture.session, 'Content-Type': media, Origin: fixture.url };
  const body = 'https://example.invalid/preview';
  const rejectedHeaders: Record<string, string>[] = [{ Origin: 'http://example.invalid' }, { 'x-nimmee-fixture-session': 'unadmitted' }];
  const post = (override: Record<string, string> = {}) => fetch(`${fixture.url}/fixture/review`, { method: 'POST', body, headers: { ...headers, ...override } });
  try {
    const html = await fetch(fixture.url);
    assert.equal(html.status, 403);
    for (const headers of rejectedHeaders) {
      const denied = await post(headers);
      assert.equal(denied.status, 403);
      assert.deepEqual(await denied.json(), { code: 'unavailable' });
    }
    assert.equal((await raw(fixture.url, { ...headers, Host: 'localhost' }, [Buffer.from(body)])).status, 403);
    assert.equal((await post({ 'Content-Type': 'application/json' })).status, 400);
    assert.equal((await post({ 'Content-Encoding': 'gzip' })).status, 400);
    const invalid = await raw(fixture.url, headers, [Buffer.from([0xc3, 0x28])]);
    assert.equal(invalid.status, 400);
    assert.deepEqual(JSON.parse(invalid.text), { code: 'invalid-input' });
    const once = Buffer.from('é'.repeat(32_768));
    const oversized = await raw(fixture.url, headers, [once, Buffer.from('k')]);
    assert.equal(oversized.status, 413);
    assert.deepEqual(JSON.parse(oversized.text), { code: 'input-limit' });
    const declared = await fetch(`${fixture.url}/fixture/review`, { method: 'POST', headers, body: 'x'.repeat(65_537) });
    assert.equal(declared.status, 413);
    assert.deepEqual(await declared.json(), { code: 'input-limit' });
    fixture.revoke();
    assert.equal((await post()).status, 403);
    assert.equal((await fetch(fixture.url, { headers })).status, 403);
  } finally {
    await fixture.close();
  }
  await assert.rejects(fetch(fixture.url));
});


test('raw singleton header duplicates and even empty encoding headers are refused', async () => {
  const fixture = await startMcpReviewFixture();
  const body = Buffer.from('https://example.invalid/preview');
  const base = ['Host', new URL(fixture.url).host, 'x-nimmee-fixture-session', fixture.session,
    'Content-Length', String(body.length), 'Connection', 'close'];
  try {
    const atLimit = [...base, 'Origin', fixture.url, 'Content-Type', media,
      ...Array.from({length: 18}, (_, i) => ['x-test-' + i, '1']).flat()];
    assert.equal((await raw(fixture.url, atLimit, [body])).status, 200);
    for (const name of ['Origin', 'x-extra']) {
      const overflow = await raw(fixture.url, [...atLimit, name, fixture.url], [body]);
      assert.equal(overflow.status, 403);
      assert.deepEqual(JSON.parse(overflow.text), { code: 'unavailable' });
    }
    for (const [expected, additions] of [
      [400, ['Origin', fixture.url, 'Content-Type', media, 'Content-Type', 'application/json']],
      [400, ['Origin', fixture.url, 'Content-Type', media, 'Content-Type', media]],
      [403, ['Origin', fixture.url, 'Origin', fixture.url, 'Content-Type', media]],
      [403, ['Origin', fixture.url, 'Origin', 'http://example.invalid', 'Content-Type', media]],
      [400, ['Origin', fixture.url, 'Content-Type', media, 'Content-Encoding', '']],
      [400, ['Origin', fixture.url, 'Content-Type', media, 'Content-Encoding', '', 'Content-Encoding', '']],
    ] as const) {
      const result = await raw(fixture.url, [...base, ...additions], [body]);
      assert.equal(result.status, expected);
      assert.deepEqual(JSON.parse(result.text), { code: expected === 403 ? 'unavailable' : 'invalid-input' });
    }
  } finally {
    await fixture.close();
  }
});
