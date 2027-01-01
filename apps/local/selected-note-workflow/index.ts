import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {types} from 'node:util';
import {previewFromNoteEditor,type NoteEditorPort} from '../../../packages/connectors/src/note-selection.ts';
import {intakeReviewedSelection,type ReviewedSelection,type SelectionAuthorityResolver,type SelectionAuthorityRequest,type CurrentSelectionAuthority} from '../note-attachment-intake/index.ts';
export const SELECTED_NOTE_BYTES=8192;
export type SelectedNoteReview=Readonly<{status:'review';viewKey:string;text:string;length:number;digest:string;contentType:'text/plain'}>;
export type SelectedNoteReady=Readonly<{status:'ready';length:number;digest:string;contentType:'text/plain'}>;
export type SelectedNoteFailure=Readonly<{status:'unavailable'|'changed'|'unknown'}>;
const UNAVAILABLE=Object.freeze({status:'unavailable'} as const),CHANGED=Object.freeze({status:'changed'} as const),UNKNOWN=Object.freeze({status:'unknown'} as const);
const keys=['workspaceId','subjectId','agentId','storeRef','sessionRef','editorRef','authorizationRevision','policyRevision','selectionRevision','reviewId','reviewDigest','requestKey','maxBytes'] as const;
function exact(raw:unknown,fields:readonly string[]):Record<string,unknown>{
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||types.isProxy(raw))throw new Error('Selected note unavailable');const p=Object.getPrototypeOf(raw),d=Object.getOwnPropertyDescriptors(raw);
 if((p!==Object.prototype&&p!==null)||Reflect.ownKeys(d).length!==fields.length||fields.some(k=>!Object.hasOwn(d,k)||!Object.hasOwn(d[k],'value')||!d[k].enumerable))throw new Error('Selected note unavailable');return Object.fromEntries(fields.map(k=>[k,d[k].value]));
}
function id(raw:unknown):string{if(typeof raw!=='string'||!/^[A-Za-z0-9_-]{1,96}(?![\s\S])/.test(raw))throw new Error('Selected note unavailable');return raw;}
function digest(raw:unknown):string{if(typeof raw!=='string'||!/^[a-f0-9]{64}(?![\s\S])/.test(raw))throw new Error('Selected note unavailable');return raw;}
function bindingOf(raw:unknown):ReviewedSelection{
 const b=exact(raw,keys),maxBytes=b.maxBytes;if(typeof maxBytes!=='number'||!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>SELECTED_NOTE_BYTES)throw new Error('Selected note unavailable');
 return Object.freeze({workspaceId:id(b.workspaceId),subjectId:id(b.subjectId),agentId:id(b.agentId),storeRef:id(b.storeRef),sessionRef:id(b.sessionRef),editorRef:id(b.editorRef),authorizationRevision:id(b.authorizationRevision),policyRevision:id(b.policyRevision),selectionRevision:id(b.selectionRevision),reviewId:id(b.reviewId),reviewDigest:digest(b.reviewDigest),requestKey:id(b.requestKey),maxBytes});
}
const sameBinding=(a:ReviewedSelection,b:ReviewedSelection)=>keys.every(k=>a[k]===b[k]);
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
type SelectedText=Readonly<{text:string;length:number;digest:string;contentType:'text/plain'}>;
const sameText=(a:SelectedText,b:SelectedText)=>a.text===b.text&&a.length===b.length&&a.digest===b.digest&&a.contentType===b.contentType;
export function bindReviewedSelectedNote(database:DatabaseSync,editor:NoteEditorPort,session:object,rawBinding:ReviewedSelection,authorize:SelectionAuthorityResolver){
 if(!database||types.isProxy(database)||Object.getPrototypeOf(database)!==DatabaseSync.prototype||!editor||typeof editor!=='object'||types.isProxy(editor)||!session||typeof session!=='object'||types.isProxy(session)||typeof authorize!=='function'||types.isProxy(authorize))throw new Error('Selected note unavailable');
 const binding=bindingOf(rawBinding);let connected=true,busy=false,expiryCeiling=Number.MAX_SAFE_INTEGER,pending:Readonly<{viewKey:string;selected:SelectedText}>|null=null;
 function current(request:SelectionAuthorityRequest):CurrentSelectionAuthority|null{
  if(!connected)return null;
  try{
   if(request.database!==database||request.editor!==editor||request.session!==session||!sameBinding(binding,bindingOf(request.binding)))return null;
   const p=exact(authorize(request),['binding','database','editor','session','approved','expiresAt','read','write']);
   if(!connected||p.database!==database||p.editor!==editor||p.session!==session||p.approved!==true||p.read!==true||p.write!==true||!sameBinding(binding,bindingOf(p.binding))||typeof p.expiresAt!=='number'||!Number.isSafeInteger(p.expiresAt))return null;
   expiryCeiling=Math.min(expiryCeiling,p.expiresAt);if(Date.now()>=expiryCeiling)return null;
   return Object.freeze({binding,database,editor,session,approved:true,expiresAt:expiryCeiling,read:true,write:true});
  }catch{return null;}
 }
 function fence(observation:'before-selection'|'after-selection'){
  if(!current(Object.freeze({phase:'before-reserve',observation,binding,database,editor,session})))throw new Error('Selected note unavailable');
 }
 function fresh():SelectedText{
  fence('before-selection');const preview=previewFromNoteEditor({workspaceId:binding.workspaceId,agentId:binding.agentId,mode:'selection',maxBytes:binding.maxBytes},editor);
  if(preview.status!=='review-required'||preview.mode!=='selection'||preview.reviewDigest!==binding.reviewDigest||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(preview.attachment.text))throw new Error('Selected note unavailable');
  const text=preview.attachment.text,bytes=new TextEncoder().encode(text),length=bytes.byteLength,sha=hash(bytes);
  if(length<1||length>binding.maxBytes||length!==preview.attachment.byteLength||sha!==preview.attachment.sha256)throw new Error('Selected note unavailable');
  fence('after-selection');return Object.freeze({text,length,digest:sha,contentType:'text/plain'});
 }
 function readReview():SelectedNoteReview|SelectedNoteFailure{
  if(!connected||busy)return UNAVAILABLE;pending=null;
  try{const selected=fresh(),viewKey=randomUUID();if(!connected)return UNAVAILABLE;pending=Object.freeze({viewKey,selected});return Object.freeze({status:'review',viewKey,...selected});}catch{return UNAVAILABLE;}
 }
 async function store(expectedViewKey:unknown):Promise<SelectedNoteReady|SelectedNoteFailure>{
  if(!connected||busy)return UNKNOWN;const captured=pending;
  if(!captured||typeof expectedViewKey!=='string'||expectedViewKey!==captured.viewKey){pending=null;return CHANGED;}
  busy=true;
  let intakeStarted=false;
  try{
   const before=fresh();if(!sameText(before,captured.selected)){pending=null;return CHANGED;}
   intakeStarted=true;
   const result=await intakeReviewedSelection(database,editor,session,binding,current),after=fresh();
   if(!connected||!sameText(before,after)){pending=null;return UNKNOWN;}
   if(result.state!=='ready'||result.contentType!=='text/plain'||result.length!==before.length||result.digest!==before.digest||typeof result.id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}(?![\s\S])/.test(result.id))return UNKNOWN;
   return Object.freeze({status:'ready',length:result.length,digest:result.digest,contentType:'text/plain'});
  }catch{if(!intakeStarted)pending=null;return UNKNOWN;}finally{busy=false;}
 }
 return Object.freeze({readReview,store,disconnect(){connected=false;pending=null;}});
}
