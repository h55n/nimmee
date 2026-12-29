import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createConversationReadMarker,type SelectedWindow} from './index.ts';
import {syntheticReadFixture} from './fixture-data.ts';
function nativeState(f:ReturnType<typeof syntheticReadFixture>){return f.service.get(f.scope,f.selected.conversationId);}
function markManual(f:ReturnType<typeof syntheticReadFixture>){return f.service.execute(f.scope,{kind:'manual-unread',conversationId:f.selected.conversationId,epoch:f.selected.epoch,visibilityRevision:f.selected.visibilityRevision,key:'synthetic-manual-unread',expected:'0',unread:true});}
test('actual marker stores only displayed through, preserves other viewer and manual unread, replays one receipt and reopens',()=>{
  const f=syntheticReadFixture();try{
    const review=f.marker(),before=review.refresh();
    assert.deepEqual(before,{kind:'view',displayedRead:false,manualUnread:false,hasUnread:true,messages:f.selected.messages.map(m=>({text:m.text,read:false}))});
    assert.equal(f.receiptCount(),0);assert.equal(nativeState(f).readThrough,'0');
    markManual(f);const expected={kind:'marked',view:{kind:'view',displayedRead:true,manualUnread:true,hasUnread:true,messages:f.selected.messages.map(m=>({text:m.text,read:true}))}};
    const result=review.mark();assert.deepEqual(result,expected);assert.equal(f.hasPrivate(JSON.stringify(result)),false);
    assert.equal(nativeState(f).readThrough,f.selected.through);assert.notEqual(nativeState(f).readThrough,f.state.highestVisible);assert.equal(nativeState(f).manualUnread,true);assert.equal(f.service.get(f.other,f.selected.conversationId).readThrough,'0');assert.equal(f.receiptCount(),2);
    assert.deepEqual(review.mark(),expected);assert.equal(f.receiptCount(),2);
    f.reopen();assert.deepEqual(f.marker().refresh(),expected.view);assert.equal(nativeState(f).manualUnread,true);assert.equal(f.receiptCount(),2);assert.equal(f.service.get(f.other,f.selected.conversationId).readThrough,'0');
  }finally{f.close();}
});
test('fresh earlier displayed selection cannot regress exact stored decimal position; changed receipt key payload rejects',()=>{
  const f=syntheticReadFixture();try{
    const original=f.marker();assert.equal(original.mark().kind,'marked');
    const first=f.selected.messages[0];const earlier:SelectedWindow={...f.selected,displayRevision:'private-display-earlier',requestKey:'private-key-earlier',through:first.position,messages:[first]};
    f.state.selection=earlier;assert.deepEqual(original.refresh(),{kind:'denied'});assert.deepEqual(original.mark(),{kind:'denied'});
    const result=f.marker().mark();assert.deepEqual(result,{kind:'marked',view:{kind:'view',displayedRead:true,manualUnread:false,hasUnread:true,messages:[{text:first.text,read:true}]}});
    assert.equal(nativeState(f).readThrough,f.selected.through);assert.equal(f.receiptCount(),2);
    f.state.selection={...earlier,displayRevision:'private-display-reused',requestKey:f.selected.requestKey};
    assert.deepEqual(f.marker().mark(),{kind:'unknown'});assert.equal(nativeState(f).readThrough,f.selected.through);assert.equal(f.receiptCount(),2);
  }finally{f.close();}
});
test('host proof, native recordable proof, current scope and visible high-water independently refuse an invalid read',()=>{
  const f=syntheticReadFixture();try{
    const review=f.marker(),inconsistent=createConversationReadMarker(f.service,f.selected,()=>({selection:f.selected,recordable:true}));f.state.hostRecordable=false;assert.deepEqual(review.refresh(),{kind:'denied'});assert.deepEqual(review.mark(),{kind:'denied'});assert.equal(f.receiptCount(),0);
    f.state.hostRecordable=true;f.state.nativeRecordable=false;assert.deepEqual(review.mark(),{kind:'unknown'});assert.equal(nativeState(f).readThrough,'0');assert.equal(f.receiptCount(),0);
    f.state.nativeRecordable=true;f.state.highestVisible='9007199254740994';assert.deepEqual(review.refresh(),{kind:'denied'});assert.deepEqual(review.mark(),{kind:'denied'});assert.deepEqual(inconsistent.mark(),{kind:'unknown'});assert.equal(nativeState(f).readThrough,'0');assert.equal(f.receiptCount(),0);
    f.state.highestVisible='9007199254741000';f.state.visibilityRevision='5';assert.deepEqual(review.refresh(),{kind:'denied'});assert.deepEqual(review.mark(),{kind:'denied'});assert.deepEqual(inconsistent.refresh(),{kind:'denied'});assert.deepEqual(inconsistent.mark(),{kind:'denied'});assert.equal(f.receiptCount(),0);
    f.state.visibilityRevision='4';f.state.epoch='2';assert.deepEqual(review.mark(),{kind:'denied'});assert.deepEqual(inconsistent.refresh(),{kind:'denied'});assert.deepEqual(inconsistent.mark(),{kind:'denied'});assert.equal(f.receiptCount(),0);
    f.state.epoch='1';f.state.visible=false;assert.deepEqual(review.refresh(),{kind:'denied'});assert.deepEqual(review.mark(),{kind:'denied'});assert.deepEqual(inconsistent.refresh(),{kind:'unavailable'});assert.deepEqual(inconsistent.mark(),{kind:'unavailable'});assert.equal(f.receiptCount(),0);
    f.state.visible=true;const foreign={...f.selected,scope:{...f.scope,viewerId:'private-unknown-viewer'}};
    f.state.selection=foreign;assert.deepEqual(originalReview(f).mark(),{kind:'denied'});assert.equal(f.receiptCount(),0);
  }finally{f.close();}
});
function originalReview(f:ReturnType<typeof syntheticReadFixture>){return createConversationReadMarker(f.service,f.selected,f.observe);}
test('changed trusted selection before native write denies; post-commit uncertain observation requires separate current refresh',()=>{
  const f=syntheticReadFixture();try{
    let calls=0;const changed={selection:{...f.selected,displayRevision:'private-new-display'},recordable:true};
    const before=createConversationReadMarker(f.service,f.selected,()=>++calls===1?f.observe():changed);
    assert.deepEqual(before.mark(),{kind:'denied'});assert.equal(calls,2);assert.equal(nativeState(f).readThrough,'0');assert.equal(f.receiptCount(),0);
    calls=0;const uncertain=createConversationReadMarker(f.service,f.selected,()=>{if(++calls===3)throw new Error('Synthetic observation unavailable');return f.observe();});
    assert.deepEqual(uncertain.mark(),{kind:'unknown'});assert.equal(calls,3);assert.equal(nativeState(f).readThrough,f.selected.through);assert.equal(f.receiptCount(),1);
    f.reopen();const refreshed=f.marker().refresh();assert.equal(refreshed.kind,'view');if(refreshed.kind!=='view')assert.fail();assert.equal(refreshed.displayedRead,true);assert.equal(f.receiptCount(),1);
  }finally{f.close();}
});
test('literal selected window rejects wrong through, sparse/malformed messages, accessors and proxies before native operations',()=>{
  const f=syntheticReadFixture();try{
    let reads=0;const getter={...f.selected,get messages(){reads++;return f.selected.messages;}};
    const proxy=new Proxy(f.selected,{ownKeys(){reads++;return [];},get(){reads++;return undefined;}});
    const invalid=[getter,proxy,{...f.selected,through:f.state.highestVisible},{...f.selected,messages:[]},{...f.selected,messages:new Array(1)},{...f.selected,messages:[...f.selected.messages].reverse()},{...f.selected,messages:[f.selected.messages[0],f.selected.messages[0]]},{...f.selected,messages:[{position:f.selected.through,text:'\u0000'}]},{...f.selected,messages:[{position:f.selected.through,text:'\ud800'}]},{...f.selected,extra:'private'}];
    for(const value of invalid){const review=createConversationReadMarker(f.service,value,()=>{reads++;return f.observe();});assert.deepEqual(review.mark(),{kind:'denied'});assert.deepEqual(review.refresh(),{kind:'denied'});}
    assert.equal(reads,0);assert.equal(f.receiptCount(),0);assert.equal(nativeState(f).readThrough,'0');
  }finally{f.close();}
});

test('current synthetic display witness conceals a range no longer within visible high-water',()=>{
  const f=syntheticReadFixture();try{
    const review=f.marker();assert.equal(review.refresh().kind,'view');
    f.state.highestVisible='9007199254740994';
    assert.deepEqual(review.refresh(),{kind:'denied'});assert.deepEqual(review.mark(),{kind:'denied'});
    assert.equal(nativeState(f).readThrough,'0');assert.equal(f.receiptCount(),0);
  }finally{f.close();}
});
