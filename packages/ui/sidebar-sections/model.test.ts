import assert from "node:assert/strict";
import test from "node:test";
import {applyMove,createSidebarSections,LIMITS,relativeItem,relativeSection} from "./model.ts";
import type {Snapshot,Host,Move,Receipt} from "./model.ts";
const scope={viewer:"v",workspace:"w",revision:"r1"};
const initial:Snapshot={scope,available:true,reason:"",sections:[
  {id:"s1",name:"Studio",items:[{id:"i1",label:"Atlas <literal>",kind:"contact",unread:2},{id:"i2",label:"Design room",kind:"room",unread:3},{id:"i3",label:"Review",kind:"room",unread:0}]},
  {id:"s2",name:"Other",items:[{id:"i4",label:"Iris",kind:"contact",unread:7}]},
  {id:"s3",name:"Empty",items:[]},
]};
const itemMove:Move={kind:"item",itemId:"i1",fromSectionId:"s1",toSectionId:"s2",beforeItemId:null};
function fixture(handler?:Host["move"]){
  let current:Snapshot|null=initial;const requests:Move[]=[];let revision=1;
  const model=createSidebarSections({current:()=>current,move:handler??(async request=>{
    requests.push(request.move);const moved=current&&applyMove(current,request.move);if(!moved||!current)return {scope:request.scope,outcome:"refused"};
    const next="r"+ ++revision;current={...current,scope:{...current.scope,revision:next},sections:moved};
    return {scope:request.scope,outcome:"accepted",revision:next};
  })});model.refresh();return{model,requests,set(next:Snapshot|null){current=next;}};
}
test("relative keyboard moves, cross-section and section reorder deterministic with stable IDs",()=>{
  const down=relativeItem(initial,"s1","i1",1)!;
  assert.deepEqual(applyMove(initial,down)?.[0].items.map(i=>i.id),["i2","i1","i3"]);
  assert.deepEqual(applyMove(initial,itemMove)?.[1].items.map(i=>i.id),["i4","i1"]);
  const moved=relativeSection(initial,"s1",1)!;
  assert.deepEqual(applyMove(initial,moved)?.map(s=>s.id),["s2","s1","s3"]);
  assert.equal(relativeItem(initial,"s1","i1",-1),null);
});
test("no-op, hidden or unknown targets, wrong source and duplicate self-drop rejected",async()=>{
  const {model,requests}=fixture();
  assert.equal(applyMove(initial,{...itemMove,fromSectionId:"s2"} as Move),null);
  assert.equal(applyMove(initial,{...itemMove,toSectionId:"hidden"} as Move),null);
  assert.equal(applyMove(initial,{kind:"item",itemId:"i1",fromSectionId:"s1",toSectionId:"s1",beforeItemId:"i2"}),null);
  assert.equal(applyMove(initial,{kind:"section",sectionId:"s1",beforeSectionId:"s1"}),null);
  model.toggle(scope,"s1");assert.equal(await model.request(scope,itemMove),false);
  assert.deepEqual(requests,[]);
});
test("collapse does not dispatch; hides items and truthful unread counts update from authorized snapshot",()=>{
  const {model,requests,set}=fixture();
  assert.ok(model.toggle(scope,"s1"));assert.deepEqual(model.view().groups[0].items,[]);
  assert.equal(model.view().groups[0].hiddenUnread,5);assert.deepEqual(requests,[]);
  set({...initial,scope:{...scope,revision:"new"},sections:[{...initial.sections[0],items:[{...initial.sections[0].items[0],unread:1}]},...initial.sections.slice(1)]});
  model.refresh();assert.equal(model.view().groups[0].hiddenUnread,1);
  assert.equal(model.toggle(scope,"s1"),false);
  assert.ok(model.toggle({...scope,revision:"new"},"s1"));assert.equal(model.view().groups[0].hiddenUnread,0);
});
test("accepted authoritative move updates only after fresh matching revision and order",async()=>{
  const {model,requests}=fixture();
  assert.ok(await model.request(scope,itemMove));
  assert.equal(model.view().scope?.revision,"r2");
  assert.deepEqual(model.view().groups[1].items.map(i=>i.id),["i4","i1"]);
  assert.deepEqual(requests,[itemMove]);
  assert.equal(await model.request(scope,itemMove),false);
});
test("workspace/revision changes and authorization loss reject stale operation",async()=>{
  for(const field of ["viewer","workspace","revision"] as const){
    const {model,requests,set}=fixture();
    set({...initial,scope:{...scope,[field]:"different"}});
    assert.equal(await model.request(scope,itemMove),false);assert.deepEqual(requests,[]);
  }
  const {model,requests,set}=fixture();set({...initial,available:false,reason:"Offline"});
  assert.equal(await model.request(scope,itemMove),false);assert.deepEqual(requests,[]);
});
test("pending move not optimistic, duplicate fenced, revoke aborts and drops old receipt",async()=>{
  let resolve!:(r:Receipt)=>void;let signal:AbortSignal|undefined;
  const {model,set}=fixture(async(_,abort)=>{signal=abort;return new Promise(r=>{resolve=r;});});
  const pending=model.request(scope,itemMove);
  assert.equal(model.view().state,"pending");assert.deepEqual(model.view().groups[0].items.map(i=>i.id),["i1","i2","i3"]);
  assert.equal(await model.request(scope,itemMove),false);
  set({...initial,scope:{...scope,workspace:"new"},sections:[initial.sections[2]]});model.refresh();assert.ok(signal?.aborted);
  resolve({scope,outcome:"accepted",revision:"r2"});assert.equal(await pending,false);
  assert.deepEqual(model.view().groups.map(g=>g.id),["s3"]);
});
test("observer revocation before callback fences effect",async()=>{
  const {model,requests,set}=fixture();model.subscribe(v=>{if(v.state==="pending")set(null);});
  assert.equal(await model.request(scope,itemMove),false);assert.deepEqual(requests,[]);
});
test("uncertain receipt blocks original revision even after reconnect, explicit refusal safe manual retry",async()=>{
  const {model}=fixture(async r=>({scope:{...r.scope,revision:"wrong"},outcome:"accepted",revision:"r2"}));
  assert.equal(await model.request(scope,itemMove),false);assert.equal(model.view().state,"uncertain");
  model.disconnect();assert.equal(model.view().groups.length,0);model.refresh();
  assert.equal(await model.request(scope,itemMove),false);
  let calls=0;const next=fixture(async req=>{calls++;return {scope:req.scope,outcome:"refused"};});
  assert.equal(await next.model.request(scope,itemMove),false);assert.equal(next.model.view().state,"refused");
  assert.equal(await next.model.request(scope,itemMove),false);assert.equal(calls,2);
});
test("collapse preferences scoped and cleared on workspace switch and disconnect",()=>{
  const {model,set}=fixture();model.toggle(scope,"s1");
  set({...initial,scope:{...scope,workspace:"other"}});model.refresh();
  assert.equal(model.view().groups[0].collapsed,false);assert.equal(model.view().groups[0].hiddenUnread,0);
  model.disconnect();assert.equal(model.view().scope,null);assert.equal(model.toggle(scope,"s1"),false);
});
test("malformed counts, duplicate item IDs and capacity fail closed",()=>{
  const {model,set}=fixture();
  for(const sections of [[{...initial.sections[0],items:[{...initial.sections[0].items[0],unread:LIMITS.unread+1}]}],
    [initial.sections[0],{...initial.sections[1],items:[initial.sections[0].items[0]]}],
    Array.from({length:LIMITS.sections+1},(_,i)=>({id:"s"+i,name:"S",items:[]}))]){
    set({...initial,sections});assert.equal(model.refresh(),false);assert.equal(model.view().groups.length,0);
  }
});
test("accepted old revision remains fenced if host later replays it",async()=>{
  const {model,set,requests}=fixture();
  assert.ok(await model.request(scope,itemMove));set(initial);model.refresh();
  assert.equal(model.view().state,"uncertain");assert.equal(await model.request(scope,itemMove),false);
  assert.equal(requests.length,1);
});
test("wrong accepted order never treated as confirmed even if revision advances",async()=>{
  const f=fixture(async request=>{
    f.set({...initial,scope:{...scope,revision:"r2"}});
    return {scope:request.scope,outcome:"accepted",revision:"r2"};
  });
  assert.equal(await f.model.request(scope,itemMove),false);
  assert.match(f.model.view().message,/could not be confirmed/);
  assert.deepEqual(f.model.view().groups[0].items.map(i=>i.id),["i1","i2","i3"]);
});
