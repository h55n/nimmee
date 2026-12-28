import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {test} from "node:test";
import type {TestContext} from "node:test";
import {previewFromNoteEditor} from "../../../packages/connectors/src/note-selection.ts";
import type {NoteEditorPort,EditorSelection} from "../../../packages/connectors/src/note-selection.ts";
import {ArtifactIntake, IntakeError} from "../artifact-intake/service.ts";
import {intakeReviewedSelection,NoteAttachmentUnavailable} from "./index.ts";
import type {ReviewedSelection,CurrentSelectionAuthority,SelectionAuthorityRequest} from "./index.ts";

const selected="Selected नमस्ते 😄\r\nsecond line";
const privateCanary="UNSELECTED_TEST_CANARY_DO_NOT_READ";
const hash=(bytes:Uint8Array|string)=>createHash("sha256").update(bytes).digest("hex");
function rangeFor(text:string):EditorSelection{
  const lines=text.split(/\r\n|\n|\r/);
  return {anchor:{line:10,ch:0},head:{line:10+lines.length-1,ch:lines.at(-1)!.length}};
}
function unavailable(error:unknown):boolean{
  return error instanceof NoteAttachmentUnavailable&&error.code==="unavailable"&&error.message==="Selected attachment unavailable"&&!Object.hasOwn(error,"cause");
}
function fixture(t:TestContext,initial=selected){
  const path=join(mkdtempSync(join(tmpdir(),"nimmee-reviewed-selection-")),"private.sqlite");
  let database=new DatabaseSync(path);
  const session=Object.freeze({synthetic:"current-session"});
  let text=initial,rangeReads=0,selectionReads=0,wholeReads=0;
  let rangeOverride:(()=>readonly EditorSelection[])|undefined;
  const editor:NoteEditorPort={
    listSelections(){rangeReads++;return rangeOverride?rangeOverride():[rangeFor(text)];},
    getSelection(){selectionReads++;return text;},
    get getValue():()=>string{wholeReads++;throw new Error(privateCanary);},
  };
  const preview=previewFromNoteEditor({workspaceId:"work-a",agentId:"agent-a",mode:"selection",maxBytes:1_048_576},editor);
  if(preview.status!=="review-required")throw new Error("Fixture preview failed");
  const binding:ReviewedSelection=Object.freeze({workspaceId:"work-a",subjectId:"subject-a",agentId:"agent-a",storeRef:"store-a",
    sessionRef:"session-a",editorRef:"editor-a",authorizationRevision:"auth-a",policyRevision:"policy-a",
    selectionRevision:"selection-a",reviewId:"review-a",reviewDigest:preview.reviewDigest,requestKey:"key-a",maxBytes:1_048_576});
  rangeReads=0;selectionReads=0;
  let approved=true,read=true,write=true,expiresAt=Date.now()+60_000,liveBinding=binding;
  let grantDB:DatabaseSync|undefined,grantEditor:NoteEditorPort|undefined,grantSession:object|undefined;
  let hook:((request:SelectionAuthorityRequest)=>void)|undefined;
  let returnOverride:((request:SelectionAuthorityRequest)=>unknown)|undefined;
  const calls:SelectionAuthorityRequest[]=[];
  function authorize(request:SelectionAuthorityRequest):CurrentSelectionAuthority|null{
    calls.push(request);
    assert.equal(Object.isFrozen(request),true);
    assert.equal(Object.isFrozen(request.binding),true);
    hook?.(request);
    if(returnOverride)return returnOverride(request) as CurrentSelectionAuthority|null;
    if(!approved)return null;
    return {binding:liveBinding,database:grantDB??database,editor:grantEditor??editor,session:grantSession??session,
      approved:true,expiresAt,read,write};
  }
  function tableExists():boolean{return database.prepare("SELECT name FROM main.sqlite_schema WHERE name='artifact_intake_v1'").get()!==undefined;}
  function rows(){return tableExists()?database.prepare("SELECT * FROM main.artifact_intake_v1 ORDER BY id").all():[];}
  function intake(raw=binding){return intakeReviewedSelection(database,editor,session,raw,authorize);}
  t.after(()=>{if(database.isOpen)database.close();});
  return {path,session,editor,binding,calls,authorize,intake,rows,tableExists,get database(){return database;},
    reads:()=>({rangeReads,selectionReads,wholeReads}),setText(value:string){text=value;},
    overrideRange(value:typeof rangeOverride){rangeOverride=value;},
    setBinding(value:ReviewedSelection){liveBinding=value;},setApproved(value:boolean){approved=value;},
    setRead(value:boolean){read=value;},setWrite(value:boolean){write=value;},setExpiry(value:number){expiresAt=value;},
    setDB(value:DatabaseSync|undefined){grantDB=value;},setEditor(value:NoteEditorPort|undefined){grantEditor=value;},
    setSession(value:object|undefined){grantSession=value;},setHook(value:typeof hook){hook=value;},
    setOverride(value:typeof returnOverride){returnOverride=value;},
    reopen(){database.close();database=new DatabaseSync(path);},
  };
}

test("actual selection is exact private ready text/plain after SQLite restart and explicit identical review replay",async t=>{
  const f=fixture(t),bytes=Buffer.from(selected,"utf8");
  const result=await f.intake();
  assert.deepEqual(result,{id:result.id,length:bytes.length,digest:hash(bytes),contentType:"text/plain",state:"ready"});
  assert.equal(Object.isFrozen(result),true);
  assert.equal(JSON.stringify(result).includes("Selected"),false);
  assert.equal(JSON.stringify(result).includes(privateCanary),false);
  assert.equal(f.reads().wholeReads,0);
  assert.equal(f.rows().length,1);
  const row=f.rows()[0];
  assert.equal(row.workspace_id,"work-a");assert.equal(row.subject_id,"subject-a");assert.equal(row.request_key,"key-a");
  assert.equal(row.state,"ready");assert.equal(row.digest,result.digest);
  assert.deepEqual(Buffer.from(row.content as Uint8Array),bytes);
  assert.equal(Buffer.from(row.content as Uint8Array).includes(privateCanary),false);
  assert.equal(f.calls.filter(x=>x.phase==="reserve"&&x.observation==="before-selection").length,2);
  assert.equal(f.calls.filter(x=>x.phase==="stage"&&x.observation==="before-selection").length,2);
  assert.equal(f.calls.filter(x=>x.phase==="complete"&&x.observation==="before-selection").length,2);
  assert.equal(f.calls.filter(x=>x.phase==="read"&&x.observation==="before-selection").length,1);
  f.reopen();
  assert.deepEqual(await f.intake(),result);
  assert.deepEqual(f.rows(),[row]);
  assert.equal(f.reads().wholeReads,0);
});

test("no selected read or storage initialization before explicit current approved authority",async t=>{
  const f=fixture(t);
  f.setApproved(false);
  await assert.rejects(f.intake(),unavailable);
  assert.deepEqual(f.reads(),{rangeReads:0,selectionReads:0,wholeReads:0});
  assert.equal(f.tableExists(),false);
  f.setApproved(true);f.setRead(false);
  await assert.rejects(f.intake(),unavailable);
  assert.equal(f.tableExists(),false);assert.equal(f.reads().selectionReads,0);
  f.setRead(true);f.setWrite(false);
  await assert.rejects(f.intake(),unavailable);assert.equal(f.tableExists(),false);
  f.setWrite(true);f.setExpiry(Date.now()-1);
  await assert.rejects(f.intake(),unavailable);assert.equal(f.tableExists(),false);
  f.setExpiry(Date.now()+60_000);
  assert.equal((await f.intake()).state,"ready");
});

test("foreign or stale binding and exact borrowed handle or session mismatch fail before capture",async t=>{
  const f=fixture(t);
  for(const key of ["workspaceId","subjectId","agentId","storeRef","sessionRef","editorRef","authorizationRevision","policyRevision","selectionRevision","reviewId","requestKey"] as const){
    await assert.rejects(f.intake({...f.binding,[key]:"foreign"}),unavailable);
  }
  await assert.rejects(f.intake({...f.binding,reviewDigest:"0".repeat(64)}),unavailable);
  const other=new DatabaseSync(join(mkdtempSync(join(tmpdir(),"nimmee-reviewed-other-")),"other.sqlite"));
  try{
    f.setDB(other);await assert.rejects(f.intake(),unavailable);
    f.setDB(undefined);f.setEditor({listSelections:()=>[],getSelection:()=>privateCanary,getValue:()=>privateCanary});
    await assert.rejects(f.intake(),unavailable);f.setEditor(undefined);
    f.setSession({synthetic:"current-session"});await assert.rejects(f.intake(),unavailable);f.setSession(undefined);
    assert.equal(other.prepare("SELECT count(*) AS n FROM sqlite_schema").get()?.n,0);
  }finally{other.close();}
  assert.equal(f.tableExists(),false);assert.deepEqual(f.reads(),{rangeReads:0,selectionReads:0,wholeReads:0});
});

test("fresh selection digest and exact range drift rejected before any persistence",async t=>{
  const f=fixture(t);
  f.setText(selected.replace("Selected","Modified"));
  await assert.rejects(f.intake(),unavailable);assert.equal(f.tableExists(),false);
  f.setText(selected);
  let observations=0;
  f.overrideRange(()=>{const range=rangeFor(selected);return ++observations%2===0?[{anchor:{line:range.anchor.line,ch:1},head:range.head}]:[range];});
  await assert.rejects(f.intake(),unavailable);assert.equal(f.tableExists(),false);
  f.overrideRange(undefined);
  const reduced={...f.binding,maxBytes:2};f.setBinding(reduced);
  await assert.rejects(f.intake(reduced),unavailable);assert.equal(f.tableExists(),false);
  assert.equal(f.reads().wholeReads,0);
});

test("selection C1 controls accepted by preview are rejected before reserve by intake content policy",async t=>{
  const f=fixture(t,"synthetic\u0085control");
  await assert.rejects(f.intake(),unavailable);
  assert.equal(f.tableExists(),false);assert.equal(f.reads().wholeReads,0);
});

test("authorization revoked during first selected read cannot initialize persistence",async t=>{
  const f=fixture(t);
  f.setHook(request=>{if(request.phase==="before-reserve"&&request.observation==="after-selection")f.setApproved(false);});
  await assert.rejects(f.intake(),unavailable);
  assert.equal(f.reads().selectionReads,1);assert.equal(f.tableExists(),false);
});

test("an extended later host expiry cannot extend the originally verified action lifetime",async t=>{
  const f=fixture(t),original=Date.now;
  let time=10_000;f.setExpiry(10_001);
  Date.now=()=>time;
  f.setHook(request=>{
    if(request.phase==="before-reserve"&&request.observation==="after-selection"){
      time=10_002;f.setExpiry(20_000);
    }
  });
  try{await assert.rejects(f.intake(),unavailable);assert.equal(f.tableExists(),false);}
  finally{Date.now=original;}
});

test("existing async stage commit independently rejects mid-stream revocation and preserves inert reserve",async t=>{
  const f=fixture(t);
  let scheduled=false;
  f.setHook(request=>{
    if(!scheduled&&request.phase==="stage"&&request.observation==="after-selection"){
      scheduled=true;queueMicrotask(()=>f.setApproved(false));
    }
  });
  await assert.rejects(f.intake(),unavailable);
  assert.equal(scheduled,true);assert.equal(f.rows().length,1);
  assert.equal(f.rows()[0].state,"reserved");assert.equal(f.rows()[0].content,null);
  const id=f.rows()[0].id;
  f.setHook(undefined);f.reopen();f.setApproved(true);
  const replay=await f.intake();assert.equal(replay.id,id);assert.equal(f.rows().length,1);
  assert.deepEqual(Buffer.from(f.rows()[0].content as Uint8Array),Buffer.from(selected));
});

test("mid-stream changed selected text and expired authority each block real stage commit",async t=>{
  for(const change of ["selection","expiry"]){
    const f=fixture(t);let scheduled=false;
    f.setHook(request=>{
      if(!scheduled&&request.phase==="stage"&&request.observation==="after-selection"){
        scheduled=true;queueMicrotask(()=>change==="selection"?f.setText(selected.replace("Selected","Modified")):f.setExpiry(Date.now()-1));
      }
    });
    await assert.rejects(f.intake(),unavailable);
    assert.equal(f.rows().length,1);assert.equal(f.rows()[0].state,"reserved");assert.equal(f.rows()[0].content,null);
    assert.equal(f.reads().wholeReads,0);
  }
});

test("fresh authority after selected capture at actual stage transaction rejects changed review",async t=>{
  const f=fixture(t);let afterCaptures=0;
  f.setHook(request=>{
    if(request.phase==="stage"&&request.observation==="after-selection"&&++afterCaptures===2)f.setBinding({...f.binding,reviewId:"review-changed"});
  });
  await assert.rejects(f.intake(),unavailable);
  assert.equal(afterCaptures,2);assert.equal(f.rows().length,1);assert.equal(f.rows()[0].state,"reserved");assert.equal(f.rows()[0].content,null);
});

test("stage and completion freshness preserve quarantine if authority or review changes",async t=>{
  for(const change of ["before-complete","in-transaction"]){
    const f=fixture(t);let completedChecks=0;
    f.setHook(request=>{
      if(change==="before-complete"&&request.phase==="before-complete")f.setBinding({...f.binding,reviewId:"changed-review"});
      if(change==="in-transaction"&&request.phase==="complete"&&request.observation==="before-selection"&&++completedChecks===2)f.setApproved(false);
    });
    await assert.rejects(f.intake(),unavailable);
    const row=f.rows()[0];assert.equal(f.rows().length,1);assert.equal(row.state,"quarantined");
    assert.deepEqual(Buffer.from(row.content as Uint8Array),Buffer.from(selected));
    f.setBinding(f.binding);f.setApproved(true);f.setHook(undefined);f.reopen();
    assert.equal((await f.intake()).id,row.id);assert.equal(f.rows().length,1);
  }
});

test("same request key cannot bind a changed independently approved review, editor or selection revision",async t=>{
  const f=fixture(t),first=await f.intake(),rows=f.rows();
  for(const change of [{reviewId:"review-b"},{authorizationRevision:"auth-b"},{policyRevision:"policy-b"},{selectionRevision:"selection-b"},
    {sessionRef:"session-b"},{editorRef:"editor-b"},{storeRef:"store-b"},{maxBytes:1_048_575}]){
    const next={...f.binding,...change};f.setBinding(next);
    await assert.rejects(f.intake(next),unavailable);assert.deepEqual(f.rows(),rows);
  }
  f.setText(selected.replace("Selected","Modified"));
  const changed=previewFromNoteEditor({workspaceId:f.binding.workspaceId,agentId:f.binding.agentId,mode:"selection",maxBytes:f.binding.maxBytes},f.editor);
  assert.equal(changed.status,"review-required");if(changed.status!=="review-required")throw new Error("Fixture review failed");
  const changedReview={...f.binding,reviewId:"review-changed",reviewDigest:changed.reviewDigest};f.setBinding(changedReview);
  await assert.rejects(f.intake(changedReview),unavailable);assert.deepEqual(f.rows(),rows);
  f.setText(selected);
  const next={...f.binding,reviewId:"review-b",requestKey:"key-b"};f.setBinding(next);
  assert.notEqual((await f.intake(next)).id,first.id);assert.equal(f.rows().length,2);
});

test("ready read and final disclosure deny revocation; committed ready bytes remain exact for approved retry",async t=>{
  for(const phase of ["read","before-disclosure"]){
    const f=fixture(t);
    f.setHook(request=>{if(request.phase===phase)f.setApproved(false);});
    await assert.rejects(f.intake(),unavailable);
    const row=f.rows()[0];assert.equal(f.rows().length,1);assert.equal(row.state,"ready");
    assert.deepEqual(Buffer.from(row.content as Uint8Array),Buffer.from(selected));
    f.setApproved(true);f.setHook(undefined);f.reopen();
    assert.equal((await f.intake()).id,row.id);assert.deepEqual(f.rows(),[row]);
  }
});

test("revocation after the final selected capture denies disclosure and leaves ready bytes intact",async t=>{
  const f=fixture(t);
  f.setHook(request=>{if(request.phase==="before-disclosure"&&request.observation==="after-selection")f.setApproved(false);});
  await assert.rejects(f.intake(),unavailable);
  assert.equal(f.rows().length,1);assert.equal(f.rows()[0].state,"ready");
  assert.deepEqual(Buffer.from(f.rows()[0].content as Uint8Array),Buffer.from(selected));
});

test("actual ready read refuses stored content drift without exposing data or creating another row",async t=>{
  const f=fixture(t);let corrupted=false;
  f.setHook(request=>{
    if(!corrupted&&request.phase==="read"&&request.observation==="before-selection"){
      corrupted=true;
      const row=f.rows()[0],wrong=Buffer.from(row.content as Uint8Array);wrong[0]^=1;
      f.database.prepare("UPDATE main.artifact_intake_v1 SET content=? WHERE id=?").run(wrong,row.id as string);
    }
  });
  await assert.rejects(f.intake(),unavailable);
  assert.equal(corrupted,true);assert.equal(f.rows().length,1);
  assert.equal(f.rows()[0].state,"ready");assert.notEqual(hash(f.rows()[0].content as Uint8Array),f.rows()[0].digest);
});

test("only private per-action token reaches the existing resolver, never the ordinary host session",async t=>{
  const f=fixture(t);
  const original=ArtifactIntake.prototype.reserve;
  let observed=false;
  ArtifactIntake.prototype.reserve=function(token,input){
    assert.notEqual(token,f.session);assert.equal(typeof token,"object");
    assert.throws(()=>original.call(this,f.session,input),error=>error instanceof IntakeError&&error.code==="unauthorized");
    observed=true;return original.call(this,token,input);
  };
  try{assert.equal((await f.intake()).state,"ready");assert.equal(observed,true);}
  finally{ArtifactIntake.prototype.reserve=original;}
});

test("malformed and accessor or proxy authority proofs fail opaque without reads or writes",async t=>{
  const f=fixture(t);
  let traps=0;
  const poison=new Proxy({...f.binding},{ownKeys(){traps++;throw new Error(privateCanary);}});
  const accessor={...f.binding,get requestKey():string{traps++;throw new Error(privateCanary);}};
  for(const binding of [poison,accessor,{...f.binding,wholeNote:privateCanary},{...f.binding,maxBytes:0},{...f.binding,requestKey:"key-a\n"}]){
    await assert.rejects(f.intake(binding),unavailable);
  }
  assert.equal(f.calls.length,0);assert.equal(traps,0);
  const proof={binding:f.binding,database:f.database,editor:f.editor,session:f.session,approved:true,expiresAt:Date.now()+60_000,read:true,write:true};
  for(const value of [
    true,null,{...proof,read:1},{...proof,approved:false},{...proof,expiresAt:NaN},{...proof,extra:privateCanary},
    {...proof,get binding(){traps++;throw new Error(privateCanary);}},
    new Proxy(proof,{ownKeys(){traps++;throw new Error(privateCanary);}}),
  ]){
    f.setOverride(()=>value);
    await assert.rejects(f.intake(),unavailable);
  }
  f.setOverride(()=>{throw new Error(privateCanary);});
  await assert.rejects(f.intake(),unavailable);
  assert.equal(traps,0);assert.equal(f.tableExists(),false);assert.equal(f.reads().selectionReads,0);
});
