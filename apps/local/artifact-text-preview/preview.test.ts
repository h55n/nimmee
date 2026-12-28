import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {existsSync,mkdtempSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {test} from "node:test";
import type {TestContext} from "node:test";
import {ArtifactIntake} from "../artifact-intake/service.ts";
import type {ArtifactAuthority,ArtifactMetadata,ArtifactReservation} from "../artifact-intake/service.ts";
import {ARTIFACT_TEXT_PREVIEW_BYTES,ArtifactTextUnavailable,previewSelectedArtifactText} from "./index.ts";
import type {ArtifactTextBinding,ArtifactTextAuthorityRequest,CurrentArtifactTextAuthority} from "./index.ts";

const initial:ArtifactAuthority=Object.freeze({workspaceId:"workspace-a",subjectId:"subject-a",revision:"rev-a",expiresAt:10000,read:true,write:true});
const hash=(b:Uint8Array)=>createHash("sha256").update(b).digest("hex");
const unavailable=(e:unknown)=>e instanceof ArtifactTextUnavailable&&e.code==="unavailable"&&e.message==="Artifact text preview unavailable"&&!Object.hasOwn(e,"cause");
const canary="UNSELECTED_SYNTHETIC_CANARY";
function stream(bytes:Uint8Array){return new ReadableStream<Uint8Array>({pull(c){c.enqueue(bytes);c.close();}},{highWaterMark:0});}
function fixture(t:TestContext){
  const path=join(mkdtempSync(join(tmpdir(),"nimmee-artifact-text-")),"private.sqlite");
  let db=new DatabaseSync(path),current:ArtifactAuthority|null=initial;
  const session=Object.freeze({synthetic:"authorized-session"});
  let underlyingChecks=0;
  const make=()=>new ArtifactIntake(db,token=>{underlyingChecks++;return token===session?current:null;},()=>1);
  let store=make();
  let selected=true,read=true,preview=true,liveBinding:ArtifactTextBinding|undefined,grantStore:ArtifactIntake|undefined,grantSession:object|undefined;
  let hook:((r:ArtifactTextAuthorityRequest)=>void)|undefined,override:((r:ArtifactTextAuthorityRequest)=>unknown)|undefined;
  const calls:ArtifactTextAuthorityRequest[]=[];
  function authority(r:ArtifactTextAuthorityRequest):CurrentArtifactTextAuthority|null{
    calls.push(r);assert.ok(Object.isFrozen(r)&&Object.isFrozen(r.binding));hook?.(r);
    if(override)return override(r) as CurrentArtifactTextAuthority|null;
    return liveBinding?{binding:liveBinding,store:grantStore??store,session:grantSession??session,selected,read,preview}:null;
  }
  function bind(id:string):ArtifactTextBinding{
    const b=Object.freeze({workspaceId:initial.workspaceId,subjectId:initial.subjectId,authorizationRevision:initial.revision,
      storeRef:"store-a",sessionRef:"session-a",artifactId:id,selectionRevision:"selection-a"});
    liveBinding=b;return b;
  }
  async function add(content:string,type:ArtifactReservation["contentType"],key:string,state:"reserved"|"quarantined"|"ready"="ready"):Promise<ArtifactMetadata>{
    const b=Buffer.from(content),request={requestKey:key,length:b.length,digest:hash(b),contentType:type};
    const item=store.reserve(session,request);
    if(state==="reserved")return item;
    const staged=await store.stage(session,item.id,stream(b));
    if(state==="quarantined")return staged;
    return store.complete(session,item.id);
  }
  function rows(){return db.prepare("SELECT * FROM artifact_intake_v1 ORDER BY id").all();}
  function durable(){return [path,path+"-wal"].map(p=>existsSync(p)?hash(readFileSync(p)):null);}
  t.after(()=>{if(db.isOpen)db.close();});
  return {path,session,add,bind,calls,rows,durable,authority,get db(){return db;},get store(){return store;},
    checks:()=>underlyingChecks,
    invoke(b:ArtifactTextBinding,token=session){return previewSelectedArtifactText(store,token,b,authority);},
    setCurrent(v:ArtifactAuthority|null){current=v;},setBinding(v:ArtifactTextBinding){liveBinding=v;},
    setStore(v:ArtifactIntake|undefined){grantStore=v;},setSession(v:object|undefined){grantSession=v;},
    setSelected(v:boolean){selected=v;},setRead(v:boolean){read=v;},setPreview(v:boolean){preview=v;},
    setHook(v:typeof hook){hook=v;},setOverride(v:typeof override){override=v;},
    reopen(){db.close();db=new DatabaseSync(path);store=make();},
  };
}

test("actual ready selected 10KiB source on reopen preserves BOM CRLF inert HTML and avoids a split multibyte codepoint",async t=>{
  const f=fixture(t),start="\uFEFF<section>\r\n<b>Literal</b>\r\n",prefix=start+"a".repeat(8190-Buffer.byteLength(start));
  const content=prefix+"😄"+"z".repeat(2048);
  const selected=await f.add(content,"text/plain","selected"),unselected=await f.add(canary,"text/plain","unselected");
  f.reopen();const b=f.bind(selected.id),rows=f.rows(),bytes=f.durable();
  const original=ArtifactIntake.prototype.read,observed:string[]=[];
  ArtifactIntake.prototype.read=function(token,id){observed.push(String(id));return original.call(this,token,id);};
  try{
    f.store.read=()=>{throw Error(canary);};
    const result=f.invoke(b);
    assert.deepEqual(result,{kind:"inert-text-source",contentType:"text/plain",sourceByteLength:Buffer.byteLength(content),previewByteLength:8190,truncated:true,text:prefix});
    assert.ok(Object.isFrozen(result));assert.equal(result.text.charCodeAt(0),0xfeff);assert.ok(result.text.includes("\r\n<b>Literal</b>\r\n"));
    assert.ok(!result.text.includes(canary));assert.ok(!result.text.includes("�"));assert.deepEqual(observed,[selected.id]);assert.ok(!observed.includes(unselected.id));
    assert.deepEqual(f.rows(),rows);assert.deepEqual(f.durable(),bytes);assert.equal(f.calls.length,2);
  }finally{ArtifactIntake.prototype.read=original;}
});

test("CRLF pair, exact byte cap, complete multibyte and empty source boundaries are literal",async t=>{
  const f=fixture(t),cap=ARTIFACT_TEXT_PREVIEW_BYTES;
  const newline="x".repeat(cap-1)+"\r\ny";
  const exact="a".repeat(cap-4)+"😄";
  const a=await f.add(newline,"text/plain","crlf"),b=await f.add(exact,"text/plain","exact"),c=await f.add("","text/plain","empty");
  const before=f.rows(),durable=f.durable();
  const pa=f.invoke(f.bind(a.id));assert.equal(pa.text,"x".repeat(cap-1));assert.equal(pa.previewByteLength,cap-1);assert.equal(pa.truncated,true);
  const pb=f.invoke(f.bind(b.id));assert.equal(pb.text,exact);assert.equal(pb.previewByteLength,cap);assert.equal(pb.sourceByteLength,cap);assert.equal(pb.truncated,false);
  const pc=f.invoke(f.bind(c.id));assert.equal(pc.text,"");assert.equal(pc.previewByteLength,0);assert.equal(pc.truncated,false);
  assert.deepEqual(f.rows(),before);assert.deepEqual(f.durable(),durable);
});

test("JSON is returned as exact inert source, not parsed markup or URL and no raw digest or identifiers",async t=>{
  const f=fixture(t);
  const json=' { "html": "<script>synthetic()</script>", "url": "https://example.invalid", "escaped": "\\u0000" }\r\n';
  const artifact=await f.add(json,"application/json","json");const before=f.rows();
  const result=f.invoke(f.bind(artifact.id));assert.deepEqual(result,{kind:"inert-text-source",contentType:"application/json",sourceByteLength:Buffer.byteLength(json),
    previewByteLength:Buffer.byteLength(json),truncated:false,text:json});
  assert.ok(!Object.hasOwn(result,"digest")&&!Object.hasOwn(result,"bytes")&&!Object.hasOwn(result,"path")&&!Object.hasOwn(result,"id"));
  assert.deepEqual(f.rows(),before);
});

test("explicit current selection read and preview authority all required before the existing read",async t=>{
  const f=fixture(t),a=await f.add("Selected","text/plain","selected"),other=await f.add(canary,"text/plain","other"),b=f.bind(a.id),before=f.rows(),checks=f.checks();
  for(const key of ["workspaceId","subjectId","authorizationRevision","storeRef","sessionRef","selectionRevision"] as const){
    assert.throws(()=>f.invoke({...b,[key]:"foreign"}),unavailable);
  }
  assert.throws(()=>f.invoke({...b,artifactId:other.id}),unavailable);
  f.setSelected(false);assert.throws(()=>f.invoke(b),unavailable);f.setSelected(true);
  f.setRead(false);assert.throws(()=>f.invoke(b),unavailable);f.setRead(true);
  f.setPreview(false);assert.throws(()=>f.invoke(b),unavailable);f.setPreview(true);
  f.setSession({synthetic:"authorized-session"});assert.throws(()=>f.invoke(b),unavailable);f.setSession(undefined);
  f.setStore(new ArtifactIntake(f.db,()=>initial,()=>1));assert.throws(()=>f.invoke(b),unavailable);f.setStore(undefined);
  assert.equal(f.checks(),checks);assert.deepEqual(f.rows(),before);
});

test("existing ready-state and actual scoped store authorization are independently enforced",async t=>{
  const f=fixture(t),reserved=await f.add("reserved","text/plain","reserved","reserved"),quarantined=await f.add("quarantine","text/plain","quarantined","quarantined"),ready=await f.add("ready","text/plain","ready");
  const before=f.rows(),durable=f.durable();
  for(const item of [reserved,quarantined])assert.throws(()=>f.invoke(f.bind(item.id)),unavailable);
  const b=f.bind(ready.id);
  for(const change of [{workspaceId:"workspace-other"},{subjectId:"subject-other"}]){
    f.setCurrent({...initial,...change});const other={...b,...change};f.setBinding(other);
    assert.throws(()=>f.invoke(other),unavailable);
  }
  f.setBinding(b);f.setCurrent({...initial,read:false});assert.throws(()=>f.invoke(b),unavailable);
  f.setCurrent({...initial,expiresAt:1});assert.throws(()=>f.invoke(b),unavailable);
  f.setCurrent(null);assert.throws(()=>f.invoke(b),unavailable);
  assert.deepEqual(f.rows(),before);assert.deepEqual(f.durable(),durable);
});

test("fresh final selected binding revocation prevents disclosure after an actual exact ready read",async t=>{
  const f=fixture(t),ready=await f.add("private selected text","text/plain","ready"),b=f.bind(ready.id),before=f.rows(),durable=f.durable();
  const checks=f.checks();f.setHook(r=>{if(r.phase==="before-disclosure")f.setBinding({...b,selectionRevision:"new-selection"});});
  assert.throws(()=>f.invoke(b),unavailable);assert.equal(f.checks(),checks+1);
  assert.deepEqual(f.rows(),before);assert.deepEqual(f.durable(),durable);
  f.setBinding(b);
  f.setHook(r=>{if(r.phase==="before-disclosure")f.setPreview(false);});
  assert.throws(()=>f.invoke(b),unavailable);
  assert.deepEqual(f.rows(),before);
});

test("tampered actual durable bytes fail existing digest verification and strict UTF-8 even with a matching corrupted digest",async t=>{
  const f=fixture(t),a=await f.add("AB","text/plain","ready"),b=f.bind(a.id);
  f.db.prepare("UPDATE artifact_intake_v1 SET content=? WHERE id=?").run(Buffer.from("CD"),a.id);
  let before=f.rows(),durable=f.durable();assert.throws(()=>f.invoke(b),unavailable);assert.deepEqual(f.rows(),before);assert.deepEqual(f.durable(),durable);
  for(const corrupt of [Buffer.from([0xc0,0x80]),Buffer.from([0,0x41])]){
    f.db.prepare("UPDATE artifact_intake_v1 SET content=?,digest=? WHERE id=?").run(corrupt,hash(corrupt),a.id);
    before=f.rows();durable=f.durable();
    assert.throws(()=>f.invoke(b),unavailable);assert.deepEqual(f.rows(),before);assert.deepEqual(f.durable(),durable);
  }
  const another=await f.add("ABC","text/plain","truncated-utf8"),bad=Buffer.from([0xf0,0x9f,0x92]);
  f.db.prepare("UPDATE artifact_intake_v1 SET content=?,digest=? WHERE id=?").run(bad,hash(bad),another.id);
  before=f.rows();durable=f.durable();
  assert.throws(()=>f.invoke(f.bind(another.id)),unavailable);assert.deepEqual(f.rows(),before);assert.deepEqual(f.durable(),durable);
});

test("malformed ready response metadata including unsupported type and mismatched id or length fails opaque",async t=>{
  const f=fixture(t),a=await f.add("source","text/plain","ready"),b=f.bind(a.id),before=f.rows(),original=ArtifactIntake.prototype.read;
  for(const changed of [{id:"00000000-0000-4000-8000-000000000000"},{state:"quarantined"},{contentType:"text/html"},{length:1}]){
    ArtifactIntake.prototype.read=function(token,id){
      const actual=original.call(this,token,id);
      return {...actual,metadata:{...actual.metadata,...changed}} as ReturnType<typeof original>;
    };
    try{assert.throws(()=>f.invoke(b),unavailable);}finally{ArtifactIntake.prototype.read=original;}
  }
  let traps=0;
  ArtifactIntake.prototype.read=function(token,id){
    const actual=original.call(this,token,id);
    return {...actual,bytes:new Proxy(actual.bytes,{getPrototypeOf(){traps++;throw Error(canary);}})};
  };
  try{assert.throws(()=>f.invoke(b),unavailable);assert.equal(traps,0);}finally{ArtifactIntake.prototype.read=original;}
  assert.deepEqual(f.rows(),before);
});

test("malformed own-data binding and host proofs reject getters, proxies and raw errors before store read",async t=>{
  const f=fixture(t),a=await f.add("source","text/plain","ready"),b=f.bind(a.id),before=f.rows(),checks=f.checks();let traps=0;
  const bad={...b,get artifactId():string{traps++;throw Error(canary);}};
  const prox=new Proxy(b,{ownKeys(){traps++;throw Error(canary);}});
  for(const value of [bad,prox,{...b,artifactId:b.artifactId+"\n"},{...b,extra:canary}])assert.throws(()=>f.invoke(value),unavailable);
  assert.equal(f.calls.length,0);
  const proof={binding:b,store:f.store,session:f.session,selected:true,read:true,preview:true};
  for(const value of [true,null,{...proof,read:1},{...proof,extra:canary},{...proof,get binding(){traps++;throw Error(canary);}},new Proxy(proof,{ownKeys(){traps++;throw Error(canary);}})]){
    f.setOverride(()=>value);assert.throws(()=>f.invoke(b),unavailable);
  }
  f.setOverride(()=>{throw Error(canary);});assert.throws(()=>f.invoke(b),unavailable);
  assert.equal(traps,0);assert.equal(f.checks(),checks);assert.deepEqual(f.rows(),before);
});
