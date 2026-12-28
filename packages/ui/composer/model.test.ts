import assert from "node:assert/strict";
import test from "node:test";
import { createComposer, handleSendKey, indentLists, MAX_DRAFT } from "./model.ts";
import type { Context, Host, SendMode } from "./model.ts";

const ctx = {scope: {viewer:"v",workspace:"w",thread:"t",revision:"r1"},available:true,reason:""};
const key = {key:"Enter",shift:false,ctrl:false,meta:false,alt:false,composing:false,repeat:false,mac:false};
const input = (text:string,start=text.length,end=start) => ({text,selection:{start,end}});
function fixture(submit?: Host["submit"]) {
  let current: Context|null = ctx;
  const received:string[] = [];
  const model=createComposer({current:()=>current,submit:submit??(async req=>{received.push(req.text);return "accepted";})});
  model.refresh();
  return {model,received,change(next:Context|null){current=next;}};
}
test("default and alternate send keys preserve native multiline and platform modifier",()=>{
  assert.equal(handleSendKey("enter",key),"submit");
  assert.equal(handleSendKey("mod-enter",key),"native");
  for(const mode of ["enter","mod-enter"] as const){
    assert.equal(handleSendKey(mode,{...key,ctrl:true}),"submit");
    assert.equal(handleSendKey(mode,{...key,mac:true,meta:true}),"submit");
    assert.equal(handleSendKey(mode,{...key,composing:true,ctrl:true}),"native");
    assert.equal(handleSendKey(mode,{...key,shift:true,ctrl:true}),"native");
    assert.equal(handleSendKey(mode,{...key,ctrl:true,repeat:true}),"ignore");
    assert.equal(handleSendKey(mode,{...key,meta:true}),"native");
  }
  assert.equal(handleSendKey("enter",{...key,repeat:true}),"ignore");
});
test("indent and outdent selected list lines, preserve blank and prose lines, selection boundaries",()=>{
  const original="- first\n  2. second\nplain\n- untouched";
  const selection=input(original,0,original.indexOf("- untouched"));
  const nested=indentLists(selection,1)!;
  assert.equal(nested.text,"  - first\n    2. second\nplain\n- untouched");
  assert.equal(nested.selection.end,nested.text.indexOf("- untouched"));
  const restored=indentLists(nested,-1)!;
  assert.equal(restored.text,original);
  assert.equal(restored.selection.end,selection.selection.end);
  assert.equal(indentLists(input("  * list",1),-1)?.selection.start,0);
  assert.equal(indentLists(input("first\n- second",6,6),1)?.text,"first\n  - second");
});
test("bounds and malformed selections cannot mutate text",()=>{
  const {model}=fixture();
  assert.equal(model.setDraft(input("x".repeat(MAX_DRAFT+1))),false);
  assert.equal(model.setDraft(input("x",2)),false);
  assert.equal(model.setDraft(input("\u0000")),false);
  assert.equal(indentLists(input("- "+"x".repeat(MAX_DRAFT-2)),1),null);
  assert.equal(model.setMode("unknown" as SendMode),false);
  assert.equal(model.view().draft.text,"");
});
test("same-scope availability loss retains draft, fresh authority required before explicit send",async()=>{
  const {model,received,change}=fixture();
  model.setDraft(input("line 1\nline 2"));
  change({...ctx,available:false,reason:"Provider unavailable"});
  assert.equal(await model.submit(),false);
  assert.equal(model.view().draft.text,"line 1\nline 2");
  assert.deepEqual(received,[]);
  change(ctx); model.refresh();
  assert.equal(await model.submit(),true);
  assert.deepEqual(received,["line 1\nline 2"]);
  assert.equal(model.view().draft.text,"");
});
test("viewer, workspace, thread and authorization revision changes clear the former draft",async()=>{
  for(const field of ["viewer","workspace","thread","revision"] as const){
    const {model,change,received}=fixture(); model.setDraft(input("private draft"));
    change({...ctx,scope:{...ctx.scope,[field]:"new"}});
    assert.equal(await model.submit(),false);
    assert.equal(model.view().draft.text,"");
    assert.deepEqual(received,[]);
  }
});
test("pending fence and scope abort reject duplicate submission and drop late completion",async()=>{
  let resolve!: (v:"accepted"|"refused")=>void;
  let signal:AbortSignal|undefined;
  const {model,change}=fixture(async(_,abort)=>{signal=abort;return new Promise(r=>{resolve=r;});});
  model.setDraft(input("first"));
  const pending=model.submit();
  assert.equal(await model.submit(),false);
  assert.equal(model.setDraft(input("duplicate")),false);
  change({...ctx,scope:{...ctx.scope,thread:"other"}}); model.refresh();
  assert.ok(signal?.aborted); assert.equal(model.view().draft.text,"");
  model.setDraft(input("second")); resolve("accepted");
  assert.equal(await pending,false);
  assert.equal(model.view().draft.text,"second");
});
test("observer-induced revocation immediately before dispatcher is fenced",async()=>{
  const {model,received,change}=fixture();
  model.setDraft(input("not submitted"));
  model.subscribe(v=>{if(v.state==="pending")change(null);});
  assert.equal(await model.submit(),false);
  assert.deepEqual(received,[]); assert.equal(model.view().scope,null);
});
test("refused keeps text; uncertain is fail-closed, cannot retry on unchanged scope",async()=>{
  let calls=0;
  const {model,change}=fixture(async()=>{calls++;if(calls===1)return "refused";throw Error("private payload");});
  model.setDraft(input("draft"));
  assert.equal(await model.submit(),false); assert.equal(model.view().state,"refused"); assert.equal(model.view().draft.text,"draft");
  assert.equal(await model.submit(),false); assert.equal(model.view().state,"uncertain");
  model.refresh();
  assert.equal(await model.submit(),false); assert.equal(calls,2);
  assert.equal(model.view().draft.text,"draft");
  assert.equal(model.setDraft(input("changed")),false);
  change({...ctx,scope:{...ctx.scope,revision:"fresh"}}); model.refresh();
  assert.equal(model.view().draft.text,""); assert.equal(model.view().state,"idle");
});
test("disconnect requires explicit fresh host refresh and purges old scope",()=>{
  const {model}=fixture();
  model.setDraft(input("draft"));
  model.disconnect();
  assert.equal(model.setDraft(input("stale")),false);
  assert.equal(model.view().draft.text,"");
  model.refresh(); assert.equal(model.setDraft(input("fresh")),true);
  model.dispose(); assert.equal(model.view().scope,null);
});
