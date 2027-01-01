import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createInterface} from "node:readline";
import {readFileSync,mkdtempSync,existsSync,writeFileSync,readdirSync,copyFileSync,chmodSync,statSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {DatabaseSync} from "node:sqlite";
import {setTimeout as wait} from "node:timers/promises";
import {digest,intentDigest,type NoteIntent} from "../src/fake-provider.ts";

const entry=fileURLToPath(new URL("./cli.ts",import.meta.url));
const crash=fileURLToPath(new URL("./crash-fixture.ts",import.meta.url));
const beforeDelivery=fileURLToPath(new URL("./dispatch-crash-fixture.ts",import.meta.url));
import {createPrivateTestRoot,createUntrustedTestSidecar} from "./private-test-root.ts";
const parent=process.env.NIMMEE_CONSOLE_TEST_ROOT??tmpdir();
const root=process.platform==="win32"?createPrivateTestRoot(parent):parent;
const fresh=()=>mkdtempSync(join(root,"nimmee-console-test-"));
type Result={runId:string;state:string;version:string;effect:string;journalReceipt:string|null;providerReceipt:string|null;providerNotes:number};
type Review={type:"review";messageId:string;appendRequestId:string;scope:{workspace:string;owner:string;conversation:string;agent:string};runId:string;reviewVersion:string;
  approvalId:string;expiresAt:string;proof:string;decisionRequestId:string;current:Result;
  effect:{id:string;intentDigest:string;grantRevision:string;policyRevision:string;intent:NoteIntent}};
type Rows={input:{type:"input"};created:{type:"created";messageId:string;appendRequestId:string;runId:string};review:Review;
  result:Result&{type:"result"};closed:{type:"closed";state:string};error:{type:"error";code:string}};
type RecordRow=Record<string,unknown>;

function child(t:TestContext,cwd:string,args:string[],script=entry){
  const processChild=spawn(process.execPath,[script,...args],{cwd,stdio:["pipe","pipe","pipe"],env:{PATH:process.env.PATH??"",...(process.platform==="win32"?{SystemRoot:process.env.SystemRoot??"C:\\Windows"}:{})}});
  const rows:RecordRow[]=[],raw:string[]=[],errors:unknown[]=[];
  let exited=false;
  processChild.stdin.on("error",()=>{});
  processChild.stderr.resume();
  const reader=createInterface({input:processChild.stdout,crlfDelay:Infinity});
  reader.on("line",line=>{raw.push(line);try{rows.push(JSON.parse(line));}catch(error){errors.push(error);}});
  const done=new Promise<{code:number|null;signal:NodeJS.Signals|null}>(resolve=>processChild.once("close",(code,signal)=>{exited=true;resolve({code,signal});}));
  t.after(async()=>{if(!exited)processChild.kill();await done;reader.close();assert.deepEqual(errors,[]);});
  async function see<K extends keyof Rows>(type:K):Promise<Rows[K]>{
    const deadline=performance.now()+15000;
    for(;;){
      const found=rows.find(row=>row.type===type);
      if(found)return found as unknown as Rows[K];
      if(exited||performance.now()>deadline)throw Error("Missing synthetic console message "+type+"; types: "+rows.map(r=>String(r.type==="error"?r.code:r.type)).join(","));
      await wait(12);
    }
  }
  return {processChild,rows,raw,errors,done,see,write:(data:string|Buffer)=>processChild.stdin.write(data),
    end:(data?:string|Buffer)=>processChild.stdin.end(data)};
}
function notes(dir:string){
  const db=new DatabaseSync(join(dir,"fixture.sqlite"),{readOnly:true,timeout:3000});
  try{return db.prepare("SELECT effect_key,digest,target,text,receipt FROM notes ORDER BY effect_key").all();}
  finally{db.close();}
}
function runState(dir:string,run:string){
  const db=new DatabaseSync(join(dir,"journal.sqlite"),{readOnly:true,timeout:3000});
  try{return db.prepare("SELECT state,version,approval,effect,provider_receipt FROM run WHERE id=?").get(run);}
  finally{db.close();}
}
async function opened(t:TestContext,dir:string,text="Synthetic note",script=entry){
  const c=child(t,dir,["new"],script);await c.see("input");c.write(text+"\n");
  const review=await c.see("review");assert.equal(notes(dir).length,0);
  assert.equal(runState(dir,review.runId)?.state,"waiting");
  return {c,review};
}
function allow(review:Review){return "approve_once "+review.proof+"\n";}
function deny(review:Review){return "deny "+review.proof+"\n";}

test("actual operator approval binds the exact visible proof, then stable replay returns one independent receipt",async t=>{
  const dir=fresh(),text="Café 🧱 नमस्ते <literal> \u001b[31m \u009b1m \u202e \u0000 inside\rword";
  const {c,review}=await opened(t,dir,text);
  const created=await c.see("created");
  assert.equal(review.effect.intent.payload.text,text);
  assert.equal(review.effect.intent.preconditions.resourceId,created.messageId);
  assert.equal(review.effect.intentDigest,intentDigest(review.effect.intent));
  assert.equal(review.proof,digest([review.scope.workspace,review.scope.owner,review.scope.conversation,review.scope.agent,created.messageId,created.appendRequestId,review.runId,review.reviewVersion,review.approvalId,review.expiresAt,review.effect.id,review.effect.intentDigest,review.effect.grantRevision,review.effect.policyRevision]));
  assert.equal(review.decisionRequestId,"review-"+review.proof);
  const raw=c.raw.find(x=>JSON.parse(x).type==="review")!;
  assert.ok(raw.includes("\\u001b"));assert.ok(raw.includes("\\u009b"));assert.ok(raw.includes("\\u202e"));
  assert.doesNotMatch(raw,/[\u0000-\u001f\u007f-\u009f\u202e]/u);
  c.end(allow(review));const result=await c.see("result");assert.equal((await c.done).code,0);
  assert.equal(result.state,"succeeded");assert.equal(result.providerNotes,1);
  const actual=notes(dir);assert.equal(actual.length,1);
  assert.equal(actual[0].text,text);assert.equal(actual[0].effect_key,review.effect.id);assert.equal(actual[0].digest,review.effect.intentDigest);
  assert.equal(result.journalReceipt,actual[0].receipt);assert.equal(result.providerReceipt,actual[0].receipt);
  const replay=child(t,dir,["resume",review.runId]);const again=await replay.see("review");
  assert.equal(again.proof,review.proof);assert.equal(again.decisionRequestId,review.decisionRequestId);assert.deepEqual(again.effect,review.effect);
  assert.equal(again.messageId,created.messageId);assert.equal(again.appendRequestId,created.appendRequestId);
  replay.end(allow(again));const againResult=await replay.see("result");assert.equal((await replay.done).code,0);
  assert.deepEqual(againResult,result);assert.deepEqual(notes(dir),actual);
  const altered=child(t,dir,["resume",review.runId]);const seen=await altered.see("review");
  altered.end(deny(seen));assert.equal((await altered.see("error")).code,"key_reused");assert.equal((await altered.done).code,1);
  assert.deepEqual(notes(dir),actual);
});

test("denial and clean EOF never apply; interrupted waiting run resumes with exact proof",async t=>{
  const first=fresh(),{c,review}=await opened(t,first);c.end(deny(review));
  assert.equal((await c.see("result")).state,"cancelled");assert.equal((await c.done).code,0);assert.equal(notes(first).length,0);
  const change=child(t,first,["resume",review.runId]);const denial=await change.see("review");change.end(allow(denial));assert.equal((await change.see("error")).code,"key_reused");await change.done;assert.equal(notes(first).length,0);
  const second=fresh(),waiting=await opened(t,second);waiting.c.end();
  assert.equal((await waiting.c.see("closed")).state,"waiting");assert.equal((await waiting.c.done).code,0);assert.equal(notes(second).length,0);
  const resumed=child(t,second,["resume",waiting.review.runId]);const same=await resumed.see("review");
  assert.equal(same.proof,waiting.review.proof);resumed.processChild.kill();await resumed.done;assert.equal(notes(second).length,0);assert.equal(runState(second,waiting.review.runId)?.state,"waiting");
  const reopened=child(t,second,["resume",waiting.review.runId]);const proof=await reopened.see("review");assert.equal(proof.proof,same.proof);
  reopened.end(allow(proof));assert.equal((await reopened.see("result")).state,"succeeded");await reopened.done;assert.equal(notes(second).length,1);
});

test("abrupt process exit after provider commit reconciles exact receipt only after explicit replay",async t=>{
  const dir=fresh(),{c,review}=await opened(t,dir,"Crash boundary",crash);
  c.end(allow(review));assert.equal((await c.done).code,86);
  const actual=notes(dir);assert.equal(actual.length,1);assert.equal(runState(dir,review.runId)?.effect,"dispatching");assert.equal(runState(dir,review.runId)?.provider_receipt,null);
  const inspect=child(t,dir,["resume",review.runId]);const recovered=await inspect.see("review");
  assert.equal(recovered.proof,review.proof);assert.equal(recovered.current.providerReceipt,actual[0].receipt);
  assert.equal(recovered.current.effect,"dispatching");inspect.end();await inspect.done;
  assert.equal(runState(dir,review.runId)?.effect,"dispatching");assert.deepEqual(notes(dir),actual);
  const replay=child(t,dir,["resume",review.runId]);const same=await replay.see("review");replay.end(allow(same));
  const result=await replay.see("result");assert.equal(result.state,"succeeded");assert.equal(result.providerReceipt,actual[0].receipt);assert.equal(result.journalReceipt,actual[0].receipt);
  assert.equal((await replay.done).code,0);assert.deepEqual(notes(dir),actual);
});

test("wrong proof, wrong syntax, incomplete line and stale review do not write a note",async t=>{
  const dir=fresh(),{c,review}=await opened(t,dir);
  c.end("approve_once "+"0".repeat(64)+"\n");assert.equal((await c.see("error")).code,"review_proof_required");await c.done;assert.equal(notes(dir).length,0);
  const raw=child(t,dir,["resume",review.runId]);await raw.see("review");
  raw.end(JSON.stringify({decision:"approve_once",intentDigest:review.effect.intentDigest})+"\n");assert.equal((await raw.see("error")).code,"input_too_large");await raw.done;assert.equal(notes(dir).length,0);
  const arbitrary=child(t,dir,["resume",review.runId]);await arbitrary.see("review");arbitrary.end('{"decision":"approve_once","path":"file"}\n');assert.equal((await arbitrary.see("error")).code,"review_proof_required");await arbitrary.done;assert.equal(notes(dir).length,0);
  const partial=child(t,dir,["resume",review.runId]);await partial.see("review");partial.end(allow(review).trim());assert.equal((await partial.see("closed")).state,"waiting");await partial.done;assert.equal(notes(dir).length,0);
  const stale=child(t,dir,["resume",review.runId]);await stale.see("review");
  const db=new DatabaseSync(join(dir,"journal.sqlite"),{timeout:3000});
  try{db.prepare("UPDATE run SET approval_expiry=? WHERE id=?").run("2000-01-01T00:00:00.000Z",review.runId);}finally{db.close();}
  stale.end(allow(review));assert.equal((await stale.see("error")).code,"review_changed");await stale.done;assert.equal(notes(dir).length,0);
  assert.equal(runState(dir,review.runId)?.state,"waiting");
  const expired=child(t,dir,["resume",review.runId]);const expiredReview=await expired.see("review");
  assert.notEqual(expiredReview.proof,review.proof);expired.end(allow(expiredReview));assert.equal((await expired.see("error")).code,"approval_expired");await expired.done;
  assert.equal(notes(dir).length,0);assert.equal(runState(dir,review.runId)?.state,"failed");
});

test("actual fragmented UTF-8 and CRLF; text and decision receive bounds enforced before mutation",async t=>{
  const dir=fresh(),c=child(t,dir,["new"]);await c.see("input");
  const bytes=Buffer.from("हिन्दी 🧱\r\n");
  for(const byte of bytes)c.write(Buffer.from([byte]));
  const review=await c.see("review");assert.equal(review.effect.intent.payload.text,"हिन्दी 🧱");assert.equal(notes(dir).length,0);
  c.end("x".repeat(97)+"\n");assert.equal((await c.see("error")).code,"input_too_large");await c.done;assert.equal(notes(dir).length,0);
  const overflowDir=fresh(),overflow=child(t,overflowDir,["new"]);await overflow.see("input");overflow.write("x".repeat(8193));
  assert.equal((await overflow.see("error")).code,"input_too_large");assert.equal((await overflow.done).code,1);assert.deepEqual(readdirSync(overflowDir),[]);
  for(const invalid of [Buffer.from([0xff,10]),Buffer.from("x".repeat(8193)+"\n"),Buffer.from("   \n")]){
    const freshDir=fresh(),bad=child(t,freshDir,["new"]);await bad.see("input");bad.end(invalid);
    assert.equal((await bad.done).code,1);assert.equal(existsSync(join(freshDir,"journal.sqlite")),false);
    assert.equal(existsSync(join(freshDir,"fixture.sqlite")),false);
  }
});

test("refuse arbitrary input paths, foreign directories and missing fixture storage without creating replacement files",async t=>{
  const dir=fresh();writeFileSync(join(dir,"existing.txt"),"untouched",{mode:0o600});
  const bad=child(t,dir,["new"]);assert.equal((await bad.see("error")).code,"unexpected_fixture_entry");await bad.done;
  assert.deepEqual(readdirSync(dir),["existing.txt"]);
  const empty=fresh(),invalid=child(t,empty,["resume","../../file"]);assert.equal((await invalid.see("error")).code,"usage_new_or_resume_run_id");await invalid.done;assert.deepEqual(readdirSync(empty),[]);
  const missing=child(t,empty,["resume","11111111-1111-1111-1111-111111111111"]);assert.equal((await missing.see("error")).code,"incomplete_fixture");await missing.done;assert.deepEqual(readdirSync(empty),[]);
  const marked=fresh(),source=await opened(t,marked);source.c.end();await source.c.done;
  const broken=fresh();
  for(const name of [".nimmee-offline-console-v1","journal.sqlite"]){
    copyFileSync(join(marked,name),join(broken,name));chmodSync(join(broken,name),0o600);
  }
  writeFileSync(join(broken,"fixture.sqlite"),"",{flag:"wx",mode:0o600});
  const noProvider=child(t,broken,["resume",source.review.runId]);assert.equal((await noProvider.see("error")).code,"incomplete_fixture");await noProvider.done;
  assert.equal(statSync(join(broken,"fixture.sqlite")).size,0);
});

test("abrupt exit after durable dispatch but before any provider record refuses even explicit retry",async t=>{
  const dir=fresh(),{c,review}=await opened(t,dir,"Unresolved delivery",beforeDelivery);
  c.end(allow(review));assert.equal((await c.done).code,87);
  assert.equal(notes(dir).length,0);assert.equal(runState(dir,review.runId)?.effect,"dispatching");
  const resume=child(t,dir,["resume",review.runId]);const current=await resume.see("review");
  assert.equal(current.proof,review.proof);assert.equal(current.current.providerReceipt,null);
  resume.end(allow(current));assert.equal((await resume.see("error")).code,"delivery_unresolved_no_retry");assert.equal((await resume.done).code,1);
  assert.equal(notes(dir).length,0);assert.equal(runState(dir,review.runId)?.effect,"dispatching");
});

test("unverified child file privacy refuses startup before any console write",async t=>{
  const dir=process.platform==="win32"?createPrivateTestRoot(parent,false):fresh();
  if(process.platform!=="win32")chmodSync(dir,0o750);
  const c=child(t,dir,["new"]);
  assert.equal((await c.see("error")).code,"private_fixture_directory_required");
  assert.equal((await c.done).code,1);
  assert.deepEqual(readdirSync(dir),[]);
});

test("resume leaves nonempty unidentified databases byte-for-byte unchanged",async t=>{
  const source=fresh(),session=await opened(t,source);
  session.c.end();await session.c.done;
  for(const target of ["journal.sqlite","fixture.sqlite"]){
    const dir=fresh(),file=join(dir,target);
    for(const name of [".nimmee-offline-console-v1","journal.sqlite","fixture.sqlite"]){
      if(name===target)continue;
      copyFileSync(join(source,name),join(dir,name));chmodSync(join(dir,name),0o600);
    }
    const blank=new DatabaseSync(file);
    try{blank.exec("VACUUM");}finally{blank.close();}
    chmodSync(file,0o600);
    const before=readFileSync(file);
    assert.ok(before.length>0);
    const resume=child(t,dir,["resume",session.review.runId]);
    const failure=await resume.see("error");await resume.done;
    assert.ok(before.equals(readFileSync(file)));
    assert.equal(failure.code,"incompatible_fixture");
  }
});

test("Windows refuses an untrusted existing sidecar before resume",{skip:process.platform!=="win32"},async t=>{
  const dir=fresh(),session=await opened(t,dir);
  session.c.end();await session.c.done;
  const file=join(dir,"fixture.sqlite");
  const before=readFileSync(file);
  createUntrustedTestSidecar(dir);
  const resume=child(t,dir,["resume",session.review.runId]);
  assert.equal((await resume.see("error")).code,"private_fixture_directory_required");
  assert.equal((await resume.done).code,1);
  assert.ok(before.equals(readFileSync(file)));
  assert.ok(existsSync(join(dir,"fixture.sqlite-journal")));
});
