import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RETENTION_MS } from '../../local/telegram-history/index.ts';
import { test } from 'node:test';
import { startTelegramHistoryFixture, type Grant } from './server.ts';

const now = 1_700_001_000_000;
const initial: Grant = {
  telegram: {
    workspaceId: 'synthetic-workspace', installationId: 'synthetic-installation',
    routeId: 'synthetic-route', revision: 'route-r1',
  },
  history: {
    workspaceId: 'synthetic-workspace', hostId: 'synthetic-host',
    memberId: 'synthetic-member', installationId: 'synthetic-installation',
    chatId: '-123', topicId: '3', senderId: '42',
    chatGeneration: 1, bindingGeneration: 1, visibilityRevision: 1,
  },
  chatKind: 'supergroup',
  secret: 'synthetic_fixture_secret',
  expiresAtMs: now + RETENTION_MS * 2,
  canIngest: true, canRead: true,
};

type Host = Awaited<ReturnType<typeof startTelegramHistoryFixture>>;

function update(messageId = 9, date = 1_700_000_000, text = 'synthetic text', overrides = {}) {
  return {
    update_id: messageId + 100,
    message: {
      message_id: messageId, date,
      chat: { id: -123, type: 'supergroup', title: 'Synthetic', is_forum: true },
      from: { id: 42, is_bot: false, first_name: 'Synthetic' },
      message_thread_id: 3, is_topic_message: true, text,
      ...overrides,
    },
  };
}

function headers(host: Host) {
  return { Origin: host.url, 'x-nimmee-fixture-session': host.session };
}

async function ingest(host: Host, value: unknown, secret = initial.secret) {
  return fetch(host.url + '/fixture/ingress', {
    method: 'POST',
    headers: {
      ...headers(host),
      'Content-Type': 'application/json',
      'x-telegram-bot-api-secret-token': secret,
    },
    body: JSON.stringify(value),
    signal: AbortSignal.timeout(5000),
  });
}

const history = (host: Host) => fetch(host.url + '/fixture/history', {
  headers: headers(host), signal: AbortSignal.timeout(5000),
});

async function expectStatus(response: Response, code: number, status: string) {
  assert.equal(response.status, code);
  assert.deepEqual(await response.json(), { status });
}

const linux = { skip: process.platform !== 'linux', timeout: 20_000 };

test('authenticated original text and date survive SQLite reopen; immutable replay and exact routing', linux, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nimmee-telegram-fixture-'));
  const path = join(dir, 'history.sqlite');
  let clock = now, current: Grant | undefined = initial;
  const options = {
    path, binding: initial, currentGrant: () => current, now: () => clock,
  };
  let host = await startTelegramHistoryFixture({ ...options, mode: 'create-new' });
  try {
    await expectStatus(await ingest(host, update()), 200, 'stored');
    await expectStatus(await ingest(host, update()), 200, 'duplicate');
    await expectStatus(await ingest(host, update(9, 1_700_000_000, 'changed')), 409, 'conflict');
    await expectStatus(await ingest(host, update(9, 1_700_000_001)), 409, 'conflict');

    await expectStatus(await ingest(host, update(10, 1_699_999_999, 'older arrival')), 200, 'stored');

    for (const value of [
      update(11, 1_700_000_000, 'wrong chat', {
        chat: { id: -124, type: 'supergroup', is_forum: true },
      }),
      update(11, 1_700_000_000, 'wrong topic', { message_thread_id: 4 }),
      update(11, 1_700_000_000, 'wrong sender', {
        from: { id: 43, is_bot: false, first_name: 'Synthetic' },
      }),
    ]) await expectStatus(await ingest(host, value), 403, 'unavailable');

    await expectStatus(await ingest(host, update(11), 'wrong'), 403, 'unavailable');
    await expectStatus(await ingest(host, update(11, 1_700_000_000, '🙂'.repeat(1025))), 422, 'unavailable');
    await expectStatus(await ingest(host, update(11, (now - RETENTION_MS) / 1000)), 422, 'expired');
    await expectStatus(await ingest(host, update(11, now / 1000 + 1)), 422, 'invalid');

    const expected = {
      status: 'page',
      items: [
        { body: 'synthetic text', sentAtMs: 1_700_000_000_000, sourceRevision: 1 },
        { body: 'older arrival', sentAtMs: 1_699_999_999_000, sourceRevision: 1 },
      ],
      truncated: false,
    };
    assert.deepEqual(await (await history(host)).json(), expected);

    current = { ...initial, canRead: false };
    await expectStatus(await history(host), 403, 'unavailable');
    for (const changed of [
      { ...initial, history: { ...initial.history, hostId: 'foreign' } },
      { ...initial, history: { ...initial.history, memberId: 'foreign' } },
      { ...initial, history: { ...initial.history, visibilityRevision: 2 } },
      { ...initial, history: { ...initial.history, chatGeneration: 2 } },
      { ...initial, telegram: { ...initial.telegram, installationId: 'foreign' } },
      { ...initial, telegram: { ...initial.telegram, routeId: 'foreign' } },
      { ...initial, telegram: { ...initial.telegram, revision: 'foreign' } },
      { ...initial, chatKind: 'group' as const },
    ]) {
      current = changed;
      await expectStatus(await history(host), 403, 'unavailable');
      await expectStatus(await ingest(host, update(12)), 403, 'unavailable');
    }
    current = initial;
    await host.close();
    host = await startTelegramHistoryFixture({ ...options, mode: 'open-existing' });
    assert.deepEqual(await (await history(host)).json(), expected);
    await expectStatus(await ingest(host, update()), 200, 'duplicate');

    clock = 1_700_000_000_000 + RETENTION_MS;
    assert.deepEqual(await (await history(host)).json(), {
      status: 'page', items: [], truncated: false,
    });
    clock = now;
    assert.deepEqual(await (await history(host)).json(), {
      status: 'page', items: [], truncated: false,
    });
    await expectStatus(await ingest(host, update()), 422, 'expired');
  } finally {
    await host.close(); rmSync(dir, { recursive: true, force: true });
  }
});

test('revocation or changed parent binding during raw HTTP body never recaptures the event', linux, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nimmee-telegram-fixture-'));
  let current: Grant | undefined = initial;
  let signalCaptured: () => void = () => {};
  const entered = new Promise<void>(resolve => { signalCaptured = resolve; });
  const host = await startTelegramHistoryFixture({
    path: join(dir, 'history.sqlite'), mode: 'create-new',
    binding: initial, now: () => now, currentGrant: () => current,
    onCaptured: () => signalCaptured(),
  });
  let req: ReturnType<typeof request> | undefined;
  try {
    const body = Buffer.from(JSON.stringify(update()));
    const reply = new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      req = request(host.url + '/fixture/ingress', {
        method: 'POST',
        headers: {
          ...headers(host), 'Content-Type': 'application/json',
          'Content-Length': String(body.length),
          'x-telegram-bot-api-secret-token': initial.secret,
        },
      }, res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body: text }));
        res.on('error', reject);
      });
      req.on('error', reject);
      req.setTimeout(5000, () => req?.destroy(Error('Fixture deadline')));
      req.write(body.subarray(0, 10));
    });
    void reply.catch(()=>{});
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        entered,
        new Promise<never>((_, reject) => { timer = setTimeout(()=>reject(Error('Fixture capture deadline')), 4000); }),
      ]);
    } finally { if(timer)clearTimeout(timer); }
    current = {
      ...initial,
      history: { ...initial.history, bindingGeneration: 2 },
      telegram: { ...initial.telegram, revision: 'route-r2' },
      secret: 'synthetic_rotated_secret',
    };
    req!.end(body.subarray(10));
    const result = await reply;
    assert.equal(result.status, 403);
    assert.deepEqual(JSON.parse(result.body), { status: 'unavailable' });
    await expectStatus(await history(host), 403, 'unavailable');

    current = initial;
    assert.deepEqual(await (await history(host)).json(), {
      status: 'page', items: [], truncated: false,
    });
    current = undefined;
    await expectStatus(await ingest(host, update()), 403, 'unavailable');
  } finally {
    req?.destroy();
    await host.close(); rmSync(dir, { recursive: true, force: true });
  }
});

test('strict transport framing prevents compressed transfer and trailing secret ambiguity before native write', linux, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nimmee-telegram-fixture-'));
  const host = await startTelegramHistoryFixture({
    path: join(dir, 'history.sqlite'), mode: 'create-new',
    binding: initial, now: () => now, currentGrant: () => initial,
  });
  async function raw(extra: Record<string, string>, trailer?: Record<string, string>) {
    const body = Buffer.from(JSON.stringify(update()));
    return new Promise<number|undefined>((resolve, reject) => {
      const req = request(host.url + '/fixture/ingress', {
        method: 'POST',
        headers: { ...headers(host), 'Content-Type': 'application/json',
          'x-telegram-bot-api-secret-token': initial.secret, ...extra },
      }, res => {
        res.resume(); res.on('end', () => resolve(res.statusCode)); res.on('error', reject);
      });
      req.on('error', reject);
      req.setTimeout(5000, () => req.destroy(Error('Fixture deadline')));
      req.write(body);
      if (trailer) req.addTrailers(trailer);
      req.end();
    });
  }
  try {
    assert.equal(await raw({'Transfer-Encoding': 'gzip, chunked'}), 400);
    assert.equal(await raw({'Transfer-Encoding': 'chunked', Trailer: 'x-telegram-bot-api-secret-token'}, {'x-telegram-bot-api-secret-token': 'wrong'}), 400);
    assert.equal(await raw({'Transfer-Encoding': 'chunked'}, {'x-telegram-bot-api-secret-token': 'wrong'}), 400);
    assert.deepEqual(await (await history(host)).json(), {status: 'page', items: [], truncated: false});
    assert.equal(await raw({'Transfer-Encoding': 'chunked'}), 200);
    assert.deepEqual(await (await history(host)).json(), {status: 'page', items: [{body:'synthetic text', sentAtMs:1700000000000, sourceRevision:1}], truncated:false});
  } finally {
    await host.close(); rmSync(dir, { recursive:true, force:true });
  }
});
