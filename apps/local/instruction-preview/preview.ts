import type {FileHandle} from "node:fs/promises";
import {types} from "node:util";
import {inspectMemoryFile,MemoryPreviewError,type MemoryRevision} from "../memory-file.ts";

export const MAX_INSTRUCTION_BYTES=65_536;
const MAX_INSTRUCTION_POINTS=16_384;
export type InstructionBinding=Readonly<{
  workspaceId:string;subjectId:string;agentId:string;sourceRef:string;
  profileRevision:number;authorizationRevision:number;policyRevision:number;
  acceptedContentSha256:string|null;pendingReviewContentSha256:string|null;
}>;
type Observed=Readonly<{contentSha256:string;bytes:number}>;
export type InstructionFenceRequest=
  | Readonly<{phase:"before-read"|"read-failed";binding:InstructionBinding;handle:FileHandle;observed:null}>
  | Readonly<{phase:"before-recheck"|"before-exposure";binding:InstructionBinding;handle:FileHandle;observed:Observed}>;
export type InstructionPreviewFence=(request:InstructionFenceRequest)=>boolean;
export type InstructionPreviewKind="initial"|"unchanged"|"changed"|"pending-match"|"conflict";
export type InstructionPreview=Readonly<{kind:InstructionPreviewKind;binding:InstructionBinding;observed:MemoryRevision}>;
export type InstructionPreviewFailure="invalid_input"|"unavailable"|"too_large"|"invalid_text"|"changed_during_review";
export class InstructionPreviewError extends Error{
  readonly code:InstructionPreviewFailure;
  constructor(code:InstructionPreviewFailure){super("Instruction preview "+code);this.name="InstructionPreviewError";this.code=code;}
}
const fields=["workspaceId","subjectId","agentId","sourceRef","profileRevision","authorizationRevision","policyRevision","acceptedContentSha256","pendingReviewContentSha256"] as const;
function id(value:unknown):string{
  if(typeof value!=="string"||value.length<1||value.length>512||/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(value)||Array.from(value).length>256)throw new InstructionPreviewError("invalid_input");
  return value;
}
function revision(value:unknown,min:number):number{
  if(typeof value!=="number"||!Number.isSafeInteger(value)||value<min)throw new InstructionPreviewError("invalid_input");
  return value;
}
function digest(value:unknown):string|null{
  if(value===null)return null;
  if(typeof value!=="string"||value.length!==64||/[^0-9a-f]/.test(value))throw new InstructionPreviewError("invalid_input");
  return value;
}
function snapshot(raw:unknown):InstructionBinding{
  try{
    if(raw===null||typeof raw!=="object"||types.isProxy(raw)||Array.isArray(raw))throw new InstructionPreviewError("invalid_input");
    const proto=Object.getPrototypeOf(raw);
    if((proto!==Object.prototype&&proto!==null)||Reflect.ownKeys(raw).length!==fields.length)throw new InstructionPreviewError("invalid_input");
    function data(key:typeof fields[number]):unknown{
      const field=Object.getOwnPropertyDescriptor(raw,key);
      if(!field||field.enumerable!==true||!Object.hasOwn(field,"value"))throw new InstructionPreviewError("invalid_input");
      return field.value;
    }
    return Object.freeze({workspaceId:id(data("workspaceId")),subjectId:id(data("subjectId")),agentId:id(data("agentId")),sourceRef:id(data("sourceRef")),
      profileRevision:revision(data("profileRevision"),1),authorizationRevision:revision(data("authorizationRevision"),0),policyRevision:revision(data("policyRevision"),0),
      acceptedContentSha256:digest(data("acceptedContentSha256")),pendingReviewContentSha256:digest(data("pendingReviewContentSha256"))});
  }catch{throw new InstructionPreviewError("invalid_input");}
}
function fence(authorize:InstructionPreviewFence,request:InstructionFenceRequest):void{
  try{if(authorize(Object.freeze(request))!==true)throw new InstructionPreviewError("unavailable");}
  catch{throw new InstructionPreviewError("unavailable");}
}
function metadata(observation:MemoryRevision):Observed{
  return Object.freeze({contentSha256:observation.contentSha256,bytes:observation.bytes});
}
function classify(binding:InstructionBinding,observed:MemoryRevision):InstructionPreviewKind{
  if(binding.pendingReviewContentSha256!==null)return binding.pendingReviewContentSha256===observed.contentSha256?"pending-match":"conflict";
  if(binding.acceptedContentSha256===null)return "initial";
  return binding.acceptedContentSha256===observed.contentSha256?"unchanged":"changed";
}
export async function previewInstructionRevision(handle:FileHandle,rawBinding:InstructionBinding,authorize:InstructionPreviewFence,maxBytes=MAX_INSTRUCTION_BYTES):Promise<InstructionPreview>{
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>MAX_INSTRUCTION_BYTES||typeof authorize!=="function")throw new InstructionPreviewError("invalid_input");
  const binding=snapshot(rawBinding);
  const noObservation=(phase:"before-read"|"read-failed")=>fence(authorize,{phase,binding,handle,observed:null});
  async function read():Promise<MemoryRevision>{
    try{
      const result=await inspectMemoryFile(handle,maxBytes);
      if(result.text.length>2*MAX_INSTRUCTION_POINTS||Array.from(result.text).length>MAX_INSTRUCTION_POINTS||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uD800-\uDFFF]/u.test(result.text))throw new InstructionPreviewError("invalid_text");
      return result;
    }catch(error){
      noObservation("read-failed");
      if(error instanceof InstructionPreviewError)throw error;
      if(error instanceof MemoryPreviewError){
        if(error.code==="changed")throw new InstructionPreviewError("changed_during_review");
        if(error.code==="too-large")throw new InstructionPreviewError("too_large");
        if(error.code==="invalid-utf8")throw new InstructionPreviewError("invalid_text");
      }
      throw new InstructionPreviewError("unavailable");
    }
  }
  noObservation("before-read");
  const first=await read();
  fence(authorize,{phase:"before-recheck",binding,handle,observed:metadata(first)});
  const latest=await read();
  if(first.contentSha256!==latest.contentSha256||first.bytes!==latest.bytes||first.text!==latest.text){
    noObservation("read-failed");throw new InstructionPreviewError("changed_during_review");
  }
  fence(authorize,{phase:"before-exposure",binding,handle,observed:metadata(latest)});
  return Object.freeze({kind:classify(binding,latest),binding,observed:latest});
}
