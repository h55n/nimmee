import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test,type TestContext} from 'node:test';
import type {BackupReview,ReviewFailure} from './index.ts';
import {createBackupReviewFixture,scope} from './fixture.ts';
function fixture(t:TestContext){const f=createBackupReviewFixture();t.after(()=>f.close());return f;}
function verified(raw:BackupReview|ReviewFailure):BackupReview{assert.equal(raw.status,'verified');if(raw.status!=='verified')throw new Error('Expected verified synthetic stage');return raw;}
test('actual staged disk bytes verified with exact add/identical/conflict metadata, recheck reads all bytes and modifies no data',async t=>{
 const f=fixture(t),before=f.inventoryEvidence(),total=f.objects.reduce((n,o)=>n+o.bytes,0),first=verified(await f.verify(randomUUID()));
 assert.deepEqual(first.objects.map(o=>[o.name,o.status]),[['artifacts/c.txt','add'],['notes/b.txt','conflict'],['profiles/a.json','identical']]);assert.deepEqual(first.counts,{add:1,identical:1,conflict:1});assert.equal(first.totalBytes,total);
 assert.deepEqual(Object.keys(first.objects[0]).sort(),['bytes','kind','name','status']);assert.equal(Object.hasOwn(first,'reviewDigest'),false);assert.equal(Object.hasOwn(first,'stageId'),false);assert.ok(!JSON.stringify(first).includes('Synthetic profile record.'));assert.equal(f.counts().yieldedBytes,total);assert.equal(f.counts().streamsOpened,3);assert.equal(f.counts().streamsClosed,3);
 const second=verified(await f.recheck(first.viewKey,randomUUID()));assert.notEqual(second.viewKey,first.viewKey);assert.deepEqual(second.objects,first.objects);assert.equal(f.counts().yieldedBytes,total*2);assert.equal(f.counts().streamsClosed,6);assert.deepEqual(f.inventoryEvidence(),before);
 assert.deepEqual(await f.recheck(first.viewKey,randomUUID()),{status:'changed'});assert.deepEqual(await f.recheck(second.viewKey,randomUUID()),{status:'changed'});assert.equal(f.counts().yieldedBytes,total*2);
});
test('current read and target authority checks precede stage streams; foreign scope or stage denied without payload',async t=>{
 const f=fixture(t);f.state.visible=false;assert.deepEqual(await f.verify(randomUUID()),{status:'unavailable'});f.state.visible=true;f.state.authorizedTarget=false;assert.deepEqual(await f.verify(randomUUID()),{status:'unavailable'});f.state.authorizedTarget=true;
 assert.deepEqual(await f.foreign({...scope,subjectId:'foreign'}).verify(randomUUID()),{status:'unavailable'});assert.deepEqual(await f.foreign(scope,'foreign-stage').verify(randomUUID()),{status:'unavailable'});
 assert.equal(f.counts().stageOpens,0);assert.equal(f.counts().yieldedBytes,0);assert.equal(f.counts().snapshots,0);assert.equal((await f.verify(randomUUID())).status,'verified');
});
test('changed native stage, changed target revision, and in-inspection inventory drift invalidate full review',async t=>{
 const f=fixture(t),before=f.inventoryEvidence(),first=verified(await f.verify(randomUUID()));f.changeStage();assert.deepEqual(await f.recheck(first.viewKey,randomUUID()),{status:'unavailable'});assert.deepEqual(await f.recheck(first.viewKey,randomUUID()),{status:'changed'});
 const second=verified(await f.verify(randomUUID()));f.changeTarget();assert.deepEqual(await f.recheck(second.viewKey,randomUUID()),{status:'unavailable'});assert.deepEqual(f.inventoryEvidence(),before);
 f.state.changeInventoryOnNextPair=true;assert.deepEqual(await f.verify(randomUUID()),{status:'unavailable'});assert.deepEqual(f.inventoryEvidence(),before);
});
test('changed staged bytes and invalid manifest never return partial metadata',async t=>{
 const f=fixture(t),first=verified(await f.verify(randomUUID()));f.corruptSource();const afterExplicitFixtureEdit=f.inventoryEvidence();assert.deepEqual(await f.recheck(first.viewKey,randomUUID()),{status:'unavailable'});assert.deepEqual(f.inventoryEvidence(),afterExplicitFixtureEdit);
 f.invalidManifest();const before=f.counts();assert.deepEqual(await f.verify(randomUUID()),{status:'unavailable'});assert.equal(f.counts().streamsOpened,before.streamsOpened);assert.equal(f.counts().yieldedBytes,before.yieldedBytes);
});
test('cooperative cancel targets only active operation and closes real disk stream; explicit fresh verify works',async t=>{
 const f=fixture(t),before=f.inventoryEvidence(),held=f.armHold(),key=randomUUID(),pending=f.verify(key);
 const timeout=AbortSignal.timeout(3000);await Promise.race([held,new Promise<never>((_,reject)=>timeout.addEventListener('abort',()=>reject(new Error('Synthetic stream did not reach hold')),{once:true}))]);
 assert.ok(f.counts().yieldedBytes>0);assert.equal(f.counts().streamsOpened,1);assert.deepEqual(f.cancel(randomUUID()),{status:'not-active'});assert.deepEqual(await f.verify(randomUUID()),{status:'unavailable'});assert.deepEqual(f.cancel(key),{status:'cancellation-requested'});assert.deepEqual(await pending,{status:'cancelled'});assert.equal(f.counts().streamsClosed,1);assert.deepEqual(f.inventoryEvidence(),before);
 const next=verified(await f.verify(randomUUID()));assert.equal(next.objects.length,3);assert.equal(f.counts().streamsClosed,f.counts().streamsOpened);
});
test('completed verification key cannot restart or clear the exact current review',async t=>{
 const f=fixture(t),key=randomUUID(),first=verified(await f.verify(key)),before=f.counts();
 assert.deepEqual(await f.verify(key),{status:'unavailable'});
 assert.equal(f.counts().stageOpens,before.stageOpens);assert.equal(f.counts().yieldedBytes,before.yieldedBytes);
 const again=verified(await f.recheck(first.viewKey,randomUUID()));assert.deepEqual(again.objects,first.objects);
});
test('completed operation key cannot be reused for recheck or consume the current verification',async t=>{
 const f=fixture(t),key=randomUUID(),first=verified(await f.verify(key)),before=f.counts();
 assert.deepEqual(await f.recheck(first.viewKey,key),{status:'unavailable'});
 assert.equal(f.counts().stageOpens,before.stageOpens);assert.equal(f.counts().yieldedBytes,before.yieldedBytes);
 assert.deepEqual(verified(await f.recheck(first.viewKey,randomUUID())).objects,first.objects);
});
test('old response-close signal and completed cancel key cannot stop a different current stream',async t=>{
 const f=fixture(t),oldKey=randomUUID(),oldTransport=new AbortController();
 verified(await Reflect.apply(f.port.verify,f.port,[oldKey,oldTransport.signal]));
 const before=f.counts(),held=f.armHold(),key=randomUUID(),pending=f.verify(key),timeout=AbortSignal.timeout(3000);
 await Promise.race([held,new Promise<never>((_,reject)=>timeout.addEventListener('abort',()=>reject(new Error('Synthetic stream did not reach hold')),{once:true}))]);
 oldTransport.abort();await new Promise<void>(resolve=>setImmediate(resolve));
 assert.deepEqual(f.cancel(oldKey),{status:'not-active'});assert.deepEqual(await f.verify(oldKey),{status:'unavailable'});
 assert.equal(f.counts().streamsClosed,before.streamsClosed);assert.deepEqual(f.cancel(key),{status:'cancellation-requested'});
 assert.deepEqual(await pending,{status:'cancelled'});assert.equal(f.counts().streamsClosed,before.streamsClosed+1);
});
test('private operation key capacity fails closed without eviction or stage reads',async t=>{
 const f=fixture(t);
 for(let i=0;i<256;i++)assert.deepEqual(await f.recheck(randomUUID(),randomUUID()),{status:'changed'});
 assert.deepEqual(await f.verify(randomUUID()),{status:'unavailable'});
 assert.equal(f.counts().stageOpens,0);assert.equal(f.counts().yieldedBytes,0);
 const newlyBound=f.foreign(scope);try{assert.equal((await newlyBound.verify(randomUUID())).status,'verified');}finally{newlyBound.disconnect();}
});
