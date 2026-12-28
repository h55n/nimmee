import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { absoluteSegments, validBasename } from '../directory.ts';
import { inspectProviders } from '../index.ts';

const linux={skip:process.platform!=='linux'};
const consent=(roots:string[])=>({host:'fixture-host',consent:true,roots});
const selected={providers:['codex']};
const fixture=()=>mkdtempSync(join(tmpdir(),'nimmee-provider-unicode-'));
const malformed=['incomplete-\ud800','incomplete-\udc00','incomplete-\ud800-x'];

test('malformed Unicode native path components are invalid before filesystem access',()=>{
  for(const name of malformed)assert.equal(validBasename(name),false);
});

test('every component of an absolute path must be well-formed Unicode',()=>{
  for(const name of malformed)assert.equal(absoluteSegments('/fixture/'+name),undefined);
});

test('legitimate Unicode path spellings stay exact and valid',()=>{
  const components=['répertoire','नाम-😀','literal-\ufffd','file name'];
  for(const name of components)assert.equal(validBasename(name),true);
  assert.deepEqual(absoluteSegments('/'+components.join('/')),components);
  assert.equal(validBasename('é'.repeat(127)),true);
  assert.equal(validBasename('é'.repeat(128)),false);
  assert.equal(validBasename('😀'.repeat(63)),true);
  assert.equal(validBasename('😀'.repeat(64)),false);
  assert.equal(validBasename('nested/name'),false);
});

test('native inventory refuses a malformed synthetic root request before classification',linux,()=>{
  const dir=fixture();
  const result=inspectProviders(consent([join(dir,'unusable-\ud800')]),selected);
  assert.equal(result.kind,'invalid-request');
});

test('native inventory refuses a malformed synthetic custom name before classification',linux,()=>{
  const dir=fixture();
  const result=inspectProviders(consent([dir]),{providers:['codex'],custom:{codex:join(dir,'unfinished-\udc00')}});
  assert.equal(result.kind,'invalid-request');
});

test('native metadata classification preserves exact legitimate Unicode paths in an empty synthetic directory',linux,()=>{
  const dir=fixture(),root=join(dir,'répertoire-नाम-😀');mkdirSync(root);
  const custom=join(root,'literal-\ufffd-😀.bin');const before=readdirSync(root);assert.deepEqual(before,[]);
  const found=inspectProviders(consent([root]),selected);assert.equal(found.kind,'inventory');
  assert.equal(found.version,'unverified');assert.equal(found.connection,'untested');assert.deepEqual(found.providers,[{provider:'codex',state:'no-candidate',attempts:[{root:0,source:'documented',state:'missing'}]}]);
  const chosen=inspectProviders(consent([root]),{providers:['codex'],custom:{codex:custom}});assert.equal(chosen.kind,'inventory');
  assert.equal(chosen.version,'unverified');assert.equal(chosen.connection,'untested');assert.deepEqual(chosen.providers,[{provider:'codex',state:'no-candidate',attempts:[{root:0,source:'custom',state:'missing'}]}]);
  assert.ok(!JSON.stringify(found).includes(root)&&!JSON.stringify(chosen).includes(custom));assert.deepEqual(readdirSync(root),before);
});
