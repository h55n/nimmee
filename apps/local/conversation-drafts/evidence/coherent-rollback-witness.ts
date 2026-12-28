import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {constants,copyFileSync,existsSync,mkdtempSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DraftError,type DraftValue} from "../cache.ts";
import {authorityFixture,connect,scope} from "../fixture.ts";

const digest=(path:string)=>createHash("sha256").update(readFileSync(path)).digest("hex");
const denied=(e:unknown)=>e instanceof DraftError&&e.code==="unavailable"&&e.message==="Draft cache unavailable";
const originalText="synthetic encrypted revision one";
const currentText="synthetic encrypted revision two";
const a=authorityFixture();
const dir=mkdtempSync(join(tmpdir(),"nimmee-coherent-draft-rollback-"));
const live=join(dir,"live.sqlite"),snapshot=join(dir,"closed-revision-one.sqlite"),partial=join(dir,"partial-replay.sqlite");
function closed(path:string){
  assert.equal(existsSync(path+"-wal"),false,"fixture must be closed and fully checkpointed");
}
function withCache<T>(path:string,fn:(v:ReturnType<typeof connect>)=>T):T{
  const state=connect(path,a.broker);
  try{return fn(state);}finally{state.db.close();}
}
function counts(path:string){
  return withCache(path,({db})=>({drafts:db.prepare("SELECT count(*) AS n FROM main.draft").get()?.n,
    receipts:db.prepare("SELECT count(*) AS n FROM main.receipt").get()?.n}));
}
function equalsDraft(value:DraftValue|null,revision:number,text:string){
  assert.equal(value?.revision,revision);assert.equal(value?.text===text,true,"synthetic text equality");
}
let stage="closed-snapshot-creation";
try{
  const envelope=withCache(live,({cache,db})=>{
    assert.equal(cache.read(scope),null);
    assert.deepEqual(cache.save(scope,null,originalText,"synthetic-receipt-one"),{revision:1,cleared:false});
    equalsDraft(cache.read(scope),1,originalText);
    const row=db.prepare("SELECT revision,key_id,nonce,cipher,tag FROM main.draft").get();
    assert.ok(row);return row;
  });
  closed(live);const firstHash=digest(live);
  copyFileSync(live,snapshot,constants.COPYFILE_EXCL);assert.equal(digest(snapshot),firstHash);
  stage="newer-live-revision";
  withCache(live,({cache})=>{
    equalsDraft(cache.read(scope),1,originalText);
    assert.deepEqual(cache.save(scope,1,currentText,"synthetic-receipt-two"),{revision:2,cleared:false});
  });
  closed(live);const secondHash=digest(live);assert.notEqual(secondHash,firstHash);
  withCache(live,({cache})=>equalsDraft(cache.read(scope),2,currentText));
  assert.deepEqual(counts(live),{drafts:1,receipts:2});
  closed(live);assert.equal(digest(snapshot),firstHash,"the older database copy must remain exact");
  stage="authentic-old-snapshot";
  const {oldValue,authenticRejected}=withCache(snapshot,({cache})=>{
    let oldValue:DraftValue|null=null,authenticRejected=false;
    try{oldValue=cache.read(scope);}catch(e){if(!denied(e))throw e;authenticRejected=true;}
    stage="foreign-and-revoked-scope-controls";
    let before=a.keyCalls();
    const foreign={...scope,workspace:"synthetic-other-workspace"};
    assert.throws(()=>cache.read(foreign),denied);assert.equal(a.keyCalls(),before);
    a.setScope(foreign);
    try{assert.equal(cache.read(foreign),null);assert.throws(()=>cache.read(scope),denied);}
    finally{a.setScope(scope);}
    a.setActive(false);before=a.keyCalls();
    try{assert.throws(()=>cache.read(scope),denied);assert.equal(a.keyCalls(),before);}
    finally{a.setActive(true);}
    stage="wrong-key-material-and-version-controls";
    for(const key of [a.replacement(),{id:"synthetic-other-key-version",material:a.original.material}]){
      a.setKey(key);try{assert.throws(()=>cache.read(scope),denied);}finally{a.setKey(a.original);}
    }
    return {oldValue,authenticRejected};
  });
  closed(snapshot);assert.equal(digest(snapshot),firstHash,"controls must not alter the authentic snapshot");
  assert.deepEqual(counts(snapshot),{drafts:1,receipts:1});closed(snapshot);
  stage="partial-envelope-control";
  copyFileSync(live,partial,constants.COPYFILE_EXCL);assert.equal(digest(partial),digest(live));
  withCache(partial,({db,cache})=>{
    equalsDraft(cache.read(scope),2,currentText);
    assert.equal(db.prepare("UPDATE main.draft SET revision=?,key_id=?,nonce=?,cipher=?,tag=?").run(
      envelope.revision,envelope.key_id,envelope.nonce,envelope.cipher,envelope.tag).changes,1);
    assert.equal(db.prepare("SELECT count(*) AS n FROM main.receipt").get()?.n,2);
    assert.throws(()=>cache.read(scope),denied);
  });
  closed(partial);withCache(partial,({cache})=>assert.throws(()=>cache.read(scope),denied));closed(partial);
  stage="live-copy-integrity";
  withCache(live,({cache})=>equalsDraft(cache.read(scope),2,currentText));closed(live);
  assert.deepEqual(counts(live),{drafts:1,receipts:2});closed(live);
  assert.equal(digest(live),secondHash,"the newer live fixture must remain intact");
  const rollbackRecovered=oldValue!==null&&oldValue.revision===1&&oldValue.text===originalText;
  assert.equal(rollbackRecovered||authenticRejected||oldValue===null,true,"unexpected authentic rollback result");
  const couldNotReadOld=!rollbackRecovered;
  console.log(JSON.stringify({witness:"coherent-encrypted-draft-rollback",
    outcome:rollbackRecovered?"KNOWN_LIMITATION_OBSERVED":"AUTHENTIC_OLD_DRAFT_NOT_RETURNED_IN_THIS_FIXTURE",
    securityAcceptanceComplete:false,originalRevision:1,newerLiveRevision:2,oldAuthenticDraftReturned:rollbackRecovered,
    oldAuthenticReadDenied:authenticRejected,oldAuthenticReadReturnedNull:couldNotReadOld&&!authenticRejected,
    snapshotByteExactBeforeRead:true,snapshotUnchangedAfterControls:true,newerLiveUnchanged:true,
    draftRecordsInSnapshot:1,receiptRecordsInSnapshot:1,receiptRecordsInNewerLive:2,
    controls:{foreignScopeDeniedBeforeKeyLookup:true,authorizedForeignWorkspaceEmpty:true,revokedScopeDeniedBeforeKeyLookup:true,
      wrongMaterialDenied:true,wrongKeyVersionDenied:true,partialOldEnvelopeWithNewerReceiptsDenied:true,partialDenialSurvivesReopen:true},
    fixtureCount:3,retainedSyntheticDatabases:true,firstEncryptedDatabaseSHA256:firstHash,secondEncryptedDatabaseSHA256:secondHash}));
  process.exitCode=rollbackRecovered?2:0;
}catch{
  console.error(JSON.stringify({witness:"coherent-encrypted-draft-rollback",outcome:"INCONCLUSIVE_CONTROL_FAILURE",stage,securityAcceptanceComplete:false}));
  process.exitCode=1;
}finally{a.raw.fill(0);}
