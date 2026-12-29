import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {existsSync,mkdtempSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {test} from "node:test";
import type {TestContext} from "node:test";
import {ArtifactIntake} from "../artifact-intake/service.ts";
import type {ArtifactAuthority,ArtifactReservation} from "../artifact-intake/service.ts";
import type {LocalMailDraftStore,Subject,DraftContent,AttachmentRef} from "../mail-drafts/index.ts";
import {reviewSelectedMailDraft,MailDraftReviewUnavailable} from "./index.ts";
import type {MailDraftReviewBinding,MailDraftReviewAuthorityRequest,CurrentMailDraftReviewAuthority} from "./index.ts";

const linux={skip:process.platform!=="linux"};
const owner:Subject=Object.freeze({workspaceId:"workspace-a",hostId:"host-a",actorId:"actor-a",provider:"mail-fixture",accountId:"account-a",authorityRevision:1,accountRevision:1});
const artifactAuthority:ArtifactAuthority=Object.freeze({workspaceId:owner.workspaceId,subjectId:owner.actorId,revision:"art-rev-a",expiresAt:10000,read:true,write:true});
const selectedId="draft-a",privateCanary="UNSELECTED_SYNTHETIC_DRAFT_CANARY";
const hash=(b:Uint8Array|string)=>createHash("sha256").update(b).digest("hex");
const opaque=(e:unknown)=>e instanceof MailDraftReviewUnavailable&&e.code==="unavailable"&&e.message==="Mail draft review unavailable"&&!Object.hasOwn(e,"cause");
const baseline:DraftContent={to:["primary@example.test"],cc:["copy@example.test"],bcc:["private@example.test"],subject:"Synthetic नमस्ते",body:"Fixture CRLF\r\nनमस्ते 😄",attachments:[]};
function stream(bytes:Uint8Array){return new ReadableStream<Uint8Array>({pull(c){c.enqueue(bytes);c.close();}},{highWaterMark:0});}
function bindFor(id=selectedId,expectedRevision=1):MailDraftReviewBinding{
  return Object.freeze({...owner,draftId:id,expectedRevision,draftStoreRef:"mail-store",artifactStoreRef:"artifact-store",
    artifactSessionRef:"artifact-session",artifactSubjectId:artifactAuthority.subjectId,artifactAuthorizationRevision:artifactAuthority.revision,selectionRevision:"selection-a"});
}

async function fixture(t:TestContext){
  const {openMailDraftStore}=await import("../mail-drafts/index.ts");
  const dir=mkdtempSync(join(tmpdir(),"nimmee-private-mail-review-")),mailPath=join(dir,"mail.sqlite"),artifactPath=join(dir,"artifact.sqlite");
  let draftStore=openMailDraftStore(mailPath,"create-new"),db=new DatabaseSync(artifactPath),actualAuthority:ArtifactAuthority|null=artifactAuthority;
  const session=Object.freeze({fixture:"artifact-session"});
  const makeArtifact=()=>new ArtifactIntake(db,token=>token===session?actualAuthority:null,()=>1);
  let artifactStore=makeArtifact();
  assert.equal(draftStore.control.syncFence({...owner,state:"active"}).status,"updated");
  const grantMap=new Map<string,string>();
  let binding=bindFor(),selected=true,readDraft=true,review=true,grantDraftStore:LocalMailDraftStore|undefined,grantArtifactStore:ArtifactIntake|undefined,grantSession:object|undefined;
  let hook:((r:MailDraftReviewAuthorityRequest)=>void)|undefined,override:((r:MailDraftReviewAuthorityRequest)=>unknown)|undefined;
  const calls:MailDraftReviewAuthorityRequest[]=[];
  function authorize(r:MailDraftReviewAuthorityRequest):CurrentMailDraftReviewAuthority|null{
    calls.push(r);assert.ok(Object.isFrozen(r)&&Object.isFrozen(r.binding)&&Object.isFrozen(r.refs)&&r.refs.every(Object.isFrozen));
    hook?.(r);if(override)return override(r) as CurrentMailDraftReviewAuthority|null;
    return {binding,draftStore:grantDraftStore??draftStore,artifactStore:grantArtifactStore??artifactStore,artifactSession:grantSession??session,
      selected,readDraft,review,grants:r.refs.map(ref=>({artifactId:ref.artifactId,digest:ref.digest,read:grantMap.get(ref.artifactId)===ref.digest}))};
  }
  async function addArtifact(content:string,type:ArtifactReservation["contentType"],key:string,ready=true){
    const bytes=Buffer.from(content),digest=hash(bytes),item=artifactStore.reserve(session,{requestKey:key,length:bytes.length,digest,contentType:type});
    await artifactStore.stage(session,item.id,stream(bytes));
    if(ready)artifactStore.complete(session,item.id);
    return {ref:{artifactId:item.id,digest},length:bytes.length,contentType:type};
  }
  function create(content:DraftContent,id=selectedId){
    const result=draftStore.drafts.create(owner,{id,key:"create-"+id,content});assert.equal(result.status,"saved");return id;
  }
  function rowDigest(){
    const mail=new DatabaseSync(mailPath,{readOnly:true});try{
      const rows=["mail_fence","mail_draft","mail_draft_receipt"].map(table=>mail.prepare("SELECT * FROM "+table+" ORDER BY 1,2,3,4,5").all());
      return hash(JSON.stringify([rows,db.prepare("SELECT * FROM artifact_intake_v1 ORDER BY id").all()]));
    }finally{mail.close();}
  }
  function durable(){return [mailPath,mailPath+"-wal",artifactPath,artifactPath+"-wal"].map(p=>existsSync(p)?hash(readFileSync(p)):null);}
  t.after(()=>{draftStore.close();if(db.isOpen)db.close();});
  return {mailPath,artifactPath,session,owner,calls,addArtifact,create,rowDigest,durable,authorize,
    get mail(){return draftStore;},get artifact(){return artifactStore;},
    allow(ref:AttachmentRef){grantMap.set(ref.artifactId,ref.digest);},revoke(ref:AttachmentRef){grantMap.delete(ref.artifactId);},
    setBinding(v:MailDraftReviewBinding){binding=v;},setSelected(v:boolean){selected=v;},setRead(v:boolean){readDraft=v;},setReview(v:boolean){review=v;},
    setDraftHandle(v:LocalMailDraftStore|undefined){grantDraftStore=v;},setArtifactHandle(v:ArtifactIntake|undefined){grantArtifactStore=v;},setSession(v:object|undefined){grantSession=v;},
    setHook(v:typeof hook){hook=v;},setOverride(v:typeof override){override=v;},setArtifactAuthority(v:ArtifactAuthority|null){actualAuthority=v;},
    invoke(b=binding){return reviewSelectedMailDraft(draftStore,artifactStore,session,b,authorize);},
    otherMail(){return openMailDraftStore(mailPath,"open-existing");},
    otherArtifact(){const other=new DatabaseSync(artifactPath);return {store:new ArtifactIntake(other,()=>artifactAuthority,()=>1),close:()=>other.close()};},
    reopen(){draftStore.close();db.close();draftStore=openMailDraftStore(mailPath,"open-existing");db=new DatabaseSync(artifactPath);artifactStore=makeArtifact();},
  };
}

test("actual private selected draft and two ready manifest items reopen exactly with no unrelated reads or byte exposure",linux,async t=>{
  const f=await fixture(t),a=await f.addArtifact("fixture attachment one","text/plain","a"),b=await f.addArtifact('{"fixture":"two"}',"application/json","b");
  const other=await f.addArtifact(privateCanary,"text/plain","other");
  const content={...baseline,attachments:[a.ref,b.ref]};
  f.create(content);f.create({...baseline,body:privateCanary,attachments:[other.ref]},"draft-other");
  f.allow(a.ref);f.allow(b.ref);
  f.reopen();const rows=f.rowDigest(),durable=f.durable(),mailReads:string[]=[],artifactReads:string[]=[];
  const originalMail=f.mail.drafts.read,originalArtifact=ArtifactIntake.prototype.read;
  f.mail.drafts.read=function(s,id){mailReads.push(String(id));return originalMail.call(this,s,id);};
  ArtifactIntake.prototype.read=function(token,id){artifactReads.push(String(id));return originalArtifact.call(this,token,id);};
  try{
    const result=f.invoke();
    assert.equal(result.kind,"private-mail-draft-review");assert.equal(result.draftId,selectedId);assert.equal(result.revision,1);
    assert.equal(hash(JSON.stringify([result.to,result.cc,result.bcc,result.subject,result.body]))===
      hash(JSON.stringify([content.to,content.cc,content.bcc,content.subject,content.body])),true);
    assert.equal(result.noRecipients,false);assert.deepEqual(result.account,{provider:owner.provider,accountId:owner.accountId});
    assert.equal(hash(JSON.stringify(result.attachments))===hash(JSON.stringify([
      {...a.ref,length:a.length,contentType:a.contentType,state:"ready"},{...b.ref,length:b.length,contentType:b.contentType,state:"ready"}])),true);
    assert.ok(result.attachments.every(item=>Object.keys(item).sort().join(",")==="artifactId,contentType,digest,length,state"));
    assert.equal(Object.keys(result).sort().join(","),"account,attachments,bcc,body,cc,draftId,kind,noRecipients,revision,subject,to");
    assert.ok(Object.isFrozen(result)&&Object.isFrozen(result.account)&&Object.isFrozen(result.to)&&Object.isFrozen(result.cc)&&Object.isFrozen(result.bcc)&&
      Object.isFrozen(result.attachments)&&result.attachments.every(Object.isFrozen));
    assert.equal(JSON.stringify(result).includes(privateCanary),false);assert.equal(JSON.stringify(result).includes("fixture attachment one"),false);
    assert.deepEqual(mailReads,[selectedId,selectedId]);assert.deepEqual(artifactReads,[a.ref.artifactId,b.ref.artifactId]);
    assert.deepEqual(f.calls.map(x=>x.phase),["before-draft-read","before-attachment-read","before-attachment-read","before-final-draft-read","before-disclosure"]);
    assert.equal(f.calls.at(-1)?.refs.length,2);
    assert.equal(f.rowDigest(),rows);assert.deepEqual(f.durable(),durable);
  }finally{f.mail.drafts.read=originalMail;ArtifactIntake.prototype.read=originalArtifact;}
});

test("empty recipients and Bcc-only drafts remain private review, never approval or send-ready",linux,async t=>{
  const f=await fixture(t);
  f.create({...baseline,to:[],cc:[],bcc:[],attachments:[]});
  f.create({...baseline,to:[],cc:[],attachments:[]},"bcc-only");
  const before=f.rowDigest(),durable=f.durable(),result=f.invoke();
  assert.equal(result.noRecipients,true);assert.equal(result.attachments.length,0);
  assert.equal(Object.hasOwn(result,"sendReady"),false);assert.equal(Object.hasOwn(result,"approved"),false);
  const b=bindFor("bcc-only");f.setBinding(b);
  assert.equal(f.invoke(b).noRecipients,false);
  assert.equal(f.rowDigest(),before);assert.deepEqual(f.durable(),durable);
});

test("wrong ready digest, quarantine and foreign actual artifact scope deny entire private review",linux,async t=>{
  const f=await fixture(t),a=await f.addArtifact("fixture","text/plain","a"),q=await f.addArtifact("quarantined","text/plain","q",false);
  const wrong={...a.ref,digest:"0".repeat(64)};f.create({...baseline,attachments:[wrong]});
  f.create({...baseline,attachments:[q.ref]},"quarantine");f.create({...baseline,attachments:[a.ref]},"foreign-artifact");
  f.allow(wrong);f.allow(q.ref);let before=f.rowDigest(),durable=f.durable();
  assert.throws(()=>f.invoke(),opaque);assert.equal(f.rowDigest(),before);assert.deepEqual(f.durable(),durable);
  const qb=bindFor("quarantine");f.setBinding(qb);assert.throws(()=>f.invoke(qb),opaque);
  f.allow(a.ref);f.setArtifactAuthority({...artifactAuthority,subjectId:"foreign-actor"});
  const fb={...bindFor("foreign-artifact"),artifactSubjectId:"foreign-actor"};f.setBinding(fb);
  assert.throws(()=>f.invoke(fb),opaque);assert.equal(f.rowDigest(),before);
});

test("wrong selected host account scope, actual borrowed handles, read or review authority cannot read draft",linux,async t=>{
  const f=await fixture(t);f.create(baseline);const b=bindFor(),before=f.rowDigest(),original=f.mail.drafts.read;let reads=0;
  f.mail.drafts.read=function(s,id){reads++;return original.call(this,s,id);};
  try{
    for(const key of ["workspaceId","hostId","actorId","provider","accountId","draftId","draftStoreRef","artifactStoreRef","artifactSessionRef","artifactSubjectId","artifactAuthorizationRevision","selectionRevision"] as const){
      assert.throws(()=>f.invoke({...b,[key]:"foreign"}),opaque);
    }
    for(const key of ["authorityRevision","accountRevision","expectedRevision"] as const)assert.throws(()=>f.invoke({...b,[key]:2}),opaque);
    f.setSelected(false);assert.throws(()=>f.invoke(b),opaque);f.setSelected(true);
    f.setRead(false);assert.throws(()=>f.invoke(b),opaque);f.setRead(true);
    f.setReview(false);assert.throws(()=>f.invoke(b),opaque);f.setReview(true);
    f.setSession({fixture:"artifact-session"});assert.throws(()=>f.invoke(b),opaque);f.setSession(undefined);
    const other=f.otherMail();try{f.setDraftHandle(other);assert.throws(()=>f.invoke(b),opaque);}finally{f.setDraftHandle(undefined);other.close();}
    const artifactOther=f.otherArtifact();try{f.setArtifactHandle(artifactOther.store);assert.throws(()=>f.invoke(b),opaque);}finally{f.setArtifactHandle(undefined);artifactOther.close();}
    assert.equal(reads,0);
    const stale={...b,expectedRevision:2};f.setBinding(stale);assert.throws(()=>f.invoke(stale),opaque);assert.equal(reads,1);
    assert.equal(f.rowDigest(),before);
  }finally{f.mail.drafts.read=original;}
});

test("each attachment needs an independent current grant; denied second ref has no partial result or second read",linux,async t=>{
  const f=await fixture(t),a=await f.addArtifact("first","text/plain","a"),b=await f.addArtifact("second","text/plain","b");
  f.create({...baseline,attachments:[a.ref,b.ref]});f.allow(a.ref);
  const before=f.rowDigest(),durable=f.durable(),original=ArtifactIntake.prototype.read,reads:string[]=[];
  ArtifactIntake.prototype.read=function(token,id){reads.push(String(id));return original.call(this,token,id);};
  try{assert.throws(()=>f.invoke(),opaque);assert.deepEqual(reads,[a.ref.artifactId]);assert.equal(f.rowDigest(),before);assert.deepEqual(f.durable(),durable);}
  finally{ArtifactIntake.prototype.read=original;}
});

test("fresh aggregate current grants before repeat read and disclosure deny revoked selected attachment",linux,async t=>{
  for(const phase of ["before-final-draft-read","before-disclosure"]){
    const f=await fixture(t),a=await f.addArtifact("first","text/plain","a"),b=await f.addArtifact("second","text/plain","b");
    f.create({...baseline,attachments:[a.ref,b.ref]});f.allow(a.ref);f.allow(b.ref);
    const before=f.rowDigest(),durable=f.durable();let seen=false;
    f.setHook(r=>{if(r.phase===phase){seen=true;assert.equal(r.refs.length,2);f.revoke(a.ref);}});
    assert.throws(()=>f.invoke(),opaque);assert.equal(seen,true);assert.equal(f.rowDigest(),before);assert.deepEqual(f.durable(),durable);
  }
});

test("actual concurrent saved edit and current mail fence revocation between selected reads deny disclosure",linux,async t=>{
  const f=await fixture(t),a=await f.addArtifact("attach","text/plain","a");f.create({...baseline,attachments:[a.ref]});f.allow(a.ref);
  const other=f.otherMail();try{
    f.setHook(r=>{if(r.phase==="before-final-draft-read"){const result=other.drafts.edit(owner,{id:selectedId,key:"explicit-edit",expectedRevision:1,
      content:{...baseline,body:"changed fixture",attachments:[a.ref]}});assert.equal(result.status,"saved");}});
    assert.throws(()=>f.invoke(),opaque);const latest=f.mail.drafts.read(owner,selectedId);
    assert.equal(latest.status,"found");if(latest.status!=="found")throw Error("Fixture edit missing");assert.equal(latest.revision,2);
  }finally{other.close();}
  const rev=await fixture(t);rev.create(baseline);const h=rev.otherMail();try{
    rev.setHook(r=>{if(r.phase==="before-final-draft-read")assert.equal(h.control.syncFence({...owner,authorityRevision:2,state:"revoked"}).status,"updated");});
    assert.throws(()=>rev.invoke(),opaque);assert.equal(rev.mail.drafts.read(owner,selectedId).status,"missing");
  }finally{h.close();}
});

test("same revision returned changed private content, malformed attachment shape or revoked final scope fails opaque",linux,async t=>{
  const f=await fixture(t);f.create(baseline);const before=f.rowDigest(),original=f.mail.drafts.read;let reads=0;
  f.mail.drafts.read=function(s,id){
    const r=original.call(this,s,id);
    if(r.status==="found"&&++reads===2)return {...r,content:{...r.content,body:"changed fixture"}};
    return r;
  };
  try{assert.throws(()=>f.invoke(),opaque);assert.equal(reads,2);}finally{f.mail.drafts.read=original;}
  let traps=0;
  f.mail.drafts.read=function(s,id){
    const r=original.call(this,s,id);
    if(r.status==="found")return {...r,content:{...r.content,attachments:new Proxy([],{ownKeys(){traps++;throw Error(privateCanary);}})}};
    return r;
  };
  try{assert.throws(()=>f.invoke(),opaque);assert.equal(traps,0);}finally{f.mail.drafts.read=original;}
  f.setHook(r=>{if(r.phase==="before-final-draft-read")f.mail.drafts.read=()=>{throw Error(privateCanary);};});
  try{assert.throws(()=>f.invoke(),opaque);}finally{f.mail.drafts.read=original;}
  f.setHook(r=>{if(r.phase==="before-disclosure")f.setReview(false);});
  assert.throws(()=>f.invoke(),opaque);assert.equal(f.rowDigest(),before);
});

test("malformed host grants and artifact result metadata never expose an assembled draft or raw error",linux,async t=>{
  const f=await fixture(t),a=await f.addArtifact("source","text/plain","a");f.create({...baseline,attachments:[a.ref]});f.allow(a.ref);
  const before=f.rowDigest(),original=ArtifactIntake.prototype.read;
  for(const change of [{id:"00000000-0000-4000-8000-000000000000"},{contentType:"text/html"},{state:"reserved"},{length:99}]){
    ArtifactIntake.prototype.read=function(token,id){const value=original.call(this,token,id);return {...value,metadata:{...value.metadata,...change}} as ReturnType<typeof original>;};
    try{assert.throws(()=>f.invoke(),opaque);}finally{ArtifactIntake.prototype.read=original;}
  }
  let traps=0;
  f.setOverride(r=>({binding:r.binding,draftStore:f.mail,artifactStore:f.artifact,artifactSession:f.session,selected:true,readDraft:true,review:true,
    grants:r.refs.length?new Proxy([],{ownKeys(){traps++;throw Error(privateCanary);}}):[]}));
  assert.throws(()=>f.invoke(),opaque);assert.equal(traps,0);
  f.setOverride(r=>({binding:r.binding,draftStore:f.mail,artifactStore:f.artifact,artifactSession:f.session,selected:true,readDraft:true,review:true,
    grants:r.refs.map(ref=>({artifactId:ref.artifactId,digest:"0".repeat(64),read:true}))}));
  assert.throws(()=>f.invoke(),opaque);
  f.setOverride(()=>{throw Error(privateCanary);});assert.throws(()=>f.invoke(),opaque);
  assert.equal(f.rowDigest(),before);
});

test("pure malformed binding rejects accessor proxy and extra fields before any mail store method or authority",()=>{
  let traps=0,authCalls=0;
  const invalidMail={get drafts(){traps++;throw Error(privateCanary);}} as unknown as LocalMailDraftStore;
  const inertArtifact=Object.create(ArtifactIntake.prototype) as ArtifactIntake,token={},b=bindFor();
  const malformed={...b,get draftId():string{traps++;throw Error(privateCanary);}};
  const proxy=new Proxy(b,{ownKeys(){traps++;throw Error(privateCanary);}});
  for(const input of [malformed,proxy,{...b,expectedRevision:0},{...b,extra:privateCanary}]){
    assert.throws(()=>reviewSelectedMailDraft(invalidMail,inertArtifact,token,input,()=>{authCalls++;return null;}),opaque);
  }
  assert.equal(traps,0);assert.equal(authCalls,0);
});
