import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import type {HistoryView,RestoreView,Failure} from './index.ts';
import {createProfileHistoryFixture,owner,other,versionProfile} from './fixture.ts';
function fixture(t:TestContext){const f=createProfileHistoryFixture();t.after(()=>f.close());return f;}
function history(x:HistoryView|Failure):HistoryView{assert.equal(x.status,'history');if(x.status!=='history')throw new Error('Expected authorized history');return x;}
function review(x:RestoreView|Failure):RestoreView{assert.equal(x.status,'review');if(x.status!=='review')throw new Error('Expected exact review');return x;}
test('bounded private history, observed exact version only, unapproved restore writes nothing',t=>{
 const f=fixture(t),before=f.counts(),first=history(f.read());assert.equal(first.currentRevision,11);assert.deepEqual(first.rows.map(r=>r.revision),[1,2,3,4,5,6,7,8]);assert.equal(first.hasNext,true);
 assert.deepEqual(f.prepare(first.pageRevision,9),{status:'changed'});const second=history(f.next(first.pageRevision));assert.deepEqual(second.rows.map(r=>r.revision),[9,10,11]);assert.equal(second.hasNext,false);assert.deepEqual(f.prepare(second.pageRevision,11),{status:'changed'});
 const fresh=history(f.read()),p=review(f.prepare(fresh.pageRevision,2));assert.deepEqual(p.current.profile,versionProfile(11));assert.deepEqual(p.historical.profile,versionProfile(2));assert.equal(p.historical.revision,2);
 assert.deepEqual(Object.keys(p).sort(),['current','historical','planRevision','status']);assert.equal(Object.hasOwn(p.historical,'id'),false);assert.deepEqual(f.apply(p.planRevision),{status:'not-approved'});assert.deepEqual(f.apply(p.planRevision),{status:'changed'});
 assert.equal(f.counts().versions,before.versions);assert.equal(f.counts().receipts,before.receipts);assert.equal(f.counts().confirmCalls,before.confirmCalls);
});
test('separately approved exact historical profile restore creates one immutable new revision and exact native replay',t=>{
 const f=fixture(t),prior=f.nativeHistory(),first=history(f.read()),p=review(f.prepare(first.pageRevision,2)),approved=f.approveRestoration(2);
 assert.deepEqual(f.apply(p.planRevision),{status:'restored',newRevision:12,fromRevision:2});assert.equal(f.counts().versions,12);assert.equal(f.counts().receipts,12);assert.equal(f.counts().agents,1);
 assert.deepEqual(f.nativeCurrent().profile,versionProfile(2));assert.deepEqual(f.nativeHistory().slice(0,11),prior);assert.equal(f.replayNative(approved).replay,true);assert.equal(f.counts().versions,12);assert.equal(f.counts().receipts,12);
 assert.deepEqual(f.apply(p.planRevision),{status:'changed'});const old=f.bound;f.reopen();assert.deepEqual(old.read(),{status:'unavailable'});assert.equal(history(f.read()).currentRevision,12);assert.deepEqual(f.nativeHistory().slice(0,11),prior);
});
test('stale selected revision, unrelated review, unconfirmed resolver proof and foreign scope cannot apply',t=>{
 const f=fixture(t),first=history(f.read()),p=review(f.prepare(first.pageRevision,2));f.approveRestoration(2);assert.equal(f.competingEdit().revision,12);assert.deepEqual(f.apply(p.planRevision),{status:'changed'});assert.equal(f.counts().versions,12);assert.equal(f.counts().receipts,12);
 const current=history(f.read()),old=review(f.prepare(current.pageRevision,1));f.approveRestoration(2);assert.deepEqual(f.apply(old.planRevision),{status:'not-approved'});
 const current2=history(f.read()),old2=review(f.prepare(current2.pageRevision,1));f.approveRestoration(1,false);const before=f.counts();assert.deepEqual(f.apply(old2.planRevision),{status:'unavailable'});assert.equal(f.counts().confirmCalls,before.confirmCalls+1);assert.equal(f.counts().versions,before.versions);assert.equal(f.counts().receipts,before.receipts);
 assert.deepEqual(f.foreign(other).read(),{status:'unavailable'});assert.deepEqual(f.foreign({...owner,workspaceId:'foreign-workspace'}).read(),{status:'unavailable'});
 const page=history(f.read());f.competingEdit();assert.deepEqual(f.next(page.pageRevision),{status:'changed'});assert.equal(f.nativeCurrent().profile.name,'Competing synthetic edit');
});
test('native commit followed by authority loss releases no profile or result until explicit authorized read',t=>{
 const f=fixture(t),first=history(f.read()),p=review(f.prepare(first.pageRevision,2));f.approveRestoration(2);f.state.revokeAfterConfirm=true;
 assert.deepEqual(f.apply(p.planRevision),{status:'unavailable'});assert.deepEqual(f.read(),{status:'unavailable'});assert.equal(f.counts().versions,12);assert.equal(f.counts().receipts,12);
 f.state.allowed=true;f.reopen();assert.equal(history(f.read()).currentRevision,12);assert.deepEqual(f.nativeCurrent().profile,versionProfile(2));assert.equal(f.counts().versions,12);
});
