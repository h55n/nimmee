import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {generateKeyPairSync,randomBytes,createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {spawn,spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {PairingProofStore,PairingError,signingBytes,type Challenge} from "./proof.ts";
import {scope,connect,candidate} from "./fixture.ts";
const worker=fileURLToPath(new URL("./worker.ts",import.meta.url));
function fixture(t:TestContext){
  const dir=mkdtempSync(join(tmpdir(),"nimmee-pair-proof-")),path=join(dir,"pair.sqlite");
  let now=100;const {db,store}=connect(path,()=>now);
  store.installScope(scope,true);
  t.after(()=>{if(db.isOpen)db.close();rmSync(dir,{recursive:true,force:true})});
  return {db,store,path,clock:(x:number)=>now=x};
}
const fails=(code:string)=>(e:unknown)=>e instanceof PairingError&&e.code===code&&e.message==="Pairing proof "+code;
function challenge(a:PairingProofStore,device="new-device"){
  const k=candidate(),c=a.begin(scope,device,k.key);
  return {c,signature:k.proof(c),k};
}
test("standard Ed25519 possession and human-reviewed confirmation, single consume and authorized receipt lookup",t=>{
  const {store:a}=fixture(t);const {c,signature}=challenge(a);
  const review=a.inspectChallenge(scope,c.challengeId);assert.equal(review.status,"pending");
  assert.equal(review.keyFingerprint,c.keyFingerprint);assert.equal(review.reviewDigest,c.reviewDigest);assert.equal("token" in review,false);
  assert.throws(()=>a.consume(scope,c.challengeId,c.token,signature),fails("unavailable"));
  a.confirm(scope,c.challengeId,c.reviewDigest);a.confirm(scope,c.challengeId,c.reviewDigest);
  const receipt=a.consume(scope,c.challengeId,c.token,signature);
  assert.equal(receipt.candidateDevice,"new-device");assert.equal(receipt.verifiedAt,100);
  assert.equal(receipt.reviewDigest,c.reviewDigest);assert.equal("token" in receipt,false);assert.deepEqual(a.inspectReceipt(scope,c.challengeId),receipt);
  assert.throws(()=>a.consume(scope,c.challengeId,c.token,signature),fails("unavailable"));
  assert.throws(()=>a.revoke(scope,c.challengeId),fails("unavailable"));
});
test("persist only challenge digest; plaintext token and candidate signature are absent from SQLite storage",t=>{
  const {db,store:a,path}=fixture(t);const {c,signature}=challenge(a);
  const row=db.prepare("SELECT token_hash FROM challenge").get();
  assert.equal(row?.token_hash,createHash("sha256").update(Buffer.from(c.token,"base64url")).digest("hex"));
  a.confirm(scope,c.challengeId,c.reviewDigest);a.consume(scope,c.challengeId,c.token,signature);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  const raw=readFileSync(path);
  assert.equal(raw.includes(Buffer.from(c.token)),false);
  assert.equal(raw.includes(Buffer.from(signature)),false);
  assert.equal(raw.includes(Buffer.from(c.token,"base64url")),false);
});
test("wrong signature, changed token, swapped challenge and changed review digest fail without consuming",t=>{
  const {store:a}=fixture(t),{c,signature}=challenge(a),other=challenge(a,"other-device");
  assert.throws(()=>a.confirm(scope,c.challengeId,"0".repeat(64)),fails("unavailable"));
  a.confirm(scope,c.challengeId,c.reviewDigest);a.confirm(scope,other.c.challengeId,other.c.reviewDigest);
  assert.throws(()=>a.consume(scope,c.challengeId,c.token,other.k.proof(c)),fails("unavailable"));
  assert.throws(()=>a.consume(scope,c.challengeId,randomBytes(32).toString("base64url"),signature),fails("unavailable"));
  assert.throws(()=>a.consume(scope,other.c.challengeId,c.token,signature),fails("unavailable"));
  assert.throws(()=>a.consume(scope,c.challengeId,c.token,signature+"="),fails("unavailable"));
  assert.equal(a.inspectChallenge(scope,c.challengeId).status,"confirmed");
  assert.equal(a.consume(scope,c.challengeId,c.token,signature).candidateDevice,c.candidateDevice);
});
test("canonical transcript binds every candidate and reviewed scope field",t=>{
  const {store:a}=fixture(t),{c,k}=challenge(a);
  for(const changed of [{...c,candidateDevice:"different"},{...c,keyFingerprint:"f".repeat(64)},{...c,reviewDigest:"f".repeat(64)},
    {...c,scope:{...c.scope,revision:2}},{...c,expiresAt:c.expiresAt+1},{...c,token:randomBytes(32).toString("base64url")}])
    assert.throws(()=>signingBytes(changed),fails("invalid"));
  const wrong=generateKeyPairSync("x25519").publicKey.export({type:"spki",format:"der"}).toString("base64url");
  assert.throws(()=>a.begin(scope,"other",wrong),fails("invalid"));
  assert.throws(()=>a.begin(scope,"other",k.key+"="),fails("invalid"));
  assert.throws(()=>a.begin(scope,scope.confirmer,k.key),fails("invalid"));
});
test("current workspace/member/confirmer/epoch/revision scope is necessary for every preview, confirmation and receipt",t=>{
  const {store:a}=fixture(t),{c,signature}=challenge(a);
  const changes=[{...scope,workspace:"other-workspace"},{...scope,member:"other-member"},{...scope,confirmer:"other-device"},{...scope,epoch:2},{...scope,revision:2}];
  for(const x of changes){
    if(x.epoch===scope.epoch&&x.revision===scope.revision)a.installScope(x,true);
    assert.throws(()=>a.inspectChallenge(x,c.challengeId),fails("unavailable"));
    assert.throws(()=>a.confirm(x,c.challengeId,c.reviewDigest),fails("unavailable"));
    assert.throws(()=>a.consume(x,c.challengeId,c.token,signature),fails("unavailable"));
  }
  a.confirm(scope,c.challengeId,c.reviewDigest);a.consume(scope,c.challengeId,c.token,signature);
  for(const x of changes)assert.throws(()=>a.inspectReceipt(x,c.challengeId),fails("unavailable"));
});
test("candidate device and key cannot create another active/verified proof in the same workspace epoch",t=>{
  const {store:a}=fixture(t),{c,signature,k}=challenge(a);
  const other={...scope,member:"other-member",confirmer:"other-approver"};a.installScope(other,true);
  assert.throws(()=>a.begin(other,c.candidateDevice,candidate().key),fails("unavailable"));
  assert.throws(()=>a.begin(other,"different-device",k.key),fails("unavailable"));
  a.confirm(scope,c.challengeId,c.reviewDigest);a.consume(scope,c.challengeId,c.token,signature);
  assert.throws(()=>a.begin(scope,c.candidateDevice,candidate().key),fails("unavailable"));
});
test("revocation and monotone scope revision fence old proofs and receipts after restart",t=>{
  const {db,path,store:a}=fixture(t),{c,signature}=challenge(a);
  a.confirm(scope,c.challengeId,c.reviewDigest);a.revokeScope(scope);
  assert.throws(()=>a.consume(scope,c.challengeId,c.token,signature),fails("unavailable"));
  assert.throws(()=>a.installScope(scope,true),fails("unavailable"));
  db.close();const second=connect(path,()=>100);
  try{
    assert.throws(()=>second.store.inspectChallenge(scope,c.challengeId),fails("unavailable"));
    const newer={...scope,revision:2};second.store.installScope(newer,true);
    const k=candidate(),fresh=second.store.begin(newer,c.candidateDevice,k.key);
    assert.throws(()=>second.store.confirm(scope,fresh.challengeId,fresh.reviewDigest),fails("unavailable"));
    second.store.confirm(newer,fresh.challengeId,fresh.reviewDigest);const receipt=second.store.consume(newer,fresh.challengeId,fresh.token,k.proof(fresh));
    assert.equal(receipt.candidateDevice,c.candidateDevice);
    const epoch={...scope,epoch:2};second.store.installScope(epoch,true);
    assert.throws(()=>second.store.inspectReceipt(newer,fresh.challengeId),fails("unavailable"));
  }finally{second.db.close();}
});
test("expiry is exclusive, persisted clock cannot regress, expired candidates may start a fresh challenge",t=>{
  const {store:a,clock}=fixture(t),{c,signature,k}=challenge(a);
  a.confirm(scope,c.challengeId,c.reviewDigest);
  clock(c.expiresAt-1);assert.equal(a.inspectChallenge(scope,c.challengeId).status,"confirmed");
  clock(c.expiresAt);assert.throws(()=>a.consume(scope,c.challengeId,c.token,signature),fails("unavailable"));
  assert.equal(a.inspectChallenge(scope,c.challengeId).status,"expired");
  clock(c.expiresAt-1);assert.throws(()=>a.confirm(scope,c.challengeId,c.reviewDigest),fails("clock_regression"));
  clock(c.expiresAt);const fresh=a.begin(scope,c.candidateDevice,k.key);assert.notEqual(fresh.challengeId,c.challengeId);
  assert.throws(()=>a.confirm(scope,c.challengeId,c.reviewDigest),fails("unavailable"));
});
test("per-authority live cap and revoked challenge proof deny; no evictions",t=>{
  const {store:a}=fixture(t);
  const requests=Array.from({length:8},(_,i)=>challenge(a,"device-"+i));
  assert.throws(()=>challenge(a,"overflow"),fails("capacity"));
  const {c,signature}=requests[0];a.confirm(scope,c.challengeId,c.reviewDigest);a.revoke(scope,c.challengeId);
  assert.throws(()=>a.consume(scope,c.challengeId,c.token,signature),fails("unavailable"));
  assert.equal(a.inspectChallenge(scope,c.challengeId).status,"revoked");
  assert.ok(challenge(a,"fresh-device").c.challengeId);
});
test("foreign SQLite schema, attachment and altered owned schema fail before modifying data",()=>{
  const foreign=new DatabaseSync(":memory:");
  try{
    foreign.exec("CREATE TABLE sqliteMetadata(n TEXT); INSERT INTO sqliteMetadata VALUES('keep')");
    assert.throws(()=>new PairingProofStore(foreign,()=>100),fails("incompatible_database"));
    assert.equal(foreign.prepare("SELECT n FROM sqliteMetadata").get()?.n,"keep");
    assert.equal(foreign.prepare("PRAGMA application_id").get()?.application_id,0);
    assert.equal(foreign.prepare("PRAGMA user_version").get()?.user_version,0);
  }finally{foreign.close();}
  const db=new DatabaseSync(":memory:");try{
    db.exec("ATTACH ':memory:' AS other");
    assert.throws(()=>new PairingProofStore(db,()=>100),fails("private_database_required"));
    db.exec("DETACH other");new PairingProofStore(db,()=>100);
    db.exec("CREATE TABLE foreign_data(n TEXT)");
    assert.throws(()=>new PairingProofStore(db,()=>100),fails("incompatible_database"));
  }finally{db.close();}
});
test("failed verification state write rolls back completely; only a later valid consume can create a receipt",t=>{
  const {db,store:a}=fixture(t),{c,signature}=challenge(a);
  a.confirm(scope,c.challengeId,c.reviewDigest);
  db.exec("CREATE TRIGGER fail_verify BEFORE UPDATE ON challenge WHEN NEW.status='verified' BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");
  assert.throws(()=>a.consume(scope,c.challengeId,c.token,signature),fails("unavailable"));
  assert.equal(a.inspectChallenge(scope,c.challengeId).status,"confirmed");
  assert.throws(()=>a.inspectReceipt(scope,c.challengeId),fails("unavailable"));
  db.exec("DROP TRIGGER fail_verify;");
  const receipt=a.consume(scope,c.challengeId,c.token,signature);assert.equal(receipt.candidateDevice,c.candidateDevice);
  assert.throws(()=>a.consume(scope,c.challengeId,c.token,signature),fails("unavailable"));
});
function input(c:Challenge,signature:string){return JSON.stringify({id:c.challengeId,token:c.token,signature});}
async function run(path:string,data:string):Promise<{ok:boolean;receipt?:string;reason?:string}>{
  return new Promise((resolve,reject)=>{
    const proc=spawn(process.execPath,[worker,path,"consume"],{stdio:["pipe","pipe","ignore"]});let result="";
    proc.stdout.on("data",b=>result+=b);const timer=setTimeout(()=>proc.kill(),8000);
    proc.on("error",e=>{clearTimeout(timer);reject(e)});
    proc.on("close",code=>{clearTimeout(timer);if(code!==0)reject(Error("fixture_worker"));else try{resolve(JSON.parse(result))}catch(e){reject(e)}});
    proc.stdin.end(data);
  });
}
test("two independent processes racing the exact proof persist exactly one verification",async t=>{
  const {path,store:a}=fixture(t),{c,signature}=challenge(a);a.confirm(scope,c.challengeId,c.reviewDigest);
  const data=input(c,signature),results=await Promise.all([run(path,data),run(path,data)]);
  assert.equal(results.filter(x=>x.ok).length,1);assert.equal(results.filter(x=>x.reason==="Pairing proof unavailable").length,1);
  assert.equal(a.inspectReceipt(scope,c.challengeId).receiptDigest,results.find(x=>x.ok)?.receipt);
});
test("lost result after durable consume is recoverable by current confirmer, not reused by candidate",t=>{
  const {db,path,store:a}=fixture(t),{c,signature}=challenge(a);a.confirm(scope,c.challengeId,c.reviewDigest);db.close();
  const lost=spawnSync(process.execPath,[worker,path,"lost-result"],{input:input(c,signature),timeout:8000});
  assert.equal(lost.status,37);
  const second=connect(path,()=>100);try {
    assert.throws(()=>second.store.consume(scope,c.challengeId,c.token,signature),fails("unavailable"));
    const receipt=second.store.inspectReceipt(scope,c.challengeId);assert.equal(receipt.candidateDevice,c.candidateDevice);
    assert.equal(second.db.prepare("SELECT count(*) AS n FROM challenge WHERE status='verified'").get()?.n,1);
  }finally{second.db.close();}
});
