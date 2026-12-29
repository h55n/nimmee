import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {createArtifactVerifier, type Scope} from './verifier.ts';

const scope: Scope = {workspaceId:'fixture-workspace', ownerId:'fixture-owner', agentId:'fixture-agent', runId:'fixture-run',
  artifactId:'fixture-artifact', revision:'fixture-revision', objectVersion:'fixture-version'};
const abc = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const empty = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const decl = {scope, length:3, digest:abc};
const authority = (d=decl, nowMs=1000, sampledAtMs=nowMs, expiresAtMs=5000) => ({...d,
  authorizationRevision:'fixture-authority', operation:'verify', nowMs, sampledAtMs, expiresAtMs});
type Verifier = ReturnType<typeof createArtifactVerifier>;
const start = (d: unknown, a: Record<string, unknown>) => createArtifactVerifier(d, {...a, operation:'verify_start'});
const push = (v: Verifier, bytes: unknown, a: Record<string, unknown>) => v.push(bytes, {...a,operation:'verify_chunk'});
const finish = (v: Verifier, eof: unknown, a: Record<string, unknown>) => v.finish(eof, {...a,operation:'verify_final'});
const verifier = () => start(decl, authority());
const expected = {kind:'integrity', scope, length:3, digest:abc, authorizationRevision:'fixture-authority', expiresAtMs:5000, observedAtMs:1200};

test('actual known SHA-256 vector across all partitions and exact clean EOF only', () => {
  for (let split=0; split<=3; split++) {
    const v=verifier(); const bytes=Buffer.from('abc');
    if(split>0) assert.equal(push(v,bytes.subarray(0,split),authority(decl,1100)),true);
    if(split<3) assert.equal(push(v,bytes.subarray(split),authority(decl,1101)),true);
    const r=finish(v,true,authority(decl,1200));
    assert.deepEqual(r,expected);
    assert.ok(r.kind==='integrity' && Object.isFrozen(r)&&Object.isFrozen(r.scope));
    assert.equal(push(v,Buffer.from('abc'),authority(decl,1300)),false);
    assert.deepEqual(finish(v,true,authority(decl,1300)),{kind:'closed'});
    assert.deepEqual(v.cancel(),{kind:'closed'});
  }
  const zero={scope,length:0,digest:empty}; const v=start(zero,authority(zero));
  assert.deepEqual(finish(v,true,authority(zero,1200)),{...expected,length:0,digest:empty});
  const zeroWrong={scope,length:0,digest:abc};
  assert.deepEqual(finish(start(zeroWrong,authority(zeroWrong)),true,authority(zeroWrong,1200)),{kind:'mismatch'});
  const unconfirmed=verifier();push(unconfirmed,Buffer.from('abc'),authority(decl,1100));
  assert.deepEqual(finish(unconfirmed,false,authority(decl,1200)),{kind:'interrupted'});
  const missing=verifier();push(missing,Buffer.from('abc'),authority(decl,1100));
  assert.deepEqual(finish(missing,undefined,authority(decl,1200)),{kind:'invalid'});
});

test('mismatch, early overflow, exact byte and chunk limits, zero-length chunk refused', () => {
  const short=verifier(); push(short,Buffer.from('ab'),authority());assert.deepEqual(finish(short,true,authority()),{kind:'mismatch'});
  const wrong=verifier();push(wrong,Buffer.from('abd'),authority());assert.deepEqual(finish(wrong,true,authority()),{kind:'mismatch'});
  const long=verifier();assert.equal(push(long,Buffer.from('abcd'),authority()),false);assert.deepEqual(finish(long,true,authority()),{kind:'overflow'});
  const blank=verifier();assert.equal(push(blank,new Uint8Array(),authority()),false);assert.deepEqual(finish(blank,true,authority()),{kind:'invalid'});
  const capBytes=new Uint8Array(1_048_576), full={scope,length:capBytes.length,digest:createHash('sha256').update(capBytes).digest('hex')};
  const cap=start(full,authority(full));
  for(let offset=0;offset<capBytes.length;offset+=65536)assert.equal(push(cap,capBytes.subarray(offset,offset+65536),authority(full)),true);
  assert.equal(finish(cap,true,authority(full)).kind,'integrity');
  const tooBig=start(full,authority(full));assert.equal(push(tooBig,new Uint8Array(65537),authority(full)),false);
  assert.deepEqual(finish(tooBig,true,authority(full)),{kind:'overflow'});
  const smallBytes=new Uint8Array(4097), small={scope,length:smallBytes.length,digest:createHash('sha256').update(smallBytes).digest('hex')};
  const limit=start(small,authority(small));for(let i=0;i<4096;i++)assert.equal(push(limit,Uint8Array.of(0),authority(small)),true);
  assert.equal(push(limit,Uint8Array.of(0),authority(small)),false);assert.deepEqual(finish(limit,true,authority(small)),{kind:'overflow'});
  const exact={scope,length:4096,digest:createHash('sha256').update(new Uint8Array(4096)).digest('hex')};
  const exactLimit=start(exact,authority(exact));for(let i=0;i<4096;i++)assert.ok(push(exactLimit,Uint8Array.of(0),authority(exact)));
  assert.equal(finish(exactLimit,true,authority(exact)).kind,'integrity');
});

test('exact scope, object version and authorization revision rechecked on start, chunks and clean EOF', () => {
  for(const field of Object.keys(scope) as Array<keyof Scope>) {
    const changed={...authority(),scope:{...scope,[field]:'fixture-other'}};
    const initial=start(decl,changed);assert.deepEqual(finish(initial,true,authority()),{kind:'unavailable'});
    const middle=verifier();assert.equal(push(middle,Buffer.from('abc'),changed),false);assert.deepEqual(finish(middle,true,authority()),{kind:'unavailable'});
    const final=verifier();assert.ok(push(final,Buffer.from('abc'),authority()));assert.deepEqual(finish(final,true,changed),{kind:'unavailable'});
  }
  for(const changed of [{...authority(),authorizationRevision:'fixture-new-auth'}, {...authority(),length:4}, {...authority(),digest:empty}]) {
    const v=verifier();push(v,Buffer.from('abc'),authority());assert.deepEqual(finish(v,true,changed),{kind:'unavailable'});
  }
  const unsupported=createArtifactVerifier(decl,{...authority(),operation:'read'});assert.deepEqual(finish(unsupported,true,authority()),{kind:'invalid'});
});

test('fresh monotonic observations, exclusive expiration, no extension and valid fresh final sample', () => {
  for(const invalid of [NaN,Infinity,-1,1000.5,Number.MAX_SAFE_INTEGER, -0]) {
    const v=start(decl,{...authority(),nowMs:invalid});assert.deepEqual(finish(v,true,authority()),{kind:'invalid'});
  }
  for(const stale of [authority(decl,1000,1001),authority(decl,40_001,10_000,50_000),authority(decl,5000,5000,5000)]) {
    const v=start(decl,stale);assert.deepEqual(finish(v,true,authority()),{kind:'unavailable'});
  }
  const v=verifier();push(v,Buffer.from('abc'),authority(decl,1100,1050));
  assert.deepEqual(finish(v,true,authority(decl,1200,1099)),{kind:'unavailable'});
  const rollback=verifier();push(rollback,Buffer.from('a'),authority(decl,1100,1050));
  assert.equal(push(rollback,Buffer.from('bc'),authority(decl,1099,1051)),false);
  assert.deepEqual(finish(rollback,true,authority(decl,1200)),{kind:'unavailable'});
  const smaller=verifier();push(smaller,Buffer.from('abc'),authority(decl,1100,1100,1200));
  assert.deepEqual(finish(smaller,true,authority(decl,1200,1200,9000)),{kind:'unavailable'});
  const extended=verifier();push(extended,Buffer.from('abc'),authority(decl,1100,1100,9000));
  assert.deepEqual(finish(extended,true,authority(decl,1200,1200,9000)),expected);
  const expires=verifier();push(expires,Buffer.from('abc'),authority(decl,1100));
  assert.deepEqual(finish(expires,true,authority(decl,5000,5000,9000)),{kind:'unavailable'});
});

test('detached own-data scope, malformed declaration and raw bytes fail closed; no source accessor', () => {
  let called=false;
  const mutable={...decl,scope:{...scope}};
  const v=start(mutable,authority());mutable.scope.workspaceId='other-workspace';
  const bytes=Buffer.from('abc');Object.defineProperty(bytes,'buffer',{get(){called=true;throw Error('fixture');}});
  assert.ok(push(v,bytes,authority()));assert.deepEqual([...bytes],[97,98,99]);bytes.fill(0);assert.deepEqual(finish(v,true,authority(decl,1200)),expected);
  assert.equal(called,false);
  const accessor={...decl,get length(){called=true;return 3;}};
  const denied=start(accessor,authority());assert.deepEqual(finish(denied,true,authority()),{kind:'invalid'});assert.equal(called,false);
  for(const malformed of [{...decl,length:-1},{...decl,length:1_048_577},{...decl,digest:abc.toUpperCase()},
    {...decl,digest:abc+'\n'}, {...decl,objectKey:'fixture-key'}, {...decl,scope:{...scope,objectVersion:''}}]) {
    assert.deepEqual(start(malformed,authority()).finish(true,authority()),{kind:'invalid'});
  }
  const view=new Uint8Array([1,2,3]);structuredClone(view.buffer,{transfer:[view.buffer]});
  for(const chunk of [view,new Uint8Array(new SharedArrayBuffer(3)),new Uint16Array(3),{},new Proxy(new Uint8Array(3),{})]) {
    const x=verifier();assert.equal(push(x,chunk,authority()),false);assert.deepEqual(finish(x,true,authority()),{kind:'invalid'});
  }
});

test('cancel and transport interruption are sticky, never a partial digest or renewed verifier', () => {
  for(const method of ['cancel','interrupt'] as const) {
    const v=verifier();assert.ok(push(v,Buffer.from('a'),authority()));
    const expected={kind:method==='cancel'?'cancelled':'interrupted'};
    assert.deepEqual(v[method](),expected);assert.equal(push(v,Buffer.from('bc'),authority()),false);
    assert.deepEqual(finish(v,true,authority()),expected);
  }
});


test('operation-specific grants cannot be reused for a different phase; freshness horizon bounds inert result', () => {
  const invalidStart=createArtifactVerifier(decl,{...authority(),operation:'verify_final'});
  assert.deepEqual(finish(invalidStart,true,authority()),{kind:'unavailable'});
  const badChunk=verifier();assert.equal(badChunk.push(Buffer.from('abc'),{...authority(),operation:'verify_start'}),false);
  assert.deepEqual(finish(badChunk,true,authority()),{kind:'unavailable'});
  const badFinal=verifier();assert.ok(push(badFinal,Buffer.from('abc'),authority()));
  assert.deepEqual(badFinal.finish(true,{...authority(),operation:'verify_chunk'}),{kind:'unavailable'});
  const capped=start(decl,authority(decl,1000,1000,100000));
  assert.ok(push(capped,Buffer.from('abc'),authority(decl,1100,1100,100000)));
  assert.deepEqual(finish(capped,true,authority(decl,1200,1200,100000)),{...expected,expiresAtMs:31200});
  const atLimit=start(decl,authority(decl,31000,1000,100000));
  assert.deepEqual(finish(atLimit,true,authority()),{kind:'unavailable'});
  const complete=verifier();assert.ok(push(complete,Buffer.from('abc'),authority()));assert.deepEqual(complete.cancel(),{kind:'cancelled'});
  assert.deepEqual(finish(complete,true,authority()),{kind:'cancelled'});
});
