import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCommand } from "../../contracts/v1/wire.ts";
import { createMentionPicker, LIMITS } from "./model.ts";

const scope = {viewer:"viewer",workspace:"workspace",thread:"thread",authorizationRevision:"revision-one"};
const roster = [
  {id:"person-one",name:"Asha",detail:"Design",mentionable:true},
  {id:"person-two",name:"Asha",detail:"Engineering",mentionable:true},
  {id:"person-three",name:"Café <literal>",detail:"Research",mentionable:true},
  {id:"person-four",name:"नमस्ते 🧱",detail:"Architecture",mentionable:true},
];
const snapshot = {scope,rosterRevision:"roster-one",members:roster};
function harness() {
  let value: unknown = structuredClone(snapshot);
  const model = createMentionPicker({current:()=>value});
  return {model,set:(next:unknown)=>value=next};
}
const choose = (model:ReturnType<typeof createMentionPicker>,index:number) => model.choose(model.view().version,index);
const project = (model:ReturnType<typeof createMentionPicker>) => model.project(model.view().version);
const search = (model:ReturnType<typeof createMentionPicker>,query:string) => model.setQuery(model.view().version,query);

test("choose an explicit stable identity among duplicate names, retain it after rename and round-trip the existing wire",()=>{
  const {model,set}=harness();
  assert.ok(search(model,"asha"));
  assert.deepEqual(model.view().rows.map(r=>r.detail),["Design","Engineering"]);
  assert.ok(choose(model,1));
  assert.deepEqual(project(model)?.mentions,["person-two"]);
  set({...snapshot,rosterRevision:"roster-two",members:[
    {...roster[0],name:"Asha"},
    {...roster[1],name:"Renamed"},
    ...roster.slice(2),
  ]});
  assert.deepEqual(model.view().selected,[{name:"Renamed",detail:"Engineering",available:true}]);
  const current=project(model);
  assert.ok(current);
  assert.deepEqual(current.mentions,["person-two"]);
  assert.deepEqual(parseCommand(1,"append",{id:"message",parts:[{kind:"text",text:"Synthetic"}],mentions:current.mentions}).mentions,["person-two"]);
  assert.ok(Object.isFrozen(current.mentions));
  assert.ok(Object.isFrozen(current.scope));
});

test("disappeared or denied members block projection without revealing old name or silently rebinding",()=>{
  for(const change of ["absent","denied"]){
    const {model,set}=harness(); assert.ok(choose(model,1));
    const stale=model.view().version;
    const members=change==="absent"?[roster[0]]:[roster[0],{...roster[1],mentionable:false}];
    set({...snapshot,members,rosterRevision:"revoked"});
    assert.equal(model.project(stale),null);
    const view=model.view();
    assert.deepEqual(view.selected,[{available:false}]);
    assert.equal(view.canProject,false);
    assert.equal(project(model),null);
    assert.equal(view.rows.length,1);
    assert.ok(!JSON.stringify(view).includes("Engineering"));
    assert.ok(!JSON.stringify(view).includes("person-two"));
    assert.ok(model.remove(view.version,0));
    assert.deepEqual(project(model)?.mentions,[]);
  }
});

test("every scope/authority transition clears private state and rejects a captured stale action",()=>{
  for(const key of Object.keys(scope) as (keyof typeof scope)[]){
    const {model,set}=harness();
    assert.ok(choose(model,0)); assert.ok(search(model,"Research"));
    const stale=model.view().version;
    set({...snapshot,scope:{...scope,[key]:"changed"},members:[{id:"new",name:"New",detail:"New team",mentionable:true}]});
    assert.equal(model.choose(stale,0),false);
    assert.equal(model.setQuery(stale,"old search"),false);
    assert.equal(model.project(stale),null);
    const view=model.view();
    assert.equal(view.query,""); assert.deepEqual(view.selected,[]);
    if(key==="authorizationRevision"){
      assert.deepEqual(view.rows,[]);assert.equal(view.needsReset,true);assert.equal(project(model),null);
      assert.ok(model.acknowledgeReset(view.version));
    }
    assert.deepEqual(model.view().rows.map(r=>r.name),["New"]);
    assert.ok(!JSON.stringify(view).includes("Research"));
  }
});

test("roster freshness and query changes invalidate actions even without an authority revision change",()=>{
  const {model,set}=harness();
  const old=model.view().version;
  assert.ok(search(model,"café")); assert.equal(model.choose(old,0),false);
  const before=model.view().version;
  set({...snapshot,members:[...roster].reverse()});
  assert.equal(model.choose(before,0),false);
  assert.ok(choose(model,0));
  assert.deepEqual(project(model)?.mentions,["person-three"]);
});

test("bounded NFC multilingual search, ordered unique selection and no matching identity from typed text alone",()=>{
  const {model}=harness();
  assert.ok(search(model,"CAFE\u0301 <literal>"));
  assert.deepEqual(model.view().rows,[{name:roster[2].name,detail:roster[2].detail}]);
  assert.deepEqual(project(model)?.mentions,[]);
  assert.ok(choose(model,0));
  assert.ok(search(model,"नमस्ते"));
  assert.ok(choose(model,0));
  assert.ok(search(model,"café"));
  assert.equal(model.view().rows.length,0);
  assert.equal(choose(model,0),false);
  assert.deepEqual(project(model)?.mentions,["person-three","person-four"]);
  assert.equal(search(model,"x".repeat(LIMITS.query+1)),false);
  assert.equal(search(model,"bad\ud800"),false);
  assert.equal(search(model,"bad\u202e"),false);
});

test("strict snapshot rejects duplicate IDs, ambiguous labels, malformed scope, metadata and oversized rows",()=>{
  const bad=[
    {...snapshot,members:[roster[0],{...roster[0]}]},
    {...snapshot,members:[roster[0],{...roster[1],detail:" design "}]},
    {...snapshot,scope:{...scope,workspace:""}},
    {...snapshot,rosterRevision:"\n"},
    {...snapshot,members:[{...roster[0],id:"\ud800"}]},
    {...snapshot,members:[{...roster[0],name:"x".repeat(LIMITS.name+1)}]},
    {...snapshot,members:[{...roster[0],detail:"\u202ehidden"}]},
    {...snapshot,members:[{...roster[0],mentionable:"yes"}]},
    {...snapshot,members:Array(LIMITS.roster+1).fill(roster[0])},
    {...snapshot,members:[{...roster[0],extra:"unexpected"}]},
    {...snapshot,members:[null]},
  ];
  for(const value of bad){
    const {model,set}=harness(); assert.ok(choose(model,1)); set(value);
    assert.deepEqual(model.view().rows,[]); assert.deepEqual(model.view().selected,[]);
    assert.equal(project(model),null);
  }
});

test("result and selection caps preserve deterministic output with explicit removal",()=>{
  const {model,set}=harness();
  const members=Array.from({length:LIMITS.roster},(_,i)=>({id:"member-"+i,name:"Person "+i,detail:"Team "+i,mentionable:true}));
  set({...snapshot,members});
  assert.equal(model.view().rows.length,LIMITS.results); assert.equal(model.view().matching,members.length);
  for(let i=0;i<LIMITS.selected;i++) assert.ok(choose(model,0));
  assert.equal(choose(model,0),false);
  assert.deepEqual(project(model)?.mentions,members.slice(0,LIMITS.selected).map(x=>x.id));
  assert.ok(model.remove(model.view().version,1));
  assert.ok(choose(model,0));
  assert.equal(project(model)?.mentions.length,LIMITS.selected);
});

test("host exceptions, explicit disconnect, resume and disposal fail closed",()=>{
  let failing=false;
  const model=createMentionPicker({current:()=>{if(failing)throw Error("private failure canary");return snapshot}});
  assert.ok(choose(model,0));
  failing=true;assert.equal(project(model),null);assert.deepEqual(model.view().selected,[]);
  failing=false;assert.equal(project(model),null);assert.ok(model.acknowledgeReset(model.view().version));assert.ok(choose(model,0));model.disconnect();
  assert.equal(project(model),null);assert.deepEqual(model.view().rows,[]);
  model.resume();assert.equal(project(model),null);assert.ok(model.acknowledgeReset(model.view().version));assert.deepEqual(project(model)?.mentions,[]);
  model.dispose();model.resume();assert.equal(project(model),null);
});

test("snapshots and public view copies cannot change selected identities",()=>{
  const value=structuredClone(snapshot); const model=createMentionPicker({current:()=>value});
  const view=model.view(); assert.ok(Object.isFrozen(view.rows));
  assert.ok(Object.isFrozen(view.rows[0])); assert.ok(Object.isFrozen(view.selected));
  assert.ok(choose(model,0));
  value.members[0].name="Changed";
  assert.equal(model.project(view.version),null);
  assert.deepEqual(project(model)?.mentions,["person-one"]);
});

test("revocation that also changes the authority revision cannot silently drop an explicit recipient",()=>{
  const {model,set}=harness();assert.ok(choose(model,1));
  set({...snapshot,scope:{...scope,authorizationRevision:"revoked"},members:[roster[0]]});
  const current=model.view();
  assert.deepEqual(current.selected,[]);assert.deepEqual(current.rows,[]);assert.equal(current.needsReset,true);
  assert.equal(project(model),null);assert.equal(choose(model,0),false);
  assert.ok(model.acknowledgeReset(current.version));assert.deepEqual(project(model)?.mentions,[]);
});

test("a previously unavailable selection stays blocked when the member returns until explicit removal and re-selection",()=>{
  const {model,set}=harness();assert.ok(choose(model,1));
  set({...snapshot,rosterRevision:"absent",members:[roster[0]]});
  assert.equal(project(model),null);
  set({...snapshot,rosterRevision:"restored"});
  assert.deepEqual(model.view().selected,[{available:false}]);assert.equal(project(model),null);
  assert.ok(model.remove(model.view().version,0));assert.ok(search(model,"Engineering"));assert.ok(choose(model,0));
  assert.deepEqual(project(model)?.mentions,["person-two"]);
});
