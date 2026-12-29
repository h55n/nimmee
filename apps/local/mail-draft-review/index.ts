import {types} from "node:util";
import {ArtifactIntake,MAX_ARTIFACT_BYTES} from "../artifact-intake/service.ts";
import {id,parseContent,parseSubject,revision} from "../mail-drafts/validation.ts";
import type {LocalMailDraftStore,Subject} from "../mail-drafts/index.ts";

const subjectKeys=["workspaceId","hostId","actorId","provider","accountId","authorityRevision","accountRevision"] as const;
const bindingKeys=[...subjectKeys,"draftId","expectedRevision","draftStoreRef","artifactStoreRef","artifactSessionRef",
  "artifactSubjectId","artifactAuthorizationRevision","selectionRevision"] as const;
export type MailDraftReviewBinding=Readonly<Subject&{
  draftId:string;expectedRevision:number;draftStoreRef:string;artifactStoreRef:string;artifactSessionRef:string;
  artifactSubjectId:string;artifactAuthorizationRevision:string;selectionRevision:string;
}>;
type Ref=Readonly<{artifactId:string;digest:string}>;
type Grant=Readonly<Ref&{read:boolean}>;
type Phase="before-draft-read"|"before-attachment-read"|"before-final-draft-read"|"before-disclosure";
export type MailDraftReviewAuthorityRequest=Readonly<{binding:MailDraftReviewBinding;draftStore:LocalMailDraftStore;artifactStore:ArtifactIntake;
  artifactSession:object;phase:Phase;refs:readonly Ref[]}>;
export type CurrentMailDraftReviewAuthority=Readonly<{binding:MailDraftReviewBinding;draftStore:LocalMailDraftStore;artifactStore:ArtifactIntake;
  artifactSession:object;selected:boolean;readDraft:boolean;review:boolean;grants:readonly Grant[]}>;
export type MailDraftReviewResolver=(request:MailDraftReviewAuthorityRequest)=>CurrentMailDraftReviewAuthority|null;
type ReadyManifestItem=Readonly<{artifactId:string;digest:string;contentType:"text/plain"|"application/json";length:number;state:"ready"}>;
export type PrivateMailDraftReview=Readonly<{
  kind:"private-mail-draft-review";draftId:string;revision:number;account:Readonly<{provider:string;accountId:string}>;
  to:readonly string[];cc:readonly string[];bcc:readonly string[];subject:string;body:string;
  noRecipients:boolean;attachments:readonly ReadyManifestItem[];
}>;
type Saved=Readonly<{revision:number;to:readonly string[];cc:readonly string[];bcc:readonly string[];subject:string;body:string;refs:readonly Ref[];signature:string}>;

export class MailDraftReviewUnavailable extends Error{
  readonly code="unavailable" as const;
  constructor(){super("Mail draft review unavailable");this.name="MailDraftReviewUnavailable";}
}
function need(ok:unknown):asserts ok{if(!ok)throw new MailDraftReviewUnavailable();}
function plain(raw:unknown):asserts raw is Record<string,unknown>{
  need(raw!==null&&typeof raw==="object"&&!types.isProxy(raw)&&!Array.isArray(raw));
  const prototype=Object.getPrototypeOf(raw);need(prototype===Object.prototype||prototype===null);
}
function data(raw:Record<string,unknown>,key:string):unknown{
  const d=Object.getOwnPropertyDescriptor(raw,key);need(d&&d.enumerable===true&&Object.hasOwn(d,"value"));return d.value;
}
function exact(raw:unknown,keys:readonly string[]):Record<string,unknown>{
  plain(raw);
  const actual=Reflect.ownKeys(raw);need(actual.length===keys.length&&keys.every(k=>actual.includes(k)));
  return Object.fromEntries(keys.map(k=>[k,data(raw,k)]));
}
function array(raw:unknown,max:number):unknown[]{
  need(!types.isProxy(raw)&&Array.isArray(raw)&&Object.getPrototypeOf(raw)===Array.prototype&&raw.length<=max&&Reflect.ownKeys(raw).length===raw.length+1);
  return Array.from({length:raw.length},(_,i)=>{
    const d=Object.getOwnPropertyDescriptor(raw,String(i));need(d&&d.enumerable===true&&Object.hasOwn(d,"value"));return d.value;
  });
}
function identifier(raw:unknown):string{need(id(raw));return raw;}
function number(raw:unknown):number{need(revision(raw));return raw;}
function sha(raw:unknown):string{need(typeof raw==="string"&&raw.length===64&&!/[^0-9a-f]/.test(raw));return raw;}
function artifactId(raw:unknown):string{
  need(typeof raw==="string"&&raw.length===36&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(raw));return raw;
}
function refOf(raw:unknown):Ref{
  const r=exact(raw,["artifactId","digest"]);return Object.freeze({artifactId:artifactId(r.artifactId),digest:sha(r.digest)});
}
function bindingOf(raw:unknown):MailDraftReviewBinding{
  const v=exact(raw,bindingKeys),subject=parseSubject(Object.fromEntries(subjectKeys.map(k=>[k,v[k]])));need(subject);
  return Object.freeze({...subject,draftId:identifier(v.draftId),expectedRevision:number(v.expectedRevision),draftStoreRef:identifier(v.draftStoreRef),
    artifactStoreRef:identifier(v.artifactStoreRef),artifactSessionRef:identifier(v.artifactSessionRef),artifactSubjectId:identifier(v.artifactSubjectId),
    artifactAuthorizationRevision:identifier(v.artifactAuthorizationRevision),selectionRevision:identifier(v.selectionRevision)});
}
function sameBinding(a:MailDraftReviewBinding,b:MailDraftReviewBinding):boolean{return bindingKeys.every(k=>a[k]===b[k]);}
function readPort(store:LocalMailDraftStore){
  plain(store);const port=data(store,"drafts");plain(port);
  const read=data(port,"read");need(typeof read==="function"&&!types.isProxy(read));
  return {port,read:read as LocalMailDraftStore["drafts"]["read"]};
}
function savedOf(raw:unknown,b:MailDraftReviewBinding):Saved{
  const v=exact(raw,["status","id","revision","content"]);need(v.status==="found"&&v.id===b.draftId&&v.revision===b.expectedRevision);
  const c=exact(v.content,["to","cc","bcc","subject","body","attachments"]);
  const safe={to:array(c.to,64),cc:array(c.cc,64),bcc:array(c.bcc,64),subject:c.subject,body:c.body,attachments:array(c.attachments,16).map(refOf)};
  const parsed=parseContent(safe);need(parsed&&JSON.stringify(parsed)===JSON.stringify(safe));
  return Object.freeze({revision:b.expectedRevision,to:Object.freeze(parsed.to),cc:Object.freeze(parsed.cc),bcc:Object.freeze(parsed.bcc),
    subject:parsed.subject,body:parsed.body,refs:Object.freeze(parsed.attachments.map(refOf)),signature:JSON.stringify(parsed)});
}
function readyOf(raw:unknown,ref:Ref):ReadyManifestItem{
  const v=exact(raw,["metadata","bytes"]),m=exact(v.metadata,["id","length","digest","state","contentType"]),bytes=v.bytes;
  const length=m.length,type=m.contentType;
  need(m.id===ref.artifactId&&m.digest===ref.digest&&m.state==="ready"&&(type==="text/plain"||type==="application/json")&&
    typeof length==="number"&&Number.isSafeInteger(length)&&length>=0&&length<=MAX_ARTIFACT_BYTES&&
    bytes!==null&&typeof bytes==="object"&&!types.isProxy(bytes)&&bytes instanceof Uint8Array&&Object.getPrototypeOf(bytes)===Uint8Array.prototype&&bytes.byteLength===length);
  return Object.freeze({artifactId:ref.artifactId,digest:ref.digest,length,contentType:type,state:"ready"});
}
const empty=Object.freeze([] as const);
export function reviewSelectedMailDraft(draftStore:LocalMailDraftStore,artifactStore:ArtifactIntake,artifactSession:object,
  rawBinding:MailDraftReviewBinding,authorize:MailDraftReviewResolver):PrivateMailDraftReview{
  try{
    need(artifactStore!==null&&typeof artifactStore==="object"&&!types.isProxy(artifactStore)&&Object.getPrototypeOf(artifactStore)===ArtifactIntake.prototype&&
      artifactSession!==null&&typeof artifactSession==="object"&&!types.isProxy(artifactSession)&&typeof authorize==="function"&&!types.isProxy(authorize));
    const b=bindingOf(rawBinding),captured=readPort(draftStore);
    const subject:Subject=Object.freeze({workspaceId:b.workspaceId,hostId:b.hostId,actorId:b.actorId,provider:b.provider,accountId:b.accountId,
      authorityRevision:b.authorityRevision,accountRevision:b.accountRevision});
    function fence(phase:Phase,refs:readonly Ref[]):void{
      const p=exact(authorize(Object.freeze({binding:b,draftStore,artifactStore,artifactSession,phase,refs})),
        ["binding","draftStore","artifactStore","artifactSession","selected","readDraft","review","grants"]);
      need(p.draftStore===draftStore&&p.artifactStore===artifactStore&&p.artifactSession===artifactSession&&
        p.selected===true&&p.readDraft===true&&p.review===true&&sameBinding(b,bindingOf(p.binding)));
      const grants=array(p.grants,16);need(grants.length===refs.length);
      for(let i=0;i<refs.length;i++){
        const g=exact(grants[i],["artifactId","digest","read"]);
        need(g.read===true&&g.artifactId===refs[i].artifactId&&g.digest===refs[i].digest);
      }
    }
    function selectedDraft():Saved{
      const current=readPort(draftStore);need(current.port===captured.port&&current.read===captured.read);
      return savedOf(captured.read.call(captured.port,subject,b.draftId),b);
    }
    fence("before-draft-read",empty);const initial=selectedDraft();
    const attachments=Object.freeze(initial.refs.map(ref=>{
      fence("before-attachment-read",Object.freeze([ref]));
      return readyOf(ArtifactIntake.prototype.read.call(artifactStore,artifactSession,ref.artifactId),ref);
    }));
    fence("before-final-draft-read",initial.refs);const fresh=selectedDraft();
    need(fresh.revision===initial.revision&&fresh.signature===initial.signature);
    fence("before-disclosure",initial.refs);
    return Object.freeze({kind:"private-mail-draft-review",draftId:b.draftId,revision:initial.revision,
      account:Object.freeze({provider:b.provider,accountId:b.accountId}),to:initial.to,cc:initial.cc,bcc:initial.bcc,subject:initial.subject,body:initial.body,
      noRecipients:initial.to.length+initial.cc.length+initial.bcc.length===0,attachments});
  }catch{throw new MailDraftReviewUnavailable();}
}
