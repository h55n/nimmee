import assert from "node:assert/strict";
import test from "node:test";
import{createMessagePresentation,LIMITS}from"./model.ts";
import type{VisibleSnapshot,Host,Envelope,Receipt}from"./model.ts";
const scope={viewer:"v",workspace:"w",thread:"t",revision:"r",snapshot:"s1"};
const row=(id:string,timestamp:string,text:string,edited=false):Envelope=>({id,recoverable:true,message:{author:"Visible author",timestamp,text,edited,delivery:"delivered"}});
const first=row("m1","2024-03-10T04:30:00.000Z","Literal <img src=x>");
const second=row("m2","2024-03-10T07:30:00.000Z","Second",true);
const third=row("m3","2024-03-10T08:30:00.000Z","Third");
const broken={id:"broken",recoverable:true,message:{text:"RAW_SECRET_NOT_DISPLAYED",author:null,timestamp:"bad"}};
const initial:VisibleSnapshot={scope,rows:[first,broken,second,third]};
function fixture(initialValue=initial,callback?:Host["recover"]){
  let current:VisibleSnapshot|null=initialValue;const received:string[]=[];
  const model=createMessagePresentation({current:()=>current,recover:callback??(async req=>{
    received.push(req.messageId);const next="s2";
    current={scope:{...req.scope,snapshot:next},rows:[first,row("broken","2024-03-10T06:30:00.000Z","Recovered"),second,third]};
    return {scope:req.scope,outcome:"accepted",snapshot:next};
  })},"America/New_York");model.refresh();return{model,received,set(next:VisibleSnapshot|null){current=next;}};
}
test("groups explicit local day across DST, preserves supplied order and standalone broken row",()=>{
  const {model}=fixture();const v=model.view();
  assert.deepEqual(v.groups.map(g=>[g.day,g.rows.map(r=>r.key)]),[["2024-03-09",["message:m1"]],[null,["message:broken"]],["2024-03-10",["message:m2","message:m3"]]]);
  const firstRow=v.groups[0].rows[0],last=v.groups[2].rows[0];
  assert.equal(firstRow.kind==="message"&&firstRow.localTime,"23:30:00 GMT-5");
  assert.equal(last.kind==="message"&&last.localTime,"03:30:00 GMT-4");
  assert.equal(last.kind==="message"&&last.edited,true);
  assert.equal(firstRow.kind==="message"&&firstRow.text,"Literal <img src=x>");
  assert.ok(!JSON.stringify(v).includes("RAW_SECRET_NOT_DISPLAYED"));
});
test("explicit zone change regrouped, invalid zone purges view without device fallback",()=>{
  const {model}=fixture();assert.ok(model.setZone("UTC"));
  assert.deepEqual(model.view().groups.map(g=>g.day),["2024-03-10",null,"2024-03-10"]);
  assert.equal(model.setZone("+05:30"),false);assert.equal(model.view().zone,null);assert.deepEqual(model.view().groups,[]);
  assert.equal(model.setZone("Invalid/Zone"),false);assert.equal(model.view().zoneError,true);
  model.setZone("Asia/Kathmandu");assert.equal(model.view().zoneError,false);
});
test("duplicate or invalid envelope IDs never expose payload or recovery",async()=>{
  const {model,received}=fixture({scope,rows:[first,{...first,message:{author:"other",timestamp:"bad",text:"DUPLICATE_SECRET"}},
    {id:"bad/path",recoverable:true,message:{text:"BAD_SECRET"}},second]});
  const v=model.view();assert.deepEqual(v.groups.slice(0,3).map(g=>g.rows[0].kind),["broken","broken","broken"]);
  assert.ok(v.groups.slice(0,3).every(g=>g.rows[0].kind==="broken"&&!g.rows[0].canRetry&&g.rows[0].id===null));
  assert.ok(!JSON.stringify(v).includes("DUPLICATE_SECRET"));assert.ok(!JSON.stringify(v).includes("BAD_SECRET"));
  assert.equal(await model.recover(scope,"m1"),false);assert.deepEqual(received,[]);
});
test("valid surrounding messages survive bounds and one malformed row",()=>{
  const rows=Array.from({length:18},(_,i)=>row("m"+i,"2024-01-01T00:00:00.000Z","x".repeat(LIMITS.text)));
  const {model,set}=fixture({scope,rows});
  const visible=model.view().groups.flatMap(g=>g.rows);
  assert.equal(visible.filter(r=>r.kind==="message").length,16);
  assert.ok(visible.slice(16).every(r=>r.kind==="broken"&&r.reason==="limit"&&!r.canRetry));
  set({scope,rows:Array.from({length:LIMITS.rows+1},(_,i)=>row("overflow"+i,"2024-01-01T00:00:00.000Z","x"))});
  assert.equal(model.refresh(),false);assert.equal(model.view().scope,null);
});
test("malformed timestamp and delivery do not get invented day or status",()=>{
  const bad=row("invalid","2024-02-30T00:00:00.000Z","secret");
  const {model}=fixture({scope,rows:[first,bad,{id:"bad2",recoverable:false,message:{author:"A",timestamp:"2024-01-01T00:00:00.000Z",edited:false,delivery:"fake",text:"hidden"}},second]});
  assert.deepEqual(model.view().groups.map(g=>g.day),["2024-03-09",null,null,"2024-03-10"]);
  assert.ok(!JSON.stringify(model.view()).includes("secret"));assert.ok(!JSON.stringify(model.view()).includes("fake"));
});
test("only current unique recoverable target invokes host and fresh matching snapshot confirms row",async()=>{
  const {model,received}=fixture();
  assert.equal(await model.recover(scope,"m1"),false);
  assert.equal(await model.recover(scope,"hidden"),false);
  assert.equal(await model.recover(scope,"broken"),true);
  assert.deepEqual(received,["broken"]);assert.equal(model.view().scope?.snapshot,"s2");
  assert.equal(model.view().status,"Message restored.");
  assert.ok(model.view().groups.flatMap(g=>g.rows).some(r=>r.kind==="message"&&r.id==="broken"&&r.text==="Recovered"));
  assert.equal(await model.recover(scope,"broken"),false);
});
test("exact viewer/workspace/thread/authorization/snapshot changes reject old callback and purge view",async()=>{
  for(const field of ["viewer","workspace","thread","revision","snapshot"] as const){
    const {model,set,received}=fixture();
    set({scope:{...scope,[field]:"changed"},rows:[third]});
    assert.equal(await model.recover(scope,"broken"),false);assert.deepEqual(received,[]);
    assert.ok(!JSON.stringify(model.view()).includes("First"));assert.equal(model.view().groups.flatMap(g=>g.rows).length,1);
  }
});
test("pending duplicate and revocation fence ignores late recovery reply",async()=>{
  let settle!:(r:Receipt)=>void;let signal:AbortSignal|undefined;
  const {model,set}=fixture(initial,async(_,abort)=>{signal=abort;return new Promise(r=>{settle=r;});});
  const pending=model.recover(scope,"broken");assert.equal(await model.recover(scope,"broken"),false);
  set({scope:{...scope,thread:"other"},rows:[third]});model.refresh();assert.ok(signal?.aborted);
  settle({scope,outcome:"accepted",snapshot:"s2"});assert.equal(await pending,false);
  assert.equal(model.view().scope?.thread,"other");assert.deepEqual(model.view().groups.flatMap(g=>g.rows).map(r=>r.key),["message:m3"]);
});
test("observer revocation immediately before dispatch and offline purge prevent effect",async()=>{
  const {model,received,set}=fixture();model.subscribe(v=>{if(v.status==="Recovering message.")set(null);});
  assert.equal(await model.recover(scope,"broken"),false);assert.deepEqual(received,[]);
  model.disconnect();assert.deepEqual(model.view().groups,[]);assert.equal(await model.recover(scope,"broken"),false);
});
test("wrong or uncertain reply blocks original target; explicit refusal permits manual retry",async()=>{
  const {model}=fixture(initial,async req=>({scope:{...req.scope,snapshot:"wrong"},outcome:"accepted",snapshot:"s2"}));
  assert.equal(await model.recover(scope,"broken"),false);assert.match(model.view().status,/uncertain/);
  model.disconnect();model.refresh();assert.equal(await model.recover(scope,"broken"),false);
  let count=0;const other=fixture(initial,async req=>{count++;return {scope:req.scope,outcome:"refused"};});
  assert.equal(await other.model.recover(scope,"broken"),false);assert.equal(count,1);
  assert.equal(await other.model.recover(scope,"broken"),false);assert.equal(count,2);
});
test("wrong accepted snapshot cannot mark recovery successful",async()=>{
  const f=fixture(initial,async req=>{f.set({scope:{...scope,snapshot:"s2"},rows:[first,broken,second]});return {scope:req.scope,outcome:"accepted",snapshot:"s2"};});
  assert.equal(await f.model.recover(scope,"broken"),false);assert.match(f.model.view().status,/could not be confirmed/);
  assert.equal(f.model.view().groups.flatMap(g=>g.rows).filter(r=>r.kind==="broken").length,1);
});
