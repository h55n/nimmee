import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {bindSelectedFileIntake,type UploadReview,type HostUploadReceipt,type HostWorkbookSelection,type HostWorkbookWitness} from '../selected-file-intake/index.ts';
import type {ArtifactAuthority} from '../artifact-intake/service.ts';
import {reviewOf,sameReview,unknown,type Observed,MAX_WORKBOOK} from './shape.ts';
export const scope=Object.freeze({workspaceId:'fixture-workspace',subjectId:'fixture-owner',revision:'fixture-revision'});
const foreignScope=Object.freeze({...scope,subjectId:'fixture-foreign'});
const unavailable=():never=>{throw Error('Workbook unavailable');};
type Saved=Readonly<{review:UploadReview;receipt:HostUploadReceipt;observation:string;response:Observed}>;
type Selected={saved:Saved;refs:HostWorkbookSelection;key:string;witnessedId:string|null};
export function createWorkflowFixture(){
 const directory=mkdtempSync(join(tmpdir(),'nimmee-uploaded-workbook-')),path=join(directory,'private.sqlite');
 let db:DatabaseSync;try{db=new DatabaseSync(path);}catch(error){rmSync(directory,{recursive:true,force:true});throw error;}
 const session=Object.freeze({}),foreignSession=Object.freeze({});
 let authority:ArtifactAuthority|null=Object.freeze({...scope,expiresAt:Date.now()+3600000,read:true,write:true});
 const foreignAuth:ArtifactAuthority=Object.freeze({...foreignScope,expiresAt:Date.now()+3600000,read:true,write:true});
 let closed=false,busy=false,previewAllowed=true,last:Saved|null=null,selected:Selected|null=null,commits=0,opens=0,reads=0,storeRef=randomUUID();
 const sessionRef=randomUUID();
 const bind=()=>bindSelectedFileIntake(db,session,scope,value=>value===session?authority:null);
 let intake=bind();
 function rows(){return db.prepare("SELECT name FROM main.sqlite_schema WHERE name='artifact_intake_v1'").get()?db.prepare('SELECT * FROM main.artifact_intake_v1 ORDER BY request_key').all():[];}
 function clear(){last=null;selected=null;}
 function current(saved:Saved){return !closed&&!busy&&last===saved&&intake.committedReceipt(saved.review)===saved.receipt;}
 async function commit(raw:unknown,bytes:Uint8Array):Promise<Observed>{
  if(closed||busy)return unknown;
  const review=reviewOf(raw);clear();busy=true;commits++;
  const bound=intake;
  try{
   const result=await bound.commit(review,bytes);
   if(closed||bound!==intake)return unknown;
   if(result.status!=='ready')return Object.freeze({result,observation:null});
   const receipt=bound.committedReceipt(review);if(!receipt)return unknown;
   const observation=randomUUID(),response=Object.freeze({result,observation});
   last=Object.freeze({review,receipt,observation,response});return response;
  }finally{busy=false;}
 }
 function reconcile(raw:unknown):Observed{
  const review=reviewOf(raw),saved=last;
  if(!saved||!sameReview(saved.review,review)||!current(saved))return unknown;
  return saved.response;
 }
 function load(entry:Selected){
  const authorize=(w:HostWorkbookWitness)=>{
   if(selected!==entry||!previewAllowed||!current(entry.saved))return null;
   const b=w.binding;
   if(b.workspaceId!==scope.workspaceId||b.subjectId!==scope.subjectId||b.authorizationRevision!==scope.revision||b.storeRef!==entry.refs.storeRef||b.sessionRef!==entry.refs.sessionRef||b.selectionRevision!==entry.refs.selectionRevision)return null;
   if(entry.witnessedId===null)entry.witnessedId=b.artifactId;
   if(entry.witnessedId!==b.artifactId)return null;
   return {binding:b,selected:true,read:true,preview:true};
  };
  try{
   if(selected!==entry||!previewAllowed||!current(entry.saved))return unavailable();
   const value=intake.readWorkbook(entry.saved.receipt,entry.refs,authorize);
   if(selected!==entry||!previewAllowed||!current(entry.saved)||!entry.witnessedId)return unavailable();
   return Object.freeze({selectionKey:entry.key,source:value.source});
  }catch{if(selected===entry)selected=null;return unavailable();}
 }
 function open(observation:string){
  const saved=last;
  if(!saved||saved.observation!==observation||!previewAllowed||!current(saved)||saved.review.contentType!=='application/json'||saved.review.length<1||saved.review.length>MAX_WORKBOOK)return unavailable();
  const entry:Selected={saved,refs:Object.freeze({storeRef,sessionRef,selectionRevision:randomUUID()}),key:randomBytes(32).toString('hex'),witnessedId:null};
  selected=entry;opens++;load(entry);return Object.freeze({selectionKey:entry.key});
 }
 function read(key:string){const entry=selected;if(!entry||entry.key!==key)return unavailable();reads++;return load(entry);}
 function retire(key:string){if(selected?.key===key)selected=null;return Object.freeze({retired:true});}
 return {directory,commit,reconcile,open,read,retire,rows,counts:()=>({commits,opens,reads,rows:rows().length}),
  selectedIdentity:()=>selected?.witnessedId??null,
  setPreviewAllowed(value:boolean){previewAllowed=value;if(!value)selected=null;},
  setAuthority(value:ArtifactAuthority|null){authority=value;if(!value||value.workspaceId!==scope.workspaceId||value.subjectId!==scope.subjectId||value.revision!==scope.revision||!value.read||!value.write)clear();},
  get authority(){return authority;},
  async seedForeign(review:UploadReview,bytes:Uint8Array){const other=bindSelectedFileIntake(db,foreignSession,foreignScope,value=>value===foreignSession?foreignAuth:null);try{return await other.commit(review,bytes);}finally{other.disconnect();}},
  reopen(){if(closed||busy)return unavailable();clear();intake.disconnect();db.close();try{db=new DatabaseSync(path);intake=bind();storeRef=randomUUID();}catch(error){closed=true;try{if(db.isOpen)db.close();}finally{rmSync(directory,{recursive:true,force:true});}throw error;}},
  close(){if(!closed){closed=true;clear();intake.disconnect();try{db.close();}finally{rmSync(directory,{recursive:true,force:true});}}}
 };
}
export type WorkflowFixture=ReturnType<typeof createWorkflowFixture>;
