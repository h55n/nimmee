import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {ArtifactIntake,type ArtifactAuthority,type ArtifactReservation} from '../artifact-intake/service.ts';
import {openMailDraftStore,type Subject,type DraftContent,type AttachmentRef} from '../mail-drafts/index.ts';
import type {MailDraftReviewBinding,MailDraftReviewAuthorityRequest,CurrentMailDraftReviewAuthority} from '../mail-draft-review/index.ts';
import {startFixture} from './server.ts';
export const owner:Subject=Object.freeze({workspaceId:'workspace-review',hostId:'host-review',actorId:'actor-review',provider:'mail-fixture',accountId:'account-review',authorityRevision:1,accountRevision:1});
export const selectedId='draft-selected',canary='UNSELECTED_SYNTHETIC_REVIEW_CANARY',attachmentCanary='PRIVATE_ATTACHMENT_SYNTHETIC_CANARY';
export const baseline:DraftContent={to:['primary@example.test'],cc:['copy@example.test'],bcc:['private@example.test'],subject:'Synthetic नमस्ते',body:'Fixture CRLF\r\n<script>window.syntheticMailRan=true</script>\nhttps://example.invalid\nनमस्ते 😄 \u202Eabc\u202C \\u{202E}',attachments:[]};
const initialAuthority:ArtifactAuthority=Object.freeze({workspaceId:owner.workspaceId,subjectId:owner.actorId,revision:'artifact-review-rev',expiresAt:10000,read:true,write:true});
const hash=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex');
function bytesStream(bytes:Uint8Array){return new ReadableStream<Uint8Array>({pull(controller){controller.enqueue(bytes);controller.close();}},{highWaterMark:0});}
function bindingFor(id:string):MailDraftReviewBinding{return Object.freeze({...owner,draftId:id,expectedRevision:1,draftStoreRef:'mail-review-store',artifactStoreRef:'artifact-review-store',artifactSessionRef:'artifact-review-session',artifactSubjectId:initialAuthority.subjectId,artifactAuthorizationRevision:initialAuthority.revision,selectionRevision:'selected-review'});}
export async function createFixture(){
  if(process.platform!=='linux')throw new Error('Existing Linux private ownership checks required');
  const dir=mkdtempSync(join(tmpdir(),'nimmee-selected-mail-review-')),mailPath=join(dir,'mail.sqlite'),artifactPath=join(dir,'artifact.sqlite'),session=Object.freeze({fixture:'artifact-review-session'});
  let mail=openMailDraftStore(mailPath,'create-new'),db=new DatabaseSync(artifactPath),actualAuthority:ArtifactAuthority|null=initialAuthority;
  const newArtifact=()=>new ArtifactIntake(db,token=>token===session?actualAuthority:null,()=>1);let artifact=newArtifact();
  let current=bindingFor(selectedId),selected=true,readDraft=true,review=true;
  let phaseHook:((r:MailDraftReviewAuthorityRequest)=>void)|undefined;
  const grants=new Map<string,string>(),calls:MailDraftReviewAuthorityRequest[]=[];
  function authorize(request:MailDraftReviewAuthorityRequest):CurrentMailDraftReviewAuthority|null{
    calls.push(request);phaseHook?.(request);
    return {binding:current,draftStore:mail,artifactStore:artifact,artifactSession:session,selected,readDraft,review,grants:request.refs.map(ref=>({artifactId:ref.artifactId,digest:ref.digest,read:grants.get(ref.artifactId)===ref.digest}))};
  }
  async function add(body:string,contentType:ArtifactReservation['contentType'],key:string,complete=true){
    const bytes=Buffer.from(body),digest=hash(bytes),reserved=artifact.reserve(session,{requestKey:key,length:bytes.byteLength,digest,contentType});
    await artifact.stage(session,reserved.id,bytesStream(bytes));if(complete)artifact.complete(session,reserved.id);
    return {ref:{artifactId:reserved.id,digest},length:bytes.byteLength,contentType};
  }
  function create(id:string,content:DraftContent){assert.equal(mail.drafts.create(owner,{id,key:'create-'+id,content}).status,'saved');}
  function allow(ref:AttachmentRef){grants.set(ref.artifactId,ref.digest);}
  try{
    assert.equal(mail.control.syncFence({...owner,state:'active'}).status,'updated');
    const first=await add(attachmentCanary,'text/plain','one'),second=await add('{"synthetic":"second"}','application/json','two');
    const unrelated=await add(canary,'text/plain','other'),wrong=await add('Separate synthetic bytes','text/plain','wrong'),quarantine=await add('Quarantined synthetic bytes','text/plain','quarantine',false);
    actualAuthority={...initialAuthority,subjectId:'foreign-artifact-actor'};const foreign=await add('Foreign synthetic artifact','text/plain','foreign');actualAuthority={...initialAuthority,write:false};
    const wrongRef={...wrong.ref,digest:'0'.repeat(64)};
    for(const ref of [first.ref,second.ref,wrongRef,quarantine.ref,foreign.ref])allow(ref);
    create(selectedId,{...baseline,attachments:[first.ref,second.ref]});create('draft-other',{...baseline,body:canary,attachments:[unrelated.ref]});
    create('draft-empty',{to:[],cc:[],bcc:[],subject:'',body:'',attachments:[]});create('draft-bcc-only',{...baseline,to:[],cc:[],attachments:[]});
    create('draft-wrong',{...baseline,attachments:[wrongRef]});create('draft-quarantine',{...baseline,attachments:[quarantine.ref]});create('draft-foreign-artifact',{...baseline,attachments:[foreign.ref]});
    function evidence(){const reader=new DatabaseSync(mailPath,{readOnly:true});try{
      const rows=['mail_fence','mail_draft','mail_draft_receipt'].map(table=>reader.prepare('SELECT * FROM '+table+' ORDER BY 1,2,3,4,5').all());
      return {rows:hash(JSON.stringify([rows,db.prepare('SELECT * FROM artifact_intake_v1 ORDER BY id').all()])),files:[mailPath,mailPath+'-wal',artifactPath,artifactPath+'-wal'].map(path=>existsSync(path)?hash(readFileSync(path)):null)};
    }finally{reader.close();}}
    function reopen(){mail.close();db.close();mail=openMailDraftStore(mailPath,'open-existing');db=new DatabaseSync(artifactPath);artifact=newArtifact();}
    return {mailPath,artifactPath,session,first,second,unrelated,wrongRef,quarantine,foreign,calls,evidence,reopen,allow,
      get mail(){return mail;},get artifact(){return artifact;},
      revokeAttachment(ref:AttachmentRef){grants.delete(ref.artifactId);},setSelected(value:boolean){selected=value;},setReadDraft(value:boolean){readDraft=value;},setReview(value:boolean){review=value;},
      setAuthority(value:ArtifactAuthority|null){actualAuthority=value;},restoreAuthority(){actualAuthority={...initialAuthority,write:false};},
      changeSelection(){current=Object.freeze({...current,selectionRevision:'different-selection'});},setPhaseHook(hook:typeof phaseHook){phaseHook=hook;},
      revokeMail(){assert.equal(mail.control.syncFence({...owner,authorityRevision:2,state:'revoked'}).status,'updated');},
      independentlyEdit(){const other=openMailDraftStore(mailPath,'open-existing');try{const result=other.drafts.read(owner,selectedId);assert.equal(result.status,'found');assert.equal(other.drafts.edit(owner,{id:selectedId,key:'independent-edit',expectedRevision:1,content:{...result.content,subject:'Changed independently'}}).status,'saved');}finally{other.close();}},
      async start(id=selectedId,port?:number,httpSession?:string){const binding=bindingFor(id);current=binding;return startFixture({draftStore:mail,artifactStore:artifact,artifactSession:session,binding,authorize,port,session:httpSession});},
      close(){mail.close();if(db.isOpen)db.close();}
    };
  }catch(error){mail.close();if(db.isOpen)db.close();throw error;}
}
