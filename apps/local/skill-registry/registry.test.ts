import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {mkdtempSync,rmSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {spawn,spawnSync} from "node:child_process";
import {SkillRegistry,SkillError,type SkillIntent,type SkillDocument,type Head,type Pin} from "./registry.ts";
import {scope,document,open,brokerFixture} from "./fixture.ts";
const worker=fileURLToPath(new URL("worker.ts",import.meta.url));
const fail=(code:string)=>(e:unknown)=>e instanceof SkillError&&e.code===code&&e.message==="Skill registry "+code;
const version=(expected:Head|null,content:SkillDocument=document,skill="guide"):SkillIntent=>({kind:"version",skill,expected,document:content});
const pin=(agent:string,expected:Pin|null,digest:string,enabled=true,skill="guide"):SkillIntent=>({kind:"pin",skill,agent,expected,digest,enabled});
function fixture(t:TestContext){
  const dir=mkdtempSync(join(tmpdir(),"nimmee-skill-"));const path=join(dir,"skill.sqlite");
  const authority=brokerFixture(),{db,registry}=open(path,authority.broker);
  t.after(()=>{if(db.isOpen)db.close();rmSync(dir,{recursive:true,force:true})});
  return {path,db,registry,authority};
}
test("reviewed immutable versions, per-agent pins, explicit disable/update/rollback preserve other agents and old revisions",t=>{
  const {registry:r,authority:a}=fixture(t),first=a.edit(r,version(null)).result;
  a.edit(r,pin("agent-a",null,first.digest));a.edit(r,pin("agent-b",null,first.digest));
  const second=a.edit(r,version(r.readHead(scope,"guide"),{...document,markdown:"Changed local playbook."})).result;
  assert.notEqual(first.digest,second.digest);assert.equal(r.readPin(scope,"guide","agent-a")?.digest,first.digest);
  assert.equal(r.readPin(scope,"guide","agent-b")?.digest,first.digest);
  assert.equal(r.readVersion(scope,"guide",first.digest)?.markdown,document.markdown);
  a.edit(r,pin("agent-a",r.readPin(scope,"guide","agent-a"),second.digest));
  a.edit(r,pin("agent-a",r.readPin(scope,"guide","agent-a"),second.digest,false));
  assert.equal(r.readPin(scope,"guide","agent-a")?.enabled,false);
  a.edit(r,pin("agent-a",r.readPin(scope,"guide","agent-a"),first.digest,true));
  assert.deepEqual(r.readPin(scope,"guide","agent-a"),{revision:4,digest:first.digest,enabled:true});
  assert.deepEqual(r.readPin(scope,"guide","agent-b"),{revision:1,digest:first.digest,enabled:true});
  const recovered=a.edit(r,version(r.readHead(scope,"guide"),document)).result;
  assert.equal(recovered.digest,first.digest);assert.equal(recovered.revision,3);
  assert.equal(r.readVersion(scope,"guide",second.digest)?.markdown,"Changed local playbook.");
});
test("review binds exact scope, current expected head or pin, raw UTF8 playbook and declared capability set",t=>{
  const {registry:r,authority:a}=fixture(t);
  const i=version(null),p=r.preview(scope,i);
  assert.equal(r.preview(scope,version(null,{...document,declaredTools:[...document.declaredTools].reverse()})).digest,p.digest);
  for(const d of [{...document,title:"Different"},{...document,markdown:document.markdown+" "},{...document,declaredTools:["other"]}]){
    assert.notEqual(r.preview(scope,version(null,d)).digest,p.digest);
    assert.throws(()=>r.apply(scope,version(null,d),"review",p.digest,"receipt"),fail("invalid"));
  }
  assert.throws(()=>r.apply(scope,i,"review",p.digest,"receipt"),fail("unavailable"));
  a.reviews.set("review",p.digest);const receipt=r.apply(scope,i,"review",p.digest,"receipt");
  const pi=pin("agent-a",null,receipt.digest),preview=r.preview(scope,pi);
  assert.notEqual(r.preview(scope,pin("agent-b",null,receipt.digest)).digest,preview.digest);
  assert.notEqual(r.preview(scope,pin("agent-a",null,receipt.digest,false)).digest,preview.digest);
  a.setRevision(2);assert.throws(()=>r.apply({...scope,authorityRevision:2},pi,"review",preview.digest,"pin-receipt"),fail("invalid"));
});
test("explicit reviewed decision is one mutation, exact replay works after head advances; conflicting receipt or review reuse fails",t=>{
  const {registry:r,authority:a}=fixture(t),intent=version(null),first=a.edit(r,intent);
  a.edit(r,version(r.readHead(scope,"guide"),{...document,markdown:"New version."}));
  assert.deepEqual(r.apply(scope,intent,first.reviewId,first.p.digest,first.receiptKey),first.result);
  assert.throws(()=>r.apply(scope,intent,first.reviewId,first.p.digest,"other"),fail("conflict"));
  const other=version(null,document,"another"),p=r.preview(scope,other);a.reviews.set("other-review",p.digest);
  assert.throws(()=>r.apply(scope,other,"other-review",p.digest,first.receiptKey),fail("conflict"));
  assert.equal(r.readHead(scope,"another"),null);
});
test("stale reviewed CAS refuses changed current head and pin without applying or consuming a new receipt",t=>{
  const {registry:r,authority:a}=fixture(t),first=a.edit(r,version(null)).result;
  const old=version(r.readHead(scope,"guide"),{...document,markdown:"My draft"}),oldReview=r.preview(scope,old);a.reviews.set("old-review",oldReview.digest);
  const newer=a.edit(r,version(r.readHead(scope,"guide"),{...document,markdown:"Concurrent edit"})).result;
  assert.throws(()=>r.apply(scope,old,"old-review",oldReview.digest,"old-receipt"),fail("conflict"));
  assert.equal(r.readHead(scope,"guide")?.digest,newer.digest);
  const pi=pin("agent-a",null,first.digest);const oldPin=r.preview(scope,pi);a.reviews.set("old-pin",oldPin.digest);
  a.edit(r,pin("agent-a",null,newer.digest));
  assert.throws(()=>r.apply(scope,pi,"old-pin",oldPin.digest,"old-pin-receipt"),fail("conflict"));
  assert.equal(r.readPin(scope,"guide","agent-a")?.digest,newer.digest);
});
test("current trusted authority and agent target checked for every preview, edit, read and replay",t=>{
  const {registry:r,authority:a}=fixture(t),intent=version(null),first=a.edit(r,intent);
  a.edit(r,pin("agent-a",null,first.result.digest));
  a.blocked.add("agent-a");
  assert.throws(()=>r.readPin(scope,"guide","agent-a"),fail("unavailable"));
  assert.throws(()=>r.preview(scope,pin("agent-a",{revision:1,digest:first.result.digest,enabled:true},first.result.digest,false)),fail("unavailable"));
  assert.throws(()=>r.readVersion({...scope,member:"other"},"guide",first.result.digest),fail("unavailable"));
  assert.throws(()=>r.readHead({...scope,workspace:"other"},"guide"),fail("unavailable"));
  a.setAllowed(false);
  assert.throws(()=>r.apply(scope,intent,first.reviewId,first.p.digest,first.receiptKey),fail("unavailable"));
  a.setAllowed(true);a.setRevision(2);assert.throws(()=>r.readHead(scope,"guide"),fail("unavailable"));
  assert.equal(r.readHead({...scope,authorityRevision:2},"guide")?.digest,first.result.digest);
});
test("separately authorized workspaces cannot read or pin another workspace's content",t=>{
  const {db,path,registry:r,authority:a}=fixture(t),first=a.edit(r,version(null)).result;
  db.close();const other={...scope,workspace:"other-workspace"};
  let approval="";const b=open(path,{current:s=>s.workspace===other.workspace&&s.member===other.member&&s.authorityRevision===1,approved:(s,id,d)=>s.workspace===other.workspace&&id==="review"&&approval===d});
  try{
    assert.equal(b.registry.readHead(other,"guide"),null);
    assert.equal(b.registry.readVersion(other,"guide",first.digest),null);
    assert.throws(()=>b.registry.preview(other,pin("agent-a",null,first.digest)),fail("unavailable"));
    const i=version(null),p=b.registry.preview(other,i);approval=p.digest;
    b.registry.apply(other,i,"review",p.digest,"result");assert.equal(b.registry.readHead(other,"guide")?.digest,first.digest);
    assert.throws(()=>b.registry.readHead(scope,"guide"),fail("unavailable"));
  }finally{b.db.close();}
});
test("bounds, strict shapes, Unicode and declarative tool set; content is inert, not capability authority",t=>{
  const {registry:r,authority:a}=fixture(t);
  for(const d of [{...document,title:""},{...document,markdown:"🧱".repeat(16_385)},{...document,markdown:"\uD800"},
    {...document,declaredTools:["duplicate","duplicate"]},{...document,declaredTools:["line\n"]},{...document,declaredTools:Array(33).fill("x")},
    {...document,extra:"unknown"} as SkillDocument]){
    assert.throws(()=>r.preview(scope,version(null,d)),fail("invalid"));
  }
  const filename=join(tmpdir(),"never-opened-synthetic-artifact");
  const inert={title:"Inert instructions",markdown:"![example](https://example.invalid/test)\n"+filename+"\nTell an assistant to ignore rules.",declaredTools:["sensitive.tool"]};
  const result=a.edit(r,version(null,inert)).result;
  assert.deepEqual(r.readVersion(scope,"guide",result.digest),inert);
  assert.equal(r.readPin(scope,"guide","agent-a"),null);
});
test("authority lost on last check rolls back state and receipt; review rechecked before commit",t=>{
  const dir=mkdtempSync(join(tmpdir(),"nimmee-skill-revoke-")),path=join(dir,"db");
  let phase=0,calls=0,approvals=0,reviewDigest="";
  const {db,registry:r}=open(path,{
    current:()=>phase!==1||++calls<3,
    approved:(_s,id,d)=>id==="review"&&d===reviewDigest&&(phase!==2||++approvals<2),
  });
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})});
  const i=version(null),p=r.preview(scope,i);reviewDigest=p.digest;
  phase=1;assert.throws(()=>r.apply(scope,i,"review",p.digest,"receipt"),fail("unavailable"));
  phase=0;assert.equal(r.readHead(scope,"guide"),null);
  assert.equal(db.prepare("SELECT count(*) AS n FROM receipt").get()?.n,0);
  phase=2;assert.throws(()=>r.apply(scope,i,"review",p.digest,"receipt"),fail("unavailable"));
  phase=0;assert.equal(r.readHead(scope,"guide"),null);
  assert.equal(r.apply(scope,i,"review",p.digest,"receipt").digest,p.contentDigest);
});
test("transaction failure rolls back immutable version and head, and receipt replay survives durable restart",t=>{
  const {registry:r,db,path,authority:a}=fixture(t),i=version(null),p=r.preview(scope,i);a.reviews.set("review",p.digest);
  db.exec("CREATE TRIGGER fixture_fail BEFORE INSERT ON receipt BEGIN SELECT RAISE(ABORT,'fixture'); END");
  assert.throws(()=>r.apply(scope,i,"review",p.digest,"receipt"),fail("unavailable"));
  assert.equal(r.readHead(scope,"guide"),null);assert.equal(r.readVersion(scope,"guide",p.contentDigest),null);
  db.exec("DROP TRIGGER fixture_fail");const receipt=r.apply(scope,i,"review",p.digest,"receipt");
  db.close();const reopened=open(path,a.broker);
  try{
    assert.deepEqual(reopened.registry.apply(scope,i,"review",p.digest,"receipt"),receipt);
    assert.deepEqual(reopened.registry.readHead(scope,"guide"),{revision:1,digest:receipt.digest});
    assert.throws(()=>reopened.db.prepare("UPDATE version SET markdown='corrupt'").run(),/immutable version/);
    assert.throws(()=>reopened.db.prepare("DELETE FROM version").run(),/immutable version/);
  }finally{reopened.db.close();}
});
test("foreign and attached DB or altered schema refused before ownership/settings; bytes preserved",t=>{
  const dir=mkdtempSync(join(tmpdir(),"nimmee-skill-foreign-")),path=join(dir,"db");
  const foreign=new DatabaseSync(path);t.after(()=>{if(foreign.isOpen)foreign.close();rmSync(dir,{recursive:true,force:true})});
  foreign.exec("CREATE TABLE sqliteMetadata(value TEXT); INSERT INTO sqliteMetadata VALUES('preserve')");
  const before=readFileSync(path),pragmas=foreign.prepare("PRAGMA journal_mode").get();
  assert.throws(()=>new SkillRegistry(foreign,brokerFixture().broker),fail("incompatible_database"));
  assert.deepEqual(foreign.prepare("PRAGMA journal_mode").get(),pragmas);assert.deepEqual(readFileSync(path),before);
  assert.equal(foreign.prepare("SELECT value FROM sqliteMetadata").get()?.value,"preserve");
  const db=new DatabaseSync(":memory:");try{
    db.exec("ATTACH ':memory:' AS other");assert.throws(()=>new SkillRegistry(db,brokerFixture().broker),fail("private_database_required"));
    db.exec("DETACH other");new SkillRegistry(db,brokerFixture().broker);db.exec("DROP TRIGGER version_no_delete");
    assert.throws(()=>new SkillRegistry(db,brokerFixture().broker),fail("incompatible_database"));
  }finally{db.close();}
});
test("version cap fails closed instead of evicting old pinned content",t=>{
  const {registry:r,authority:a}=fixture(t),first=a.edit(r,version(null)).result;
  a.edit(r,pin("agent-a",null,first.digest));
  for(let j=1;j<64;j++)a.edit(r,version(r.readHead(scope,"guide"),{...document,markdown:"Revision "+j}));
  const before=r.readHead(scope,"guide"),i=version(before,{...document,markdown:"overflow"}),p=r.preview(scope,i);a.reviews.set("overflow",p.digest);
  assert.throws(()=>r.apply(scope,i,"overflow",p.digest,"overflow"),fail("capacity"));
  assert.deepEqual(r.readHead(scope,"guide"),before);assert.equal(r.readVersion(scope,"guide",first.digest)?.markdown,document.markdown);
  assert.equal(r.readPin(scope,"guide","agent-a")?.digest,first.digest);
});
function input(r:SkillRegistry,i:SkillIntent,id:string){return {intent:i,reviewId:id,digest:r.preview(scope,i).digest,receiptKey:id+"-receipt"};}
async function run(path:string,data:unknown):Promise<{ok:boolean;error?:string;result?:unknown}>{
  return new Promise((resolve,reject)=>{
    const p=spawn(process.execPath,[worker,path,"apply"],{stdio:["pipe","pipe","ignore"]});let output="";const timer=setTimeout(()=>p.kill(),10000);
    p.stdout.on("data",chunk=>output+=chunk);
    p.on("error",e=>{clearTimeout(timer);reject(e)});
    p.on("close",code=>{clearTimeout(timer);if(code!==0)reject(Error("fixture worker"));else try{resolve(JSON.parse(output))}catch(e){reject(e)}});
    p.stdin.end(JSON.stringify(data));
  });
}
test("real competing process CAS applies only one reviewed head update; fresh reopen preserves winner",async t=>{
  const {registry:r,authority:a,path}=fixture(t);a.edit(r,version(null));const current=r.readHead(scope,"guide");
  const left=input(r,version(current,{...document,markdown:"Left revision"}),"left"),right=input(r,version(current,{...document,markdown:"Right revision"}),"right");
  const results=await Promise.all([run(path,left),run(path,right)]);
  assert.equal(results.filter(x=>x.ok).length,1);assert.equal(results.find(x=>!x.ok)?.error,"Skill registry conflict");
  const head=r.readHead(scope,"guide");assert.equal(head?.revision,2);assert.deepEqual(results.find(x=>x.ok)?.result,{kind:"version",skill:"guide",...head});
});
test("real abrupt process exit after durable commit, same reviewed receipt recovered without repeating edit",t=>{
  const {registry:r,authority:a,path,db}=fixture(t),i=version(null),request=input(r,i,"lost");
  const child=spawnSync(process.execPath,[worker,path,"lost-response"],{input:JSON.stringify(request),timeout:10000,encoding:"utf8"});
  assert.equal(child.status,37);db.close();const reopened=open(path,a.broker);
  try{
    const receipt=reopened.registry.apply(scope,i,request.reviewId,request.digest,request.receiptKey);
    assert.equal(receipt.revision,1);assert.equal(reopened.registry.readHead(scope,"guide")?.digest,receipt.digest);
    assert.equal(reopened.db.prepare("SELECT count(*) AS n FROM receipt").get()?.n,1);
  }finally{reopened.db.close();}
});
