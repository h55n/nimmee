import assert from "node:assert/strict";
import test from "node:test";
import { createQuestionCard, LIMITS } from "./model.ts";
import type { Question, Host, Answer, Receipt } from "./model.ts";
const scope={viewer:"v",workspace:"w",thread:"t",question:"q",version:"1",revision:"r1"};
const options=[{id:"a",label:"First",recommended:true},{id:"b",label:"Second <literal>",recommended:false},{id:"c",label:"Other",recommended:false}];
const single:Question={scope,prompt:"Choose",notesAllowed:true,spec:{kind:"single",options},status:"open",available:true,reason:"",resolvedBy:null};
const multiple:Question={...single,spec:{kind:"multiple",options,min:1,max:2}};
const free:Question={...single,spec:{kind:"text",maxLength:100}};
function fixture(initial:Question=single,answer?:Host["answer"]){
  let current:Question|null=initial;
  const requests:Answer[]=[];
  const model=createQuestionCard({current:()=>current,answer:answer??(async req=>{requests.push(req.answer);return {scope:req.scope,outcome:"accepted",resolvedBy:"Fixture reviewer"};})});
  model.refresh();
  return {model,requests,set(next:Question|null){current=next;}};
}
test("recommended choice is not preselected; exact single answer and optional notes only",async()=>{
  const {model,requests}=fixture();
  assert.equal(model.view().canSubmit,false);assert.deepEqual(model.view().draft.choices,[]);
  assert.equal(model.choose("hidden",true),false);
  model.choose("a",true);model.choose("b",true);model.setNotes("Optional detail");
  assert.equal(await model.submit(),true);
  assert.deepEqual(requests,[{kind:"single",optionId:"b",notes:"Optional detail"}]);
  assert.equal(model.view().state,"resolved");assert.equal(model.view().resolvedBy,"Fixture reviewer");
  assert.equal(await model.submit(),false);
});
test("multiple count enforced with deterministic option order",async()=>{
  const {model,requests}=fixture(multiple);
  assert.equal(await model.submit(),false);
  model.choose("c",true);model.choose("a",true);model.choose("b",true);
  assert.equal(model.view().validation,"Select at most 2 options.");assert.equal(await model.submit(),false);
  model.choose("b",false);assert.equal(await model.submit(),true);
  assert.deepEqual(requests,[{kind:"multiple",optionIds:["a","c"]}]);
});
test("free text bounded, multiline literal answer, optional notes disabled",async()=>{
  const {model,requests}=fixture({...free,notesAllowed:false});
  assert.equal(model.setText("x".repeat(101)),false);assert.equal(model.setNotes("no"),false);
  assert.equal(model.choose("a",true),false);
  model.setText("  ");assert.equal(model.view().canSubmit,false);
  model.setText("Answer <literal>\nनमस्ते");
  assert.equal(await model.submit(),true);
  assert.deepEqual(requests,[{kind:"text",text:"Answer <literal>\nनमस्ते"}]);
});
test("all six exact scope fields reject stale submit and purge old answer",async()=>{
  for(const field of ["viewer","workspace","thread","question","version","revision"] as const){
    const {model,requests,set}=fixture();model.choose("a",true);model.setNotes("old");
    set({...single,scope:{...scope,[field]:"new"}});
    assert.equal(await model.submit(),false);assert.deepEqual(model.view().draft.choices,[]);assert.equal(model.view().draft.notes,"");
    assert.deepEqual(requests,[]);
  }
});
test("same-version content mutation or offline availability cannot dispatch",async()=>{
  const {model,requests,set}=fixture();model.choose("a",true);
  set({...single,prompt:"Changed question"});
  assert.equal(await model.submit(),false);assert.deepEqual(requests,[]);
  model.choose("a",true);set({...single,prompt:"Changed question",available:false,reason:"Offline"});
  assert.equal(await model.submit(),false);assert.equal(model.view().canSubmit,false);
});
test("scope changes during pending abort late receipt; exact prior target remains fenced",async()=>{
  let settle!:(r:Receipt)=>void;let abort:AbortSignal|undefined;
  const {model,set}=fixture(single,async(_,signal)=>{abort=signal;return new Promise(r=>{settle=r;});});
  model.choose("a",true);const pending=model.submit();assert.equal(await model.submit(),false);
  set({...single,scope:{...scope,question:"different"}});model.refresh();model.choose("b",true);
  assert.ok(abort?.aborted);settle({scope,outcome:"accepted",resolvedBy:"Old responder"});
  assert.equal(await pending,false);assert.equal(model.view().question?.scope.question,"different");
  assert.deepEqual(model.view().draft.choices,["b"]);
  set(single);model.refresh();assert.equal(model.view().state,"uncertain");assert.equal(await model.submit(),false);
});
test("observer revocation before dispatch prevents effect",async()=>{
  const {model,requests,set}=fixture();model.choose("a",true);
  model.subscribe(v=>{if(v.state==="pending")set(null);});
  assert.equal(await model.submit(),false);assert.equal(model.view().question,null);assert.deepEqual(requests,[]);
});
test("failed or malformed receipt blocks reanswer even after reconnect/revision refresh",async()=>{
  const {model,set}=fixture(single,async req=>({scope:{...req.scope,version:"wrong"},outcome:"accepted",resolvedBy:"Wrong"}));
  model.choose("a",true);assert.equal(await model.submit(),false);assert.equal(model.view().state,"uncertain");
  model.disconnect();assert.equal(model.view().question,null);assert.equal(model.choose("b",true),false);
  set({...single,scope:{...scope,revision:"r2"}});model.refresh();
  assert.equal(model.view().state,"uncertain");assert.equal(await model.submit(),false);
  set({...single,status:"resolved",available:false,reason:"",resolvedBy:"Another reviewer"});model.refresh();
  assert.equal(model.view().state,"resolved");assert.equal(model.view().resolvedBy,"Another reviewer");
});
test("explicit scoped refusal retains draft, safe manual retry only",async()=>{
  let calls=0;
  const {model}=fixture(single,async req=>{calls++;return calls===1?{scope:req.scope,outcome:"refused"}:{scope:req.scope,outcome:"accepted",resolvedBy:"Reviewer"};});
  model.choose("b",true);assert.equal(await model.submit(),false);assert.equal(model.view().state,"refused");
  assert.equal(calls,1);assert.deepEqual(model.view().draft.choices,["b"]);assert.equal(await model.submit(),true);assert.equal(calls,2);
});
test("malformed questions fail closed; duplicate IDs, limits and secret-like unsupported variants",()=>{
  const {model,set}=fixture();
  for(const spec of [{kind:"single",options:[options[0],options[0]]},{kind:"multiple",options,min:3,max:2},
    {kind:"text",maxLength:LIMITS.text+1},{kind:"secret",maxLength:100}] as unknown as Question["spec"][]){
    set({...single,spec});assert.equal(model.refresh(),false);assert.equal(model.view().question,null);
  }
  set({...single,status:"resolved",available:true,resolvedBy:"Someone"});assert.equal(model.refresh(),false);
  model.dispose();assert.equal(model.refresh(),false);
});
test("acknowledged target cannot be submitted twice after host replays stale open state",async()=>{
  const {model,set,requests}=fixture();model.choose("a",true);assert.equal(await model.submit(),true);
  model.disconnect();set({...single,scope:{...scope,revision:"fresh"}});model.refresh();
  assert.equal(model.view().state,"uncertain");assert.equal(model.choose("b",true),false);
  assert.equal(await model.submit(),false);assert.equal(requests.length,1);
});
test("bounded attempt ledger blocks additions rather than evicting unresolved IDs",async()=>{
  const {model,set,requests}=fixture();
  for(let i=0;i<LIMITS.attempts;i++){
    set({...single,scope:{...scope,question:"q"+i}});model.refresh();model.choose("a",true);
    assert.equal(await model.submit(),true);
  }
  set({...single,scope:{...scope,question:"overflow"}});model.refresh();model.choose("a",true);
  assert.match(model.view().validation,/answer limit/); assert.equal(await model.submit(),false);
  assert.equal(requests.length,LIMITS.attempts);
});
