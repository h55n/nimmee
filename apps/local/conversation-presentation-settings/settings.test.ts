import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import type {Preferences} from '../conversation-view-state/spec.ts';
import type {SettingsRead} from './index.ts';
import {createSettingsFixture,owner,other} from './fixture.ts';
function fixture(t:TestContext){const f=createSettingsFixture();t.after(()=>f.close());return f;}
const defaults={pinned:false,muted:false,hidden:false,archived:false};
const pref=(key:string,expected:string,patch:Partial<Preferences>,epoch='1',visibilityRevision='4')=>({kind:'preferences',key,expected,patch,epoch,visibilityRevision});
const manual=(key:string,expected:string,unread:boolean,epoch='1',visibilityRevision='4')=>({kind:'manual-unread',key,expected,unread,epoch,visibilityRevision});
function current(value:SettingsRead){assert.equal(value.status,'current');if(value.status!=='current')throw new Error('Expected authorized fixture state');return value;}
test('explicit local presentation flags, independent viewer, exact replay and restore survive reopen',t=>{
  const f=fixture(t),initial=current(f.read());assert.deepEqual(initial.preferences,defaults);assert.equal(initial.preferencesRevision,'0');
  assert.equal(Object.hasOwn(initial,'conversationId'),false);assert.equal(Object.hasOwn(initial,'readThrough'),false);assert.equal(Object.hasOwn(initial,'viewerId'),false);assert.equal(f.counts().receipts,0);
  const request=pref('same-key','0',{pinned:true,muted:true,hidden:true,archived:true});const first=f.apply(request);assert.equal(first.outcome,'confirmed');
  assert.deepEqual(current(f.read()).preferences,{pinned:true,muted:true,hidden:true,archived:true});assert.equal(f.counts().receipts,1);assert.deepEqual(f.apply(request),first);assert.equal(f.counts().receipts,1);
  assert.equal(f.alternate.apply(pref('same-key','0',{muted:true})).outcome,'confirmed');assert.equal(f.counts().receipts,2);
  const old=f.bound;f.reopen();assert.deepEqual(old.read(),{status:'unavailable'});assert.deepEqual(old.apply(request),{outcome:'unknown'});
  assert.deepEqual(f.nativeRead(owner).preferences,{pinned:true,muted:true,hidden:true,archived:true});assert.deepEqual(f.nativeRead(other).preferences,{...defaults,muted:true});
  assert.deepEqual(f.apply(request),first);assert.equal(f.apply(pref('restore','1',{pinned:false,muted:false,hidden:false,archived:false})).outcome,'confirmed');
  f.reopen();assert.deepEqual(current(f.read()).preferences,defaults);assert.deepEqual(f.nativeRead(other).preferences,{...defaults,muted:true});assert.equal(f.counts().receipts,3);
});
test('manual unread remains separately revisioned and never changes a known recorded read position',t=>{
  const f=fixture(t);assert.deepEqual(f.seedKnownRead(),{outcome:{kind:'read',through:'7'},replay:false});
  assert.equal(current(f.read()).hasUnread,false);const marked=f.apply(manual('mark','0',true));assert.equal(marked.outcome,'confirmed');
  assert.equal(current(f.read()).manualUnread,true);assert.equal(current(f.read()).hasUnread,true);assert.equal(f.nativeRead().readThrough,'7');
  assert.equal(f.apply(pref('pin','0',{pinned:true})).outcome,'confirmed');assert.equal(current(f.read()).manualRevision,'1');assert.equal(current(f.read()).manualUnread,true);
  f.state.highestVisible='20';assert.equal(f.apply(manual('clear','1',false)).outcome,'confirmed');
  f.reopen();const after=current(f.read());assert.equal(after.manualUnread,false);assert.equal(after.hasUnread,true);assert.equal(after.manualRevision,'2');assert.equal(after.preferencesRevision,'1');assert.equal(f.nativeRead().readThrough,'7');assert.equal(f.counts().receipts,4);
  assert.deepEqual(f.apply({kind:'read',key:'forbidden',epoch:'1',visibilityRevision:'4',expected:'2',through:'20'}),{outcome:'rejected'});assert.equal(f.nativeRead().readThrough,'7');assert.equal(f.counts().receipts,4);
});
test('stale revisions, epoch, wrong scope and malformed commands fail without exposing other state',t=>{
  const f=fixture(t);assert.equal(f.apply(pref('first','0',{pinned:true})).outcome,'confirmed');
  assert.deepEqual(f.apply(pref('stale','0',{hidden:true})),{outcome:'unknown'});assert.deepEqual(f.apply(pref('first','0',{archived:true})),{outcome:'unknown'});
  assert.equal(f.counts().receipts,1);assert.equal(current(f.read()).preferences.hidden,false);
  assert.deepEqual(f.borrow({...owner,viewerId:'foreign'}).read(),{status:'unavailable'});assert.deepEqual(f.borrow(owner,'foreign-conversation').read(),{status:'unavailable'});
  f.state.epoch='2';assert.deepEqual(f.apply(pref('epoch-stale','1',{muted:true})),{outcome:'unknown'});assert.equal(current(f.read()).epoch,'2');assert.equal(current(f.read()).manualRevision,'0');assert.equal(current(f.read()).preferences.pinned,true);
  let getter=0;const malformed={...pref('accessor','1',{muted:true},'2')};Object.defineProperty(malformed.patch,'muted',{enumerable:true,get(){getter++;return true;}});
  assert.deepEqual(f.apply(malformed),{outcome:'rejected'});assert.equal(getter,0);
  assert.deepEqual(f.apply({...pref('foreign','1',{muted:true},'2'),conversationId:'foreign-conversation'}),{outcome:'rejected'});
  f.state.currentAuth='4';assert.deepEqual(f.read(),{status:'unavailable'});assert.deepEqual(f.apply(pref('revoked','1',{muted:true},'2')),{outcome:'unknown'});assert.equal(f.counts().receipts,1);
});
test('current visibility revoked after actual CAS yields unknown, clear before disclosure, explicit reopen recovers',t=>{
  const f=fixture(t);f.state.revokeAfter='preferences';
  assert.deepEqual(f.apply(pref('committed','0',{hidden:true})),{outcome:'unknown'});assert.deepEqual(f.read(),{status:'unavailable'});assert.equal(f.counts().receipts,1);
  f.state.accessible=true;f.reopen();assert.equal(current(f.read()).preferences.hidden,true);assert.equal(f.counts().receipts,1);
  assert.equal(f.apply(pref('next','1',{hidden:false})).outcome,'confirmed');assert.deepEqual(f.apply(pref('committed','0',{hidden:true})),{outcome:'changed'});assert.equal(current(f.read()).preferences.hidden,false);assert.equal(f.counts().receipts,2);
});
