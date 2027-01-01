import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {previewFromNoteEditor,type NoteEditorPort,type EditorSelection} from '../../../packages/connectors/src/note-selection.ts';
import type {ReviewedSelection,SelectionAuthorityRequest,CurrentSelectionAuthority} from '../note-attachment-intake/index.ts';
import {bindReviewedSelectedNote,SELECTED_NOTE_BYTES} from './index.ts';
export const selectedSource='Selected नमस्ते 😄\r\nsecond line <literal>';
export const replacementSource='Different selected text';
const wholeCanary='UNSELECTED_SYNTHETIC_CANARY';
function rangeFor(text:string,start:number):EditorSelection{const lines=text.split(/\r\n|\r|\n/);return {anchor:{line:start,ch:0},head:{line:start+lines.length-1,ch:lines.at(-1)!.length}};}
export function createSelectedNoteFixture(){
 const path=join(mkdtempSync(join(tmpdir(),'nimmee-selected-note-workflow-')),'private.sqlite'),session=Object.freeze({kind:'synthetic-selected-session'});
 let database=new DatabaseSync(path),text=selectedSource,offset=10,rangeReads=0,selectionReads=0,wholeReads=0,reads=0,stores=0,sequence=0,approved=false,read=true,write=true,expiresAt=Date.now()+3_600_000,rangeDrift=false,closed=false;
 let hook:((request:SelectionAuthorityRequest)=>void)|undefined,foreignHandle:object|undefined;
 const editor:NoteEditorPort={listSelections(){rangeReads++;return [rangeFor(text,offset+(rangeDrift?rangeReads%2:0))];},getSelection(){selectionReads++;return text;},get getValue():()=>string{wholeReads++;throw new Error(wholeCanary);}};
 function makeBinding():ReviewedSelection{
  const preview=previewFromNoteEditor({workspaceId:'fixture-workspace',agentId:'fixture-agent',mode:'selection',maxBytes:SELECTED_NOTE_BYTES},editor);if(preview.status!=='review-required')throw new Error('Invalid synthetic selection');
  const n=++sequence;return Object.freeze({workspaceId:'fixture-workspace',subjectId:'fixture-owner',agentId:'fixture-agent',storeRef:'fixture-store',sessionRef:'fixture-session',editorRef:'fixture-editor',authorizationRevision:'fixture-auth',policyRevision:'fixture-policy',selectionRevision:'selection-'+n,reviewId:'review-'+n,reviewDigest:preview.reviewDigest,requestKey:'request-'+n,maxBytes:SELECTED_NOTE_BYTES});
 }
 let binding=makeBinding(),liveBinding=binding;rangeReads=selectionReads=wholeReads=0;
 const authorize=(request:SelectionAuthorityRequest):CurrentSelectionAuthority|null=>{
  hook?.(request);if(!approved)return null;
  return {binding:liveBinding,database,editor,session:(foreignHandle??session),approved:true,expiresAt,read,write};
 };
 let port=bindReviewedSelectedNote(database,editor,session,binding,authorize);
 function rows(){return database.prepare("SELECT name FROM main.sqlite_schema WHERE name='artifact_intake_v1'").get()?database.prepare('SELECT * FROM main.artifact_intake_v1 ORDER BY request_key').all():[];}
 return {get bound(){return port;},get binding(){return binding;},readReview(){reads++;return port.readReview();},store(key:unknown){stores++;return port.store(key);},
  counts:()=>({rangeReads,selectionReads,wholeReads,reads,stores,rows:rows().length,ready:rows().filter(x=>x.state==='ready').length}),rows,tableExists:()=>database.prepare("SELECT name FROM main.sqlite_schema WHERE name='artifact_intake_v1'").get()!==undefined,
  setApproved(v:boolean){approved=v;},setRead(v:boolean){read=v;},setWrite(v:boolean){write=v;},setExpiry(v:number){expiresAt=v;},setHook(v:typeof hook){hook=v;},setForeignSession(v:boolean){foreignHandle=v?Object.freeze({kind:'foreign'}):undefined;},
  setText(v:string,changeSelection=true){text=v;if(changeSelection)liveBinding=Object.freeze({...binding,selectionRevision:'changed-selection'});},
  changeRange(){offset++;liveBinding=Object.freeze({...binding,selectionRevision:'changed-range'});},setRangeDrift(v:boolean){rangeDrift=v;},
  approveFreshSelection(){port.disconnect();rangeDrift=false;binding=makeBinding();liveBinding=binding;approved=read=write=true;foreignHandle=undefined;expiresAt=Date.now()+3_600_000;port=bindReviewedSelectedNote(database,editor,session,binding,authorize);},
  borrow(raw:ReviewedSelection){return bindReviewedSelectedNote(database,editor,session,raw,authorize);},
  reopen(){if(closed)throw new Error('Fixture closed');port.disconnect();database.close();database=new DatabaseSync(path);port=bindReviewedSelectedNote(database,editor,session,binding,authorize);},
  close(){if(!closed){port.disconnect();database.close();closed=true;}},
 };
}
