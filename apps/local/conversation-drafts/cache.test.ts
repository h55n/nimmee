import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {createHash} from "node:crypto";
import {mkdtempSync,rmSync,readFileSync,existsSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {spawn,spawnSync} from "node:child_process";
import {DraftCache,DraftError,type DraftScope} from "./cache.ts";
import {scope,scopeEquals,authorityFixture,connect} from "./fixture.ts";
const worker=fileURLToPath(new URL("worker.ts",import.meta.url));
const fail=(code:string)=>(e:unknown)=>e instanceof DraftError&&e.code===code&&e.message==="Draft cache "+code;
function fixture(t:TestContext){
  const dir=mkdtempSync(join(tmpdir(),"nimmee-encrypted-draft-")),path=join(dir,"draft.sqlite");
  const a=authorityFixture(),{cache,db}=connect(path,a.broker);
  t.after(()=>{if(db.isOpen)db.close();a.raw.fill(0);rmSync(dir,{recursive:true,force:true})});
  return {a,cache,db,path};
}
test("exact UTF-8 Unicode text, empty text and explicit clear survive restart without merging stale input",t=>{
  const {cache:c,db,a,path}=fixture(t),text="\uFEFFSynthetic draft\r\nNested list: • नमस्ते 🧱 e\u0301";
  assert.equal(c.read(scope),null);assert.deepEqual(c.save(scope,null,text,"first"),{revision:1,cleared:false});
  db.close();const other=connect(path,a.broker);
  try{
    assert.deepEqual(other.cache.read(scope),{revision:1,text});
    assert.throws(()=>other.cache.save(scope,null,"stale","stale"),fail("conflict"));
    assert.deepEqual(other.cache.save(scope,1,"","empty"),{revision:2,cleared:false});
    assert.deepEqual(other.cache.read(scope),{revision:2,text:""});
    assert.deepEqual(other.cache.clear(scope,2,"clear"),{revision:3,cleared:true});
    assert.deepEqual(other.cache.read(scope),{revision:3,text:null});
    assert.throws(()=>other.cache.save(scope,1,"old","after-clear"),fail("conflict"));
  }finally{other.db.close();}
});
test("actual SQLite main/WAL contain no plaintext text, receipt identifier, raw key or unkeyed text digest; committed nonces differ",t=>{
  const {cache:c,db,a,path}=fixture(t),text="Fictional long content marker for offline encrypted note 123456789",receipt="synthetic-receipt-marker-long";
  c.save(scope,null,text,receipt);c.save(scope,1,text,receipt+"-next");
  const rows=db.prepare("SELECT nonce,command_hash,receipt_hash FROM receipt ORDER BY revision").all();
  assert.equal(rows.length,2);assert.equal((rows[0].nonce as Uint8Array).length,12);assert.notDeepEqual(rows[0].nonce,rows[1].nonce);
  const forbidden=[Buffer.from(text),Buffer.from(receipt),a.raw,Buffer.from(createHash("sha256").update(text).digest("hex"))];
  for(const suffix of ["","-wal","-shm"]){const p=path+suffix;if(existsSync(p)){const bytes=readFileSync(p);for(const f of forbidden)assert.equal(bytes.includes(f),false);}}
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");const main=readFileSync(path);for(const f of forbidden)assert.equal(main.includes(f),false);
  const row=db.prepare("SELECT nonce,cipher,tag FROM draft").get()!;
  assert.equal((row.cipher as Uint8Array).length,Buffer.byteLength(text)+1);assert.equal((row.tag as Uint8Array).length,16);
});
test("exact receipt replay returns original metadata after later change; conflicting receipt cannot overwrite",t=>{
  const {cache:c,db}=fixture(t),first=c.save(scope,null,"first","key-a");
  c.save(scope,1,"second","key-b");
  assert.deepEqual(c.save(scope,null,"first","key-a"),first);
  assert.throws(()=>c.save(scope,null,"changed","key-a"),fail("conflict"));
  assert.throws(()=>c.save(scope,1,"first","key-a"),fail("conflict"));
  assert.throws(()=>c.clear(scope,null,"key-a"),fail("conflict"));
  assert.deepEqual(c.read(scope),{revision:2,text:"second"});assert.equal(db.prepare("SELECT count(*) AS n FROM receipt").get()?.n,2);
});
test("each current workspace, member, device, thread, epoch and authority revision is isolated; old ciphertext remains separate",t=>{
  const {cache:c,db,a}=fixture(t);c.save(scope,null,"private original","same-receipt");
  const otherScopes=[{...scope,workspace:"w2"},{...scope,member:"m2"},{...scope,device:"d2"},{...scope,thread:"t2"},{...scope,epoch:2},{...scope,authorityRevision:2}];
  for(let j=0;j<otherScopes.length;j++){
    const other=otherScopes[j];assert.throws(()=>c.read(other),fail("unavailable"));
    a.setScope(other);assert.equal(c.read(other),null);
    assert.deepEqual(c.save(other,null,"new "+j,"same-receipt"),{revision:1,cleared:false});
    assert.throws(()=>c.read(scope),fail("unavailable"));assert.equal(c.read(other)?.text,"new "+j);
    a.setScope(scope);assert.deepEqual(c.read(scope),{revision:1,text:"private original"});
  }
  assert.equal(db.prepare("SELECT count(*) AS n FROM draft").get()?.n,7);
});
test("revoked and read-only authority fail closed before key lookup and cannot replay an old receipt",t=>{
  const {cache:c,a,db}=fixture(t);c.save(scope,null,"draft","first");
  a.setActive(false);const before=a.keyCalls();
  assert.throws(()=>c.read(scope),fail("unavailable"));assert.throws(()=>c.save(scope,null,"draft","first"),fail("unavailable"));
  assert.equal(a.keyCalls(),before);
  a.setActive(true);a.setReadOnly(true);assert.deepEqual(c.read(scope),{revision:1,text:"draft"});
  const after=a.keyCalls();assert.throws(()=>c.clear(scope,1,"clear"),fail("unavailable"));assert.equal(a.keyCalls(),after);
  assert.equal(db.prepare("SELECT count(*) AS n FROM receipt").get()?.n,1);
});
test("wrong key material or key version cannot read, overwrite or recover receipt; restored authorized key can read",t=>{
  const {cache:c,a,db}=fixture(t);c.save(scope,null,"preserve this draft","first");
  const before=db.prepare("SELECT * FROM draft").get();
  for(const k of [a.replacement(),a.replacement("fixture-key-v2"),null]){
    a.setKey(k);assert.throws(()=>c.read(scope),fail("unavailable"));
    assert.throws(()=>c.save(scope,1,"replacement","second"),fail("unavailable"));
    assert.throws(()=>c.save(scope,null,"preserve this draft","first"),fail("unavailable"));
    assert.deepEqual(db.prepare("SELECT * FROM draft").get(),before);
  }
  a.setKey(a.original);assert.deepEqual(c.read(scope),{revision:1,text:"preserve this draft"});
});
test("authenticated data rejects ciphertext, nonce, tag, revision and cross-scope transplantation",t=>{
  const {cache:c,a,db}=fixture(t);c.save(scope,null,"original","r1");
  const original=db.prepare("SELECT * FROM draft").get()!;
  const alter=(v:Uint8Array)=>{const b=Buffer.from(v);b[0]^=1;return b;};
  for(const [col,val] of [["cipher",alter(original.cipher as Uint8Array)],["nonce",alter(original.nonce as Uint8Array)],["tag",alter(original.tag as Uint8Array)],["revision",2]] as const){
    // Only literal test column names enter this isolated fixture SQL.
    db.prepare("UPDATE draft SET "+col+"=?").run(val);
    assert.throws(()=>c.read(scope),fail("unavailable"));assert.throws(()=>c.save(scope,1,"overwrite","r2"),fail("unavailable"));
    db.prepare("UPDATE draft SET "+col+"=?").run(original[col]!);
  }
  const other={...scope,thread:"second-thread"};a.setScope(other);c.save(other,null,"second","r1");
  const second=db.prepare("SELECT * FROM draft WHERE scope_hash<>?").get(original.scope_hash)!;
  db.prepare("UPDATE draft SET nonce=?,cipher=?,tag=? WHERE scope_hash=?").run(original.nonce!,original.cipher!,original.tag!,second.scope_hash!);
  assert.throws(()=>c.read(other),fail("unavailable"));
  db.prepare("UPDATE draft SET nonce=?,cipher=?,tag=? WHERE scope_hash=?").run(second.nonce!,second.cipher!,second.tag!,second.scope_hash!);
  assert.deepEqual(c.read(other),{revision:1,text:"second"});
});
test("receipt metadata authentication and current-envelope consistency reject isolated tampering and partial rollback",t=>{
  const {cache:c,db}=fixture(t);c.save(scope,null,"old","old-receipt");const old=db.prepare("SELECT * FROM draft").get()!;
  c.save(scope,1,"latest","latest-receipt");const latest=db.prepare("SELECT * FROM draft").get()!,receipt=db.prepare("SELECT * FROM receipt WHERE revision=2").get()!;
  db.prepare("UPDATE receipt SET cleared=1 WHERE revision=2").run();
  assert.throws(()=>c.read(scope),fail("unavailable"));
  db.prepare("UPDATE receipt SET cleared=? WHERE revision=2").run(receipt.cleared!);
  db.prepare("UPDATE receipt SET result_hash=? WHERE revision=1").run("0".repeat(64));
  assert.throws(()=>c.save(scope,null,"old","old-receipt"),fail("unavailable"));
  assert.deepEqual(c.read(scope),{revision:2,text:"latest"});
  db.prepare("UPDATE draft SET key_id=?,revision=?,nonce=?,cipher=?,tag=?").run(old.key_id!,old.revision!,old.nonce!,old.cipher!,old.tag!);
  assert.throws(()=>c.read(scope),fail("unavailable"));
  db.prepare("UPDATE draft SET key_id=?,revision=?,nonce=?,cipher=?,tag=?").run(latest.key_id!,latest.revision!,latest.nonce!,latest.cipher!,latest.tag!);
  assert.deepEqual(c.read(scope),{revision:2,text:"latest"});
});
test("revocation or key rotation at final check rolls back row and receipt; denied read releases no text",t=>{
  const dir=mkdtempSync(join(tmpdir(),"nimmee-draft-revoke-")),path=join(dir,"draft.sqlite"),a=authorityFixture();
  let mode="normal",checks=0,keys=0;
  const {db,cache:c}=connect(path,{
    current:s=>scopeEquals(s,scope)&&(mode!=="revoke"||++checks<3),
    key:()=>mode==="rotate"&&++keys===2?a.replacement():a.original,
  });
  t.after(()=>{db.close();a.raw.fill(0);rmSync(dir,{recursive:true,force:true})});
  mode="revoke";assert.throws(()=>c.save(scope,null,"not committed","r1"),fail("unavailable"));
  mode="normal";assert.equal(c.read(scope),null);assert.equal(db.prepare("SELECT count(*) AS n FROM receipt").get()?.n,0);
  mode="rotate";assert.throws(()=>c.save(scope,null,"not committed","r1"),fail("unavailable"));
  mode="normal";assert.equal(c.read(scope),null);c.save(scope,null,"committed","r1");
  checks=0;mode="revoke";assert.throws(()=>c.read(scope),fail("unavailable"));
  mode="normal";assert.deepEqual(c.read(scope),{revision:1,text:"committed"});
});
test("failure after encrypted write but before receipt commits neither; retry succeeds once",t=>{
  const {cache:c,db}=fixture(t);
  db.exec("CREATE TRIGGER fixture_failure BEFORE INSERT ON receipt BEGIN SELECT RAISE(ABORT,'fixture'); END");
  assert.throws(()=>c.save(scope,null,"draft","receipt"),fail("unavailable"));assert.equal(c.read(scope),null);
  db.exec("DROP TRIGGER fixture_failure");const r=c.save(scope,null,"draft","receipt");
  assert.deepEqual(c.save(scope,null,"draft","receipt"),r);assert.equal(db.prepare("SELECT count(*) AS n FROM receipt").get()?.n,1);
});
test("invalid scope, Unicode, receipt and expected revisions rejected, exact UTF8 maximum accepted",t=>{
  const {cache:c}=fixture(t);
  assert.throws(()=>c.read({...scope,extra:"unexpected"} as DraftScope),fail("invalid"));
  assert.throws(()=>c.read({...scope,epoch:0}),fail("invalid"));
  assert.throws(()=>c.save(scope,0,"a","a"),fail("invalid"));
  assert.throws(()=>c.save(scope,null,"a","receipt\n"),fail("invalid"));
  for(const v of ["🧱".repeat(16_385),"\uD800","contains\u0000nul"])assert.throws(()=>c.save(scope,null,v,"a"),fail("invalid"));
  const max="🧱".repeat(16_384);assert.deepEqual(c.save(scope,null,max,"max"),{revision:1,cleared:false});
  assert.equal(c.read(scope)?.text,max);
});
test("foreign SQLite bytes and settings remain unchanged; attached or altered private schema refused",t=>{
  const dir=mkdtempSync(join(tmpdir(),"nimmee-draft-foreign-")),path=join(dir,"db"),a=authorityFixture();
  const foreign=new DatabaseSync(path);t.after(()=>{if(foreign.isOpen)foreign.close();a.raw.fill(0);rmSync(dir,{recursive:true,force:true})});
  foreign.exec("CREATE TABLE sqliteMetadata(v TEXT); INSERT INTO sqliteMetadata VALUES('keep')");
  const bytes=readFileSync(path),before=foreign.prepare("PRAGMA journal_mode").get();
  assert.throws(()=>new DraftCache(foreign,a.broker),fail("incompatible_database"));
  assert.deepEqual(readFileSync(path),bytes);assert.deepEqual(foreign.prepare("PRAGMA journal_mode").get(),before);
  const db=new DatabaseSync(":memory:");try{
    db.exec("ATTACH ':memory:' AS other");assert.throws(()=>new DraftCache(db,a.broker),fail("private_database_required"));
    db.exec("DETACH other");new DraftCache(db,a.broker);db.exec("CREATE TABLE other(v TEXT)");
    assert.throws(()=>new DraftCache(db,a.broker),fail("incompatible_database"));
  }finally{db.close();}
});
function job(a:ReturnType<typeof authorityFixture>,expected:number|null,text:string,receipt:string){return {key:a.raw.toString("base64url"),expected,text,receipt};}
async function run(path:string,data:unknown):Promise<{ok:boolean;receipt?:{revision:number;cleared:boolean};error?:string}>{
  return new Promise((resolve,reject)=>{
    const proc=spawn(process.execPath,[worker,path,"save"],{stdio:["pipe","pipe","ignore"]});let result="";const timer=setTimeout(()=>proc.kill(),10000);
    proc.stdout.on("data",b=>result+=b);proc.on("error",e=>{clearTimeout(timer);reject(e)});
    proc.on("close",code=>{clearTimeout(timer);if(code!==0)reject(Error("fixture worker"));else try{resolve(JSON.parse(result))}catch(e){reject(e)}});
    proc.stdin.end(JSON.stringify(data));
  });
}
test("actual independent-process stale concurrent save has one winner; exact competing receipt has one durable revision",async t=>{
  const {cache:c,a,path,db}=fixture(t);c.save(scope,null,"base","initial");
  const results=await Promise.all([run(path,job(a,1,"left","left")),run(path,job(a,1,"right","right"))]);
  assert.equal(results.filter(x=>x.ok).length,1);assert.equal(results.find(x=>!x.ok)?.error,"Draft cache conflict");
  assert.ok(["left","right"].includes(c.read(scope)?.text??""));assert.equal(c.read(scope)?.revision,2);
  const same=job(a,2,"one result","same"),replayed=await Promise.all([run(path,same),run(path,same)]);
  assert.ok(replayed.every(x=>x.ok&&x.receipt?.revision===3));assert.deepEqual(c.read(scope),{revision:3,text:"one result"});
  assert.equal(db.prepare("SELECT count(*) AS n FROM receipt").get()?.n,3);
});
test("actual abrupt exit after committed write, same receipt restarts without a second revision",t=>{
  const {cache:c,a,db,path}=fixture(t);const result=spawnSync(process.execPath,[worker,path,"lost"],{input:JSON.stringify(job(a,null,"after exit","receipt")),encoding:"utf8",timeout:10000});
  assert.equal(result.status,37);db.close();const resumed=connect(path,a.broker);
  try{assert.deepEqual(resumed.cache.save(scope,null,"after exit","receipt"),{revision:1,cleared:false});
    assert.deepEqual(resumed.cache.read(scope),{revision:1,text:"after exit"});assert.equal(resumed.db.prepare("SELECT count(*) AS n FROM receipt").get()?.n,1);}
  finally{resumed.db.close();}
});
test("receipt cap preserves latest encrypted draft and does not evict prior exact replay evidence",t=>{
  const {cache:c}=fixture(t);const first=c.save(scope,null,"initial","first");
  for(let i=1;i<256;i++)c.save(scope,i,"Revision "+i,"receipt-"+i);
  assert.throws(()=>c.save(scope,256,"overflow","overflow"),fail("capacity"));
  assert.deepEqual(c.read(scope),{revision:256,text:"Revision 255"});
  assert.deepEqual(c.save(scope,null,"initial","first"),first);
});
