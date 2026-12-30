import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {types} from 'node:util';
import {ArtifactIntake,IntakeError,MAX_ARTIFACT_BYTES,type ArtifactAuthority,type ArtifactMetadata,type ArtifactReservation,type SessionResolver} from '../artifact-intake/service.ts';
import {ARTIFACT_TEXT_PREVIEW_BYTES,type ArtifactTextBinding,type ArtifactTextResolver} from '../artifact-text-preview/index.ts';
import {ArtifactWorkbookUnavailable,readSelectedArtifactWorkbook,type SelectedArtifactWorkbook} from '../artifact-workbook/index.ts';
export type SelectedIntakeScope=Readonly<Pick<ArtifactAuthority,'workspaceId'|'subjectId'|'revision'>>;
export type UploadReview=ArtifactReservation;
export type UploadResult=Readonly<{status:'ready';length:number;digest:string;contentType:UploadReview['contentType']}>|Readonly<{status:'invalid'|'rejected'|'unknown'}>;
declare const receiptIdentity:unique symbol;
export type HostUploadReceipt=Readonly<{[receiptIdentity]:true}>;
export type HostWorkbookSelection=Readonly<Pick<ArtifactTextBinding,'storeRef'|'sessionRef'|'selectionRevision'>>;
export type HostWorkbookWitness=Readonly<{binding:ArtifactTextBinding;phase:'before-read'|'before-disclosure'}>;
export type HostWorkbookGrant=Readonly<{binding:ArtifactTextBinding;selected:boolean;read:boolean;preview:boolean}>;
export type HostWorkbookResolver=(witness:HostWorkbookWitness)=>HostWorkbookGrant|null;
const INVALID=Object.freeze({status:'invalid'} as const),REJECTED=Object.freeze({status:'rejected'} as const),UNKNOWN=Object.freeze({status:'unknown'} as const);
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,96}(?![\s\S])/.test(v);
const hash=(v:Uint8Array)=>createHash('sha256').update(v).digest('hex');
const typedArrayPrototype=Object.getPrototypeOf(Uint8Array.prototype) as object;
const nativeBuffer=Object.getOwnPropertyDescriptor(typedArrayPrototype,'buffer')?.get;
const nativeByteLength=Object.getOwnPropertyDescriptor(typedArrayPrototype,'byteLength')?.get;
function fields(raw:unknown,keys:readonly string[]):Record<string,unknown>{
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||types.isProxy(raw))throw new Error('Invalid upload input');
 const proto=Object.getPrototypeOf(raw),d=Object.getOwnPropertyDescriptors(raw);
 if((proto!==Object.prototype&&proto!==null)||Reflect.ownKeys(d).length!==keys.length||keys.some(k=>!Object.hasOwn(d,k)||!Object.hasOwn(d[k],'value')||!d[k].enumerable))throw new Error('Invalid upload input');return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
function scope(raw:SelectedIntakeScope):SelectedIntakeScope{
 const o=fields(raw,['workspaceId','subjectId','revision']);if(!id(o.workspaceId)||!id(o.subjectId)||!id(o.revision))throw new Error('Invalid trusted upload scope');
 return Object.freeze({workspaceId:o.workspaceId,subjectId:o.subjectId,revision:o.revision});
}
function request(raw:unknown):UploadReview{
 const o=fields(raw,['requestKey','length','digest','contentType']);
 if(!id(o.requestKey)||typeof o.length!=='number'||!Number.isSafeInteger(o.length)||o.length<0||o.length>MAX_ARTIFACT_BYTES||typeof o.digest!=='string'||!/^[a-f0-9]{64}(?![\s\S])/.test(o.digest)||o.contentType!=='text/plain'&&o.contentType!=='application/json')throw new Error('Invalid reviewed upload');
 return Object.freeze({requestKey:o.requestKey,length:o.length,digest:o.digest,contentType:o.contentType});
}
function copy(raw:unknown,review:UploadReview):Uint8Array{
 if(!raw||typeof raw!=='object'||types.isProxy(raw)||!types.isUint8Array(raw)||Object.getPrototypeOf(raw)!==Uint8Array.prototype||Object.hasOwn(raw,'buffer')||Object.hasOwn(raw,'byteLength')||!nativeBuffer||!nativeByteLength)throw new Error('Invalid upload bytes');
 if(!(Reflect.apply(nativeBuffer,raw,[]) instanceof ArrayBuffer)||Reflect.apply(nativeByteLength,raw,[])!==review.length)throw new Error('Invalid upload bytes');
 const bytes=new Uint8Array(raw);if(bytes.byteLength!==review.length||hash(bytes)!==review.digest)throw new Error('Changed upload bytes');return bytes;
}
function match(m:ArtifactMetadata,r:UploadReview,expectedId?:string){
 if(!m||typeof m.id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}(?![\s\S])/.test(m.id)||expectedId!==undefined&&m.id!==expectedId||m.length!==r.length||m.digest!==r.digest||m.contentType!==r.contentType)throw new Error('Invalid stored upload receipt');
}
export function bindSelectedFileIntake(database:DatabaseSync,session:object,verifiedScope:SelectedIntakeScope,resolveExisting:SessionResolver){
 if(!database||types.isProxy(database)||Object.getPrototypeOf(database)!==DatabaseSync.prototype||!session||typeof session!=='object'||types.isProxy(session)||typeof resolveExisting!=='function'||types.isProxy(resolveExisting))throw new Error('Invalid trusted upload host');
 const bound=scope(verifiedScope),token=Object.freeze({});let connected=true,busy=false,intake:ArtifactIntake|undefined;
 type Committed=Readonly<{receipt:HostUploadReceipt;review:UploadReview;artifactId:string;store:ArtifactIntake}>;
 let latest:Committed|null=null;
 function current():ArtifactAuthority|null{
  if(!connected)return null;
  try{
   const a=fields(resolveExisting(session),['workspaceId','subjectId','revision','expiresAt','read','write']);
   if(!connected||a.workspaceId!==bound.workspaceId||a.subjectId!==bound.subjectId||a.revision!==bound.revision||typeof a.expiresAt!=='number'||!Number.isSafeInteger(a.expiresAt)||Date.now()>=a.expiresAt||a.read!==true||a.write!==true)return null;
   return Object.freeze({...bound,expiresAt:a.expiresAt,read:true,write:true});
  }catch{return null;}
 }
 function active(observed:Committed):boolean{
  if(!connected||busy||latest!==observed||intake!==observed.store)return false;
  if(!current()){if(latest===observed)latest=null;return false;}
  return connected&&!busy&&latest===observed&&intake===observed.store;
 }
 function committedReceipt(rawReview:unknown):HostUploadReceipt|null{
  const observed=latest;if(!observed)return null;
  try{
   const r=request(rawReview),p=observed.review;
   if(r.requestKey!==p.requestKey||r.length!==p.length||r.digest!==p.digest||r.contentType!==p.contentType||!active(observed))return null;
   return observed.receipt;
  }catch{return null;}
 }
 function readWorkbook(receipt:HostUploadReceipt,rawSelection:HostWorkbookSelection,resolveSelection:HostWorkbookResolver):SelectedArtifactWorkbook{
  const observed=latest;
  try{
   if(!observed||receipt!==observed.receipt||typeof resolveSelection!=='function'||types.isProxy(resolveSelection)||
      observed.review.contentType!=='application/json'||observed.review.length<1||observed.review.length>ARTIFACT_TEXT_PREVIEW_BYTES||!active(observed))throw new Error('Unavailable');
   const selected=fields(rawSelection,['storeRef','sessionRef','selectionRevision']);
   if(!id(selected.storeRef)||!id(selected.sessionRef)||!id(selected.selectionRevision))throw new Error('Unavailable');
   const binding:ArtifactTextBinding=Object.freeze({workspaceId:bound.workspaceId,subjectId:bound.subjectId,authorizationRevision:bound.revision,
    storeRef:selected.storeRef,sessionRef:selected.sessionRef,artifactId:observed.artifactId,selectionRevision:selected.selectionRevision});
   const guard:ArtifactTextResolver=req=>{
    if(req.store!==observed.store||req.session!==token||!active(observed))return null;
    const witness:HostWorkbookWitness=Object.freeze({binding,phase:req.phase});
    const rawGrant=fields(resolveSelection(witness),['binding','selected','read','preview']);
    const keys=['workspaceId','subjectId','authorizationRevision','storeRef','sessionRef','artifactId','selectionRevision'] as const;
    const granted=fields(rawGrant.binding,keys);
    if(rawGrant.selected!==true||rawGrant.read!==true||rawGrant.preview!==true||keys.some(key=>granted[key]!==binding[key])||!active(observed))return null;
    return Object.freeze({binding,store:observed.store,session:token,selected:true,read:true,preview:true});
   };
   const result=readSelectedArtifactWorkbook(observed.store,token,binding,guard);
   if(!active(observed))throw new Error('Unavailable');
   const bytes=new TextEncoder().encode(result.source);
   if(bytes.byteLength!==observed.review.length||hash(bytes)!==observed.review.digest){if(latest===observed)latest=null;throw new Error('Unavailable');}
   return result;
  }catch{throw new ArtifactWorkbookUnavailable();}
 }
 async function commit(rawReview:unknown,rawBytes:unknown):Promise<UploadResult>{
  if(!connected||busy)return UNKNOWN;
  latest=null;
  let review:UploadReview,bytes:Uint8Array;
  try{review=request(rawReview);bytes=copy(rawBytes,review);}catch{return INVALID;}
  if(!current())return UNKNOWN;busy=true;
  try{
   if(!intake)intake=new ArtifactIntake(database,input=>input===token?current():null);
   const reserved=intake.reserve(token,review);match(reserved,review);
   if(reserved.state==='rejected')return current()?REJECTED:UNKNOWN;
   if(reserved.state==='reserved'){
    const src=new ReadableStream<Uint8Array>({pull(controller){controller.enqueue(bytes);controller.close();}},{highWaterMark:0});
    const staged=await intake.stage(token,reserved.id,src);match(staged,review,reserved.id);if(staged.state!=='quarantined'&&staged.state!=='ready')return UNKNOWN;
   }else if(reserved.state!=='quarantined'&&reserved.state!=='ready')return UNKNOWN;
   const complete=intake.complete(token,reserved.id);match(complete,review,reserved.id);if(complete.state!=='ready')return UNKNOWN;
   const verified=intake.read(token,reserved.id);match(verified.metadata,review,reserved.id);
   if(verified.metadata.state!=='ready'||verified.bytes.byteLength!==bytes.byteLength||hash(verified.bytes)!==review.digest||!verified.bytes.every((b,i)=>b===bytes[i])||!current())return UNKNOWN;
   latest=Object.freeze({receipt:Object.freeze(Object.create(null)) as HostUploadReceipt,review,artifactId:reserved.id,store:intake});
   return Object.freeze({status:'ready',length:review.length,digest:review.digest,contentType:review.contentType});
  }catch(error){return error instanceof IntakeError&&error.code==='content_rejected'&&current()?REJECTED:UNKNOWN;}
  finally{busy=false;}
 }
 return Object.freeze({commit,committedReceipt,readWorkbook,disconnect(){connected=false;latest=null;}});
}
