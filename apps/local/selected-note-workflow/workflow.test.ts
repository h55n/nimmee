import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test,type TestContext} from 'node:test';
import type {SelectedNoteReview,SelectedNoteFailure} from './index.ts';
import {createSelectedNoteFixture,selectedSource,replacementSource} from './fixture.ts';
const bytes=Buffer.from(selectedSource,'utf8'),sha=createHash('sha256').update(bytes).digest('hex');
function fixture(t:TestContext){const f=createSelectedNoteFixture();t.after(()=>f.close());return f;}
function reviewed(raw:SelectedNoteReview|SelectedNoteFailure):SelectedNoteReview{assert.equal(raw.status,'review');if(raw.status!=='review')throw new Error('Expected authorized synthetic selection');return raw;}
test('no editor capture before approved current scope; exact selected UTF8 stored, native approved replay and reopen one row',async t=>{
 const f=fixture(t);assert.deepEqual(f.readReview(),{status:'unavailable'});assert.deepEqual(f.counts(),{rangeReads:0,selectionReads:0,wholeReads:0,reads:1,stores:0,rows:0,ready:0});assert.equal(f.tableExists(),false);
 f.setApproved(true);const review=reviewed(f.readReview());assert.equal(review.text,selectedSource);assert.equal(review.length,bytes.length);assert.equal(review.digest,sha);assert.equal(f.tableExists(),false);
 assert.deepEqual(Object.keys(review).sort(),['contentType','digest','length','status','text','viewKey']);
 const result=await f.store(review.viewKey);assert.deepEqual(result,{status:'ready',length:bytes.length,digest:sha,contentType:'text/plain'});assert.equal(f.rows().length,1);const row=f.rows()[0];assert.equal(row.state,'ready');assert.deepEqual(Buffer.from(row.content as Uint8Array),bytes);assert.equal(f.counts().wholeReads,0);
 assert.deepEqual(await f.store(review.viewKey),result);assert.deepEqual(f.rows(),[row]);const old=f.bound;f.reopen();assert.deepEqual(old.readReview(),{status:'unavailable'});assert.deepEqual(await f.store(review.viewKey),{status:'changed'});
 const next=reviewed(f.readReview());assert.notEqual(next.viewKey,review.viewKey);assert.deepEqual(await f.store(next.viewKey),result);assert.deepEqual(f.rows(),[row]);assert.equal(f.counts().wholeReads,0);
});
test('expired, foreign or missing capabilities deny capture; oversized reviewed cap rejected before editor',async t=>{
 const f=fixture(t);f.setApproved(true);f.setRead(false);assert.deepEqual(f.readReview(),{status:'unavailable'});f.setRead(true);f.setWrite(false);assert.deepEqual(f.readReview(),{status:'unavailable'});f.setWrite(true);f.setForeignSession(true);assert.deepEqual(f.readReview(),{status:'unavailable'});f.setForeignSession(false);f.setExpiry(Date.now()-1);assert.deepEqual(f.readReview(),{status:'unavailable'});
 assert.throws(()=>f.borrow({...f.binding,maxBytes:8193}),/Selected note unavailable/);assert.equal(f.counts().selectionReads,0);assert.equal(f.counts().wholeReads,0);assert.equal(f.tableExists(),false);
 f.approveFreshSelection();const r=reviewed(f.readReview());assert.equal((await f.store(r.viewKey)).status,'ready');assert.equal(f.counts().ready,1);
});
test('changed text under reused revision, changed range binding and within-capture range drift never write',async t=>{
 const f=fixture(t);f.setApproved(true);let r=reviewed(f.readReview());f.setText(replacementSource,false);assert.deepEqual(await f.store(r.viewKey),{status:'unknown'});assert.equal(f.tableExists(),false);assert.deepEqual(await f.store(r.viewKey),{status:'changed'});
 f.approveFreshSelection();r=reviewed(f.readReview());f.changeRange();assert.deepEqual(await f.store(r.viewKey),{status:'unknown'});assert.equal(f.tableExists(),false);
 f.approveFreshSelection();f.setRangeDrift(true);assert.deepEqual(f.readReview(),{status:'unavailable'});assert.equal(f.tableExists(),false);assert.equal(f.counts().wholeReads,0);
});
test('native reviewed stage revocation retains reserved row; explicit same approved review recovers exact bytes',async t=>{
 const f=fixture(t);f.setApproved(true);const r=reviewed(f.readReview());let stages=0;
 f.setHook(req=>{if(req.phase==='stage'&&req.observation==='before-selection'&&++stages===2)f.setApproved(false);});assert.deepEqual(await f.store(r.viewKey),{status:'unknown'});assert.equal(stages,2);assert.equal(f.rows().length,1);assert.equal(f.rows()[0].state,'reserved');assert.equal(f.rows()[0].content,null);
 f.setHook(undefined);f.setApproved(true);const resumed=reviewed(f.readReview());assert.equal((await f.store(resumed.viewKey)).status,'ready');assert.equal(f.rows().length,1);assert.deepEqual(Buffer.from(f.rows()[0].content as Uint8Array),bytes);assert.equal(f.counts().wholeReads,0);
});
test('native ready committed before disclosure loss is unknown, same review key retries without a second row',async t=>{
 const f=fixture(t);f.setApproved(true);const r=reviewed(f.readReview());f.setHook(req=>{if(req.phase==='before-disclosure')f.setApproved(false);});assert.deepEqual(await f.store(r.viewKey),{status:'unknown'});assert.equal(f.rows().length,1);const row=f.rows()[0];assert.equal(row.state,'ready');
 f.setHook(undefined);f.setApproved(true);assert.equal((await f.store(r.viewKey)).status,'ready');assert.deepEqual(f.rows(),[row]);
 f.reopen();const next=reviewed(f.readReview());assert.equal((await f.store(next.viewKey)).status,'ready');assert.deepEqual(f.rows(),[row]);assert.equal(f.counts().wholeReads,0);
});
