import {createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {types} from "node:util";
import {ArtifactIntake, MAX_ARTIFACT_BYTES} from "../artifact-intake/service.ts";
import {previewFromNoteEditor} from "../../../packages/connectors/src/note-selection.ts";
import type {NoteEditorPort, NotePreview} from "../../../packages/connectors/src/note-selection.ts";
import type {ArtifactAuthority, ArtifactMetadata} from "../artifact-intake/service.ts";

export type ReviewedSelection = Readonly<{
  workspaceId:string;subjectId:string;agentId:string;storeRef:string;sessionRef:string;editorRef:string;
  authorizationRevision:string;policyRevision:string;selectionRevision:string;reviewId:string;reviewDigest:string;
  requestKey:string;maxBytes:number;
}>;
type Phase = "before-reserve" | "reserve" | "stage" | "before-complete" | "complete" | "read" | "before-disclosure";
export type SelectionAuthorityRequest = Readonly<{
  phase:Phase;observation:"before-selection"|"after-selection";
  binding:ReviewedSelection;database:DatabaseSync;editor:NoteEditorPort;session:object;
}>;
export type CurrentSelectionAuthority = Readonly<{
  binding:ReviewedSelection;database:DatabaseSync;editor:NoteEditorPort;session:object;
  approved:true;expiresAt:number;read:boolean;write:boolean;
}>;
export type SelectionAuthorityResolver = (request:SelectionAuthorityRequest)=>CurrentSelectionAuthority|null;
export type ReadyNoteAttachment = Readonly<{
  id:string;length:number;digest:string;contentType:"text/plain";state:"ready";
}>;

export class NoteAttachmentUnavailable extends Error{
  readonly code="unavailable" as const;
  constructor(){super("Selected attachment unavailable");this.name="NoteAttachmentUnavailable";}
}
function need(ok:unknown):asserts ok{if(!ok)throw new NoteAttachmentUnavailable();}
const bindingKeys=["workspaceId","subjectId","agentId","storeRef","sessionRef","editorRef","authorizationRevision","policyRevision","selectionRevision","reviewId","reviewDigest","requestKey","maxBytes"] as const;
function exact(raw:unknown,keys:readonly string[]):Map<string,unknown>{
  need(raw!==null&&typeof raw==="object"&&!types.isProxy(raw)&&!Array.isArray(raw));
  const prototype=Object.getPrototypeOf(raw);need(prototype===Object.prototype||prototype===null);
  const provided=Reflect.ownKeys(raw);need(provided.length===keys.length&&keys.every(k=>provided.includes(k)));
  const fields=new Map<string,unknown>();
  for(const key of keys){
    const descriptor=Object.getOwnPropertyDescriptor(raw,key);
    need(descriptor&&descriptor.enumerable===true&&Object.hasOwn(descriptor,"value"));fields.set(key,descriptor.value);
  }
  return fields;
}
function ident(raw:unknown):string{
  need(typeof raw==="string"&&raw.length>=1&&raw.length<=96&&!/[^A-Za-z0-9_-]/.test(raw));return raw;
}
function digest(raw:unknown):string{
  need(typeof raw==="string"&&raw.length===64&&!/[^0-9a-f]/.test(raw));return raw;
}
function snapshot(raw:unknown):ReviewedSelection{
  const r=exact(raw,bindingKeys),maxBytes=r.get("maxBytes");
  need(typeof maxBytes==="number"&&Number.isSafeInteger(maxBytes)&&maxBytes>=1&&maxBytes<=MAX_ARTIFACT_BYTES);
  return Object.freeze({
    workspaceId:ident(r.get("workspaceId")),subjectId:ident(r.get("subjectId")),agentId:ident(r.get("agentId")),
    storeRef:ident(r.get("storeRef")),sessionRef:ident(r.get("sessionRef")),editorRef:ident(r.get("editorRef")),
    authorizationRevision:ident(r.get("authorizationRevision")),policyRevision:ident(r.get("policyRevision")),
    selectionRevision:ident(r.get("selectionRevision")),reviewId:ident(r.get("reviewId")),reviewDigest:digest(r.get("reviewDigest")),
    requestKey:ident(r.get("requestKey")),maxBytes,
  });
}
function hash(bytes:Uint8Array|string):string{return createHash("sha256").update(bytes).digest("hex");}
function same(a:ReviewedSelection,b:ReviewedSelection):boolean{return bindingKeys.every(k=>a[k]===b[k]);}
function narrowRevision(binding:ReviewedSelection):string{
  return hash(JSON.stringify(["nimmee-private-reviewed-selection-intake-v1",...bindingKeys.map(k=>binding[k])]));
}
function validateMetadata(record:ArtifactMetadata,bytes:Uint8Array,sha256:string):void{
  need(record.length===bytes.byteLength&&record.digest===sha256&&record.contentType==="text/plain"&&
    typeof record.id==="string"&&record.id.length===36&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(record.id));
}

export async function intakeReviewedSelection(
  database:DatabaseSync,editor:NoteEditorPort,session:object,rawBinding:ReviewedSelection,
  authorize:SelectionAuthorityResolver,
):Promise<ReadyNoteAttachment>{
  try{
    need(database!==null&&typeof database==="object"&&!types.isProxy(database)&&Object.getPrototypeOf(database)===DatabaseSync.prototype&&
      editor!==null&&typeof editor==="object"&&!types.isProxy(editor)&&session!==null&&typeof session==="object"&&!types.isProxy(session)&&
      typeof authorize==="function"&&!types.isProxy(authorize));
    const binding=snapshot(rawBinding);
    let expiryCeiling=Number.MAX_SAFE_INTEGER;
    function current(phase:Phase,observation:SelectionAuthorityRequest["observation"]):Readonly<{expiresAt:number;read:true;write:true}>{
      const proof=exact(authorize(Object.freeze({phase,observation,binding,database,editor,session})),
        ["binding","database","editor","session","approved","expiresAt","read","write"]);
      const read=proof.get("read"),write=proof.get("write");
      need(proof.get("database")===database&&proof.get("editor")===editor&&proof.get("session")===session&&
        proof.get("approved")===true&&read===true&&write===true&&same(binding,snapshot(proof.get("binding"))));
      const expiresAt=proof.get("expiresAt");
      need(typeof expiresAt==="number"&&Number.isSafeInteger(expiresAt));
      expiryCeiling=Math.min(expiryCeiling,expiresAt);need(Date.now()<expiryCeiling);
      return {expiresAt:expiryCeiling,read,write};
    }
    function fresh(phase:Phase):Readonly<{preview:NotePreview;authority:Readonly<{expiresAt:number;read:true;write:true}>}>{
      current(phase,"before-selection");
      const preview=previewFromNoteEditor({workspaceId:binding.workspaceId,agentId:binding.agentId,mode:"selection",maxBytes:binding.maxBytes},editor);
      need(preview.status==="review-required"&&preview.mode==="selection"&&preview.reviewDigest===binding.reviewDigest&&
        !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(preview.attachment.text));
      const authority=current(phase,"after-selection");
      return {preview,authority};
    }
    const initial=fresh("before-reserve").preview;
    const bytes=new TextEncoder().encode(initial.attachment.text);
    const sha256=initial.attachment.sha256;
    need(bytes.byteLength===initial.attachment.byteLength&&bytes.byteLength>0&&bytes.byteLength<=binding.maxBytes&&hash(bytes)===sha256);
    const revision=narrowRevision(binding);
    const privateToken=Object.freeze({});
    let phase:Phase="reserve";
    const intake=new ArtifactIntake(database,(token):ArtifactAuthority|null=>{
      if(token!==privateToken)return null;
      try{
        const {authority}=fresh(phase);
        return Object.freeze({workspaceId:binding.workspaceId,subjectId:binding.subjectId,revision,
          expiresAt:authority.expiresAt,read:authority.read,write:authority.write});
      }catch{return null;}
    });
    const reserved=intake.reserve(privateToken,{requestKey:binding.requestKey,length:bytes.byteLength,digest:sha256,contentType:"text/plain"});
    validateMetadata(reserved,bytes,sha256);
    need(reserved.state!=="rejected");
    if(reserved.state==="reserved"){
      phase="stage";
      const source=new ReadableStream<Uint8Array>({pull(controller){controller.enqueue(bytes);controller.close();}},{highWaterMark:0});
      const staged=await intake.stage(privateToken,reserved.id,source);
      validateMetadata(staged,bytes,sha256);need(staged.id===reserved.id&&(staged.state==="quarantined"||staged.state==="ready"));
    }
    fresh("before-complete");
    phase="complete";
    const completed=intake.complete(privateToken,reserved.id);
    validateMetadata(completed,bytes,sha256);need(completed.id===reserved.id&&completed.state==="ready");
    phase="read";
    const verified=intake.read(privateToken,reserved.id);
    validateMetadata(verified.metadata,bytes,sha256);
    need(verified.metadata.id===reserved.id&&verified.metadata.state==="ready"&&
      verified.bytes.byteLength===bytes.byteLength&&hash(verified.bytes)===sha256);
    fresh("before-disclosure");
    return Object.freeze({id:reserved.id,length:bytes.byteLength,digest:sha256,contentType:"text/plain",state:"ready"});
  }catch{throw new NoteAttachmentUnavailable();}
}
