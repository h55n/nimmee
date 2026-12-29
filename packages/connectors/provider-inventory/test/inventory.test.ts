import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';

const linux = { skip: process.platform !== 'linux' };
const cli = fileURLToPath(new URL('../cli.ts', import.meta.url));
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'nimmee-provider-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const a = join(dir, 'a'), b = join(dir, 'b');
  mkdirSync(a); mkdirSync(b);
  return { dir, a, b };
}
function binary(path: string, content = '#!/bin/sh\nexit 0\n') {
  writeFileSync(path, content, { mode: 0o700 });
  chmodSync(path, 0o700);
}
const consent = (roots: string[]) => ({ host: 'test-host', consent: true, roots });
const request = (...providers: string[]) => ({ providers });

test('every supported name, ordered roots, missing/non-executable distinction, no readiness', linux, async t => {
  const { a, b } = fixture(t);
  const { inspectProviders } = await import('../index.ts');
  const names = ['codex', 'claude', 'gemini', 'opencode', 'ollama'];
  for (const name of names) binary(join(b, name));
  writeFileSync(join(a, 'codex'), 'not executable');
  const result = inspectProviders(consent([a, b]), request(...names));
  assert.equal(result.kind, 'inventory');
  if (result.kind !== 'inventory') return assert.fail();
  assert.equal(result.host, 'test-host');
  assert.equal(result.version, 'unverified');
  assert.equal(result.connection, 'untested');
  assert.deepEqual(result.providers.map(p => p.provider), names);
  for (const p of result.providers) {
    assert.deepEqual(p.attempts.map(x => [x.root, x.state]), [[0, p.provider === 'codex' ? 'not-executable' : 'missing'], [1, 'candidate']]);
    assert.equal(p.state, 'candidate-found');
  }
  assert.ok(!JSON.stringify(result).includes(a));
  assert.ok(!JSON.stringify(result).includes(b));
});

test('custom path only searches its explicit root; never silently falls back', linux, async t => {
  const { a, b } = fixture(t);
  const { inspectProviders } = await import('../index.ts');
  binary(join(a, 'codex'));
  binary(join(b, 'custom wrapper'));
  const result = inspectProviders(consent([a, b]), { providers: ['codex'], custom: { codex: join(b, 'custom wrapper') } });
  assert.equal(result.kind, 'inventory');
  if (result.kind !== 'inventory') return assert.fail();
  assert.deepEqual(result.providers[0], { provider: 'codex', state: 'candidate-found', attempts: [{root: 1, source: 'custom', state: 'candidate'}] });
  const missing = inspectProviders(consent([a, b]), { providers: ['codex'], custom: { codex: join(b, 'absent') } });
  assert.equal(missing.kind, 'inventory');
  if (missing.kind !== 'inventory') return assert.fail();
  assert.deepEqual(missing.providers[0], { provider: 'codex', state: 'no-candidate', attempts: [{root: 1, source: 'custom', state: 'missing'}] });
});

test('consent and bounded paths: deny unapproved, traversal, relative, oversized and unknown values', linux, async t => {
  const { dir, a, b } = fixture(t);
  const { inspectProviders } = await import('../index.ts');
  assert.deepEqual(inspectProviders({host: 'test-host', consent: false, roots: [a]}, request('codex')), {kind: 'denied'});
  const falseRoots = [[], ['/'], ['relative'], [a, a], [a + '/../b'], [a + '/'], [a + '//x'], [a + '/x'.repeat(17)], [a + '/' + 'x'.repeat(256)], Array.from({length: 9}, (_, i) => join(dir, 'root'+i))];
  for (const roots of falseRoots) assert.deepEqual(inspectProviders(consent(roots), request('codex')), {kind: 'invalid-request'});
  for (const custom of [join(b, 'outside'), a + '/x/../codex', join(a, 'sub', 'file'), 'relative', a, join(a, 'file\nname')]) {
    assert.deepEqual(inspectProviders(consent([a]), {providers:['codex'], custom:{codex:custom}}), {kind:'invalid-request'});
  }
  for (const bad of [request(), request('codex','codex'), request('unknown'), {providers:['codex'], custom:{ollama:join(a,'x')}}, {providers:['codex'], args:['--version']}, {providers:['codex'], custom:{codex:123}}]) {
    assert.deepEqual(inspectProviders(consent([a]), bad), {kind:'invalid-request'});
  }
});

test('real symlinks, directories, unavailable roots and no implicit root enumeration', linux, async t => {
  const { dir, a, b } = fixture(t);
  const { inspectProviders } = await import('../index.ts');
  binary(join(b,'codex'));
  symlinkSync(join(b,'codex'), join(a,'codex'));
  symlinkSync('gemini', join(a,'gemini'));
  mkdirSync(join(a,'claude'));
  const link = join(dir,'link'); symlinkSync(b,link);
  mkdirSync(join(b,'sub')); binary(join(b,'sub','codex'));
  const result = inspectProviders(consent([a, link, join(dir,'absent'), join(link,'sub')]), request('codex','claude','gemini','opencode'));
  assert.equal(result.kind, 'inventory');
  if (result.kind !== 'inventory') return assert.fail();
  for (const p of result.providers) {
    assert.equal(p.state, 'indeterminate');
    assert.deepEqual(p.attempts.map(x => x.state), [p.provider === 'opencode' ? 'missing' : 'unsafe-file', 'root-unavailable', 'root-unavailable', 'root-unavailable']);
  }
  assert.ok(!JSON.stringify(result).includes(b));
});

test('open descriptor confines metadata after replacing the directory and closes on repeated calls', linux, async t => {
  const { dir, a, b } = fixture(t);
  const { openApprovedRoot } = await import('../directory.ts');
  const { inspectProviders } = await import('../index.ts');
  binary(join(a,'codex')); binary(join(b,'claude'));
  const root = openApprovedRoot(a);
  assert.ok(root);
  renameSync(a, join(dir,'old-a'));
  symlinkSync(b,a);
  try {
    assert.equal(root.inspect('codex'), 'candidate');
    assert.equal(root.inspect('claude'), 'missing');
    assert.equal(root.inspect('../b/claude'), 'unsafe-file');
  } finally { root.close(); }
  assert.equal(root.inspect('codex'), 'inaccessible');
  for (let i=0;i<200;i++) {
    const result = inspectProviders(consent([b]), request('claude'));
    assert.equal(result.kind,'inventory');
  }
  const { readdirSync } = await import('node:fs');
  const before = readdirSync('/proc/self/fd').length;
  for (let i=0;i<200;i++) inspectProviders(consent([b]), request('claude'));
  assert.equal(readdirSync('/proc/self/fd').length, before);
});

test('actual CLI returns safe JSON; executable sentinel is never run; no PATH fallback', linux, async t => {
  const { dir, a, b } = fixture(t);
  const marker = join(dir,'ran');
  binary(join(a,'codex'), '#!/bin/sh\ntouch "' + marker + '"\n');
  binary(join(b,'gemini'));
  const run = (...args: string[]) => spawnSync(process.execPath,[cli,...args],{encoding:'utf8',env:{...process.env,PATH:b}});
  const ok = run('--consent','--host','test-host','--root',a,'--provider','codex','--provider','gemini');
  assert.equal(ok.status,0);
  assert.equal(ok.stderr,'');
  const output = JSON.parse(ok.stdout);
  assert.equal(output.kind,'inventory');
  assert.equal(output.providers[0].state,'candidate-found');
  assert.equal(output.providers[1].state,'no-candidate');
  assert.equal(existsSync(marker),false);
  const denied = run('--host','test-host','--root',a,'--provider','codex');
  assert.equal(denied.status,2);
  assert.deepEqual(JSON.parse(denied.stdout),{kind:'denied'});
  const invalid = run('--consent','--host','test-host','--root',a,'--provider','codex','--custom','codex',a+'/../b/gemini');
  assert.equal(invalid.status,2);
  assert.deepEqual(JSON.parse(invalid.stdout),{kind:'invalid-request'});
  assert.ok(!invalid.stdout.includes(dir));
});

test('maximum root and provider shape is bounded and shell-like filenames are metadata only', linux, async t => {
  const { dir, a } = fixture(t);
  const { inspectProviders } = await import('../index.ts');
  const roots = [a];
  for (let i=1;i<8;i++) { const path=join(dir,'root'+i); mkdirSync(path); roots.push(path); }
  binary(join(a,'wrapper;echo whatever'));
  const result = inspectProviders(consent(roots),request('codex','claude','gemini','opencode','ollama'));
  assert.equal(result.kind,'inventory');
  if (result.kind!=='inventory') return assert.fail();
  assert.equal(result.providers.flatMap(p=>p.attempts).length,40);
  assert.ok(result.providers.every(p=>p.state==='no-candidate'));
  const custom = inspectProviders(consent(roots),{providers:['codex'],custom:{codex:join(a,'wrapper;echo whatever')}});
  assert.equal(custom.kind,'inventory');
  if (custom.kind!=='inventory') return assert.fail();
  assert.deepEqual(custom.providers[0].attempts,[{root:0,source:'custom',state:'candidate'}]);
  assert.deepEqual(inspectProviders(consent([a]),{providers:['codex'],custom:{codex:'/'+ 'x'.repeat(2048)}}),{kind:'invalid-request'});
});
