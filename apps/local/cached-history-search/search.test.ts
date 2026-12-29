import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import type {CachedSearchResult} from './index.ts';
import {createHistorySearchFixture,NOW,RETENTION_MS,scope,otherScope,HTML_BODY,UNICODE_BODY} from './fixture.ts';
const linux={skip:process.platform!=='linux'};
function fixture(t:TestContext){const f=createHistorySearchFixture();t.after(()=>f.close());return f;}
function page(raw:CachedSearchResult){assert.equal(raw.status,'page');if(raw.status!=='page')throw new Error('Expected cached page');return raw;}
test('literal bounded cache search, deterministic ties, exact next and deliberate restart',linux,t=>{
  const f=fixture(t),first=page(f.search('match'));
  assert.equal(first.items.length,10);assert.equal(first.items[0].body,HTML_BODY);assert.equal(first.items[1].body,'match 12');assert.equal(first.items[0].sentAtMs,first.items[1].sentAtMs);assert.equal(first.hasNext,true);
  assert.deepEqual(Object.keys(first.items[0]).sort(),['body','sentAtMs']);assert.equal(Object.hasOwn(first,'nextCursor'),false);assert.equal(Object.hasOwn(first,'total'),false);assert.ok(Object.isFrozen(first.items[0]));assert.ok(Object.isFrozen(first.items));
  const rest=page(f.next(first.pageRevision));assert.equal(rest.items.length,4);assert.equal(rest.items[0].body,'match 03');assert.equal(rest.items.at(-1)?.body,UNICODE_BODY);assert.equal(rest.hasNext,false);assert.ok(rest.pageRevision>first.pageRevision);
  assert.deepEqual(f.next(first.pageRevision),{status:'changed'});assert.deepEqual(page(f.search('%_')).items.map(a=>a.body),['match 01 literal %_']);
  assert.deepEqual(page(f.search('Match')).items.map(a=>a.body),['Match uppercase only']);assert.deepEqual(page(f.search('नमस्ते')).items.map(a=>a.body),[UNICODE_BODY]);
  assert.equal(page(f.search('match ')).items.length,10);assert.deepEqual(page(f.search(' match')).items,[]);
  assert.deepEqual(f.search('é'.repeat(129)),{status:'invalid-query'});assert.deepEqual(f.search('\0'),{status:'invalid-query'});
  const again=page(f.search('match'));assert.deepEqual(f.next(again.pageRevision+1),{status:'changed'});assert.deepEqual(f.next(again.pageRevision),{status:'changed'});
  const old=f.bound;f.reopen();assert.deepEqual(old.search('match'),{status:'unavailable'});assert.deepEqual(f.next(again.pageRevision),{status:'changed'});assert.equal(page(f.search('match')).items[0].body,HTML_BODY);
});
test('existing anchor deletion invalidates continuation and actual retention floor survives reopen and rollback',linux,t=>{
  const f=fixture(t),first=page(f.search('match'));assert.equal(first.items.at(-1)?.body,'match 04');
  assert.deepEqual(f.deleteFirstAnchor(),{status:'deleted'});assert.deepEqual(f.next(first.pageRevision),{status:'changed'});assert.deepEqual(f.next(first.pageRevision),{status:'changed'});
  const fresh=page(f.search('match'));assert.equal(fresh.items.at(-1)?.body,'match 03');
  f.host.now=NOW+RETENTION_MS;assert.deepEqual(f.next(fresh.pageRevision),{status:'changed'});assert.deepEqual(page(f.search('')).items,[]);
  f.host.now=NOW;f.reopen();assert.deepEqual(page(f.search('match')).items,[]);
});
test('borrowed scope rejects foreign, read revoke and changed binding before releasing another page',linux,t=>{
  const f=fixture(t),first=page(f.search(''));assert.equal(first.items.some(a=>a.body.includes('FOREIGN_SYNTHETIC_CANARY')),false);
  assert.deepEqual(f.borrow(otherScope).search(''),{status:'unavailable'});
  f.host.current=otherScope;assert.deepEqual(f.next(first.pageRevision),{status:'unavailable'});
  assert.deepEqual(f.search(''),{status:'unavailable'});assert.deepEqual(page(f.borrow(otherScope).search('')).items.map(x=>x.body),['FOREIGN_SYNTHETIC_CANARY']);
  f.host.current=scope;const fresh=page(f.search('match'));f.host.allowRead=false;assert.deepEqual(f.next(fresh.pageRevision),{status:'unavailable'});f.host.allowRead=true;
  assert.deepEqual(f.next(fresh.pageRevision),{status:'changed'});assert.equal(page(f.search('match')).hasNext,true);
  let checks=0;f.host.onResolve(()=>++checks===8?undefined:{scope,allowed:true,visible:true});assert.deepEqual(f.search('match'),{status:'unavailable'});assert.equal(checks,8);
});
test('second handle edits a displayed result between current native reads; entire page is withheld',linux,t=>{
  const f=fixture(t),editing=f.editBetweenReads();let result:CachedSearchResult;
  try{result=f.search('match');assert.equal(editing.checks(),8);}finally{editing.close();}
  assert.deepEqual(result!,{status:'changed'});assert.deepEqual(f.next(1),{status:'changed'});assert.equal(page(f.search('match')).items[0].body,'match 13 edited');
});
if(process.platform!=='linux')test('existing local history store refuses unsupported platform',()=>{assert.throws(()=>createHistorySearchFixture(),/Dedicated private Telegram history cache required/);});
