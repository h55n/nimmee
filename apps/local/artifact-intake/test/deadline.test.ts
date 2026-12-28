import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {performance} from "node:perf_hooks";
import {DatabaseSync} from "node:sqlite";
import {test} from "node:test";
import {ArtifactIntake,IntakeError,type ArtifactAuthority,type ArtifactMetadata,type ArtifactReservation} from "../service.ts";

const code=(expected:IntakeError["code"])=>(error:unknown)=>error instanceof IntakeError&&error.code===expected&&error.message===expected;
const token="deadline-fixture-session";
const authority:ArtifactAuthority={workspaceId:"workspace-a",subjectId:"subject-a",revision:"r1",expiresAt:10_000,read:true,write:true};
const request=(key:string,bytes:Uint8Array):ArtifactReservation=>({requestKey:key,length:bytes.byteLength,digest:createHash("sha256").update(bytes).digest("hex"),contentType:"text/plain"});
type Outcome={kind:"resolved";metadata:ArtifactMetadata}|{kind:"rejected";error:unknown};
function settled(promise:Promise<ArtifactMetadata>):Promise<Outcome>{
  return promise.then<Outcome,Outcome>(metadata=>({kind:"resolved",metadata}),error=>({kind:"rejected",error}));
}
function timely(bytes:Uint8Array){
  return new ReadableStream<Uint8Array>({pull(controller){controller.enqueue(bytes);controller.close();}},{highWaterMark:0});
}

test("real late chunk and late EOF cannot stage bytes after the monotonic source deadline",{timeout:30000},async t=>{
  const path=join(mkdtempSync(join(tmpdir(),"nimmee-artifact-deadline-")),"deadline.sqlite");
  let db=new DatabaseSync(path);
  t.after(()=>{if(db.isOpen)db.close();});
  const connect=()=>new ArtifactIntake(db,session=>session===token?authority:null,()=>1);
  let service=connect();
  const chunkBytes=Buffer.from("synthetic late chunk"),eofBytes=Buffer.from("synthetic late EOF");
  const chunkRequest=request("late-chunk",chunkBytes),eofRequest=request("late-eof",eofBytes);
  const chunkReservation=service.reserve(token,chunkRequest),eofReservation=service.reserve(token,eofRequest);
  let eofController!:ReadableStreamDefaultController<Uint8Array>,signalEOF!:()=>void,eofPulls=0;
  const eofRequested=new Promise<void>(resolve=>{signalEOF=resolve;});
  const eofSource=new ReadableStream<Uint8Array>({
    pull(controller){
      eofPulls++;
      if(eofPulls===1){controller.enqueue(eofBytes);return;}
      eofController=controller;signalEOF();
    },
  },{highWaterMark:0});
  const eofPending=settled(service.stage(token,eofReservation.id,eofSource));
  await Promise.race([eofRequested,eofPending.then(()=>{throw new Error("EOF fixture settled before its held read");})]);
  assert.equal(eofPulls,2);
  let blockedFor=0,waitResult:string|undefined,chunkPulls=0,cancellations=0;
  const chunkSource=new ReadableStream<Uint8Array>({
    pull(controller){
      if(++chunkPulls===1){
        const started=performance.now();
        waitResult=Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,15_050);
        blockedFor=performance.now()-started;
        controller.enqueue(chunkBytes);eofController.close();
      }else controller.close();
    },
    cancel(){cancellations++;},
  },{highWaterMark:0});
  const chunkPending=settled(service.stage(token,chunkReservation.id,chunkSource));
  const outcomes=await Promise.all([chunkPending,eofPending]);
  assert.equal(waitResult,"timed-out");assert.ok(blockedFor>=15_000,`actual held source elapsed ${blockedFor}ms`);
  const observed=outcomes.map(outcome=>outcome.kind==="resolved"?outcome.metadata.state:outcome.error instanceof IntakeError?outcome.error.code:"unknown");
  assert.deepEqual(observed,["stage_timeout","stage_timeout"],`actual held source elapsed ${blockedFor}ms`);
  for(const outcome of outcomes){assert.ok(outcome.kind==="rejected");assert.ok(code("stage_timeout")(outcome.error));}
  assert.equal(chunkPulls,1);assert.equal(cancellations,1);assert.equal(chunkSource.locked,false);assert.equal(eofSource.locked,false);
  for(const [reservation,original,bytes] of [[chunkReservation,chunkRequest,chunkBytes],[eofReservation,eofRequest,eofBytes]] as const){
    assert.deepEqual(service.reserve(token,original),reservation);
    assert.equal(db.prepare("SELECT content FROM artifact_intake_v1 WHERE id = ?").get(reservation.id)?.content,null);
    assert.throws(()=>service.complete(token,reservation.id),code("not_staged"));
    assert.throws(()=>service.read(token,reservation.id),code("not_found"));
    assert.equal((await service.stage(token,reservation.id,timely(bytes))).state,"quarantined");
    assert.equal(service.complete(token,reservation.id).state,"ready");
  }
  db.close();db=new DatabaseSync(path);service=connect();
  for(const [reservation,bytes] of [[chunkReservation,chunkBytes],[eofReservation,eofBytes]] as const){
    const read=service.read(token,reservation.id);
    assert.equal(read.metadata.state,"ready");assert.equal(read.metadata.digest,reservation.digest);
    assert.deepEqual(read.bytes,new Uint8Array(bytes));
  }
  assert.equal(db.prepare("SELECT count(*) AS n FROM artifact_intake_v1").get()?.n,2);
});
