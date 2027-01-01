import {types} from "node:util";
import {LocalJournal} from "../src/journal.ts";

export type DiagnosticBinding=Readonly<{
  workspaceId:string;ownerId:string;viewerId:string;runId:string;journalRef:string;
  authorizationRevision:number;policyRevision:number;selectionRevision:number;
}>;
export type DiagnosticFenceRequest=Readonly<{phase:"before-read"|"before-disclosure";binding:DiagnosticBinding;journal:LocalJournal}>;
export type DiagnosticPreviewFence=(request:DiagnosticFenceRequest)=>boolean;
const states=["queued","running","waiting","cancelled","succeeded","failed"] as const;
const approvals=["none","pending","approved","consumed","denied","revoked"] as const;
const effects=["none","dispatching","applied"] as const;
type State=typeof states[number];
type Approval=typeof approvals[number];
type Effect=typeof effects[number];
type ReceiptState={effect:"none"|"dispatching";receiptPresent:false}|{effect:"applied";receiptPresent:true};
type ProjectedRun=
  | {state:"queued";approval:"none"|"approved";effect:"none";receiptPresent:false}
  | {state:"waiting";approval:"pending";effect:"none";receiptPresent:false}
  | {state:"running";approval:"consumed";effect:"dispatching";receiptPresent:false}
  | {state:"cancelled";approval:"none"|"denied"|"revoked";effect:"none";receiptPresent:false}
  | ({state:"cancelled";approval:"consumed"}&ReceiptState)
  | {state:"succeeded";approval:"consumed";effect:"applied";receiptPresent:true}
  | {state:"failed";approval:"revoked"|"consumed";effect:"none";receiptPresent:false};
export type DiagnosticPreview=Readonly<{source:"local-offline-fixture"}&ProjectedRun>;
type Candidate=Readonly<{source:"local-offline-fixture";state:State;approval:Approval;effect:Effect;receiptPresent:boolean}>;
export class DiagnosticPreviewError extends Error{
  readonly code="unavailable" as const;
  constructor(){super("Diagnostic preview unavailable");this.name="DiagnosticPreviewError";}
}
function need(ok:unknown):asserts ok{if(!ok)throw new DiagnosticPreviewError();}
const bindingFields=["workspaceId","ownerId","viewerId","runId","journalRef","authorizationRevision","policyRevision","selectionRevision"] as const;
function dataRecord(raw:unknown,required:readonly string[],optional:readonly string[]=[]):Map<string,PropertyDescriptor>{
  need(raw!==null&&typeof raw==="object"&&!types.isProxy(raw)&&!Array.isArray(raw));
  const prototype=Object.getPrototypeOf(raw);need(prototype===Object.prototype||prototype===null);
  const keys=Reflect.ownKeys(raw);need(keys.length>=required.length&&keys.length<=required.length+optional.length&&required.every(k=>keys.includes(k)));
  const data=new Map<string,PropertyDescriptor>();
  for(const key of keys){
    need(typeof key==="string"&&(required.includes(key)||optional.includes(key)));
    const descriptor=Object.getOwnPropertyDescriptor(raw,key);need(descriptor&&descriptor.enumerable===true&&Object.hasOwn(descriptor,"value"));data.set(key,descriptor);
  }
  return data;
}
function id(v:unknown):string{need(typeof v==="string"&&v.length>=1&&v.length<=128&&!/[^-A-Za-z0-9_:.]/.test(v));return v;}
function revision(v:unknown,min:number):number{need(typeof v==="number"&&Number.isSafeInteger(v)&&v>=min);return v;}
function snapshot(raw:DiagnosticBinding):DiagnosticBinding{
  const data=dataRecord(raw,bindingFields);
  return Object.freeze({workspaceId:id(data.get("workspaceId")?.value),ownerId:id(data.get("ownerId")?.value),viewerId:id(data.get("viewerId")?.value),runId:id(data.get("runId")?.value),journalRef:id(data.get("journalRef")?.value),
    authorizationRevision:revision(data.get("authorizationRevision")?.value,0),policyRevision:revision(data.get("policyRevision")?.value,0),selectionRevision:revision(data.get("selectionRevision")?.value,1)});
}
function member<T extends string>(v:unknown,allowed:readonly T[]):T{
  const selected=allowed.find(item=>item===v);need(selected!==undefined);return selected;
}
function coherent(candidate:Candidate):candidate is DiagnosticPreview{
  const {state,approval,effect,receiptPresent}=candidate;
  if(receiptPresent!==(effect==="applied"))return false;
  switch(state){
    case "queued":return (approval==="none"||approval==="approved")&&effect==="none";
    case "waiting":return approval==="pending"&&effect==="none";
    case "running":return approval==="consumed"&&effect==="dispatching";
    case "cancelled":return approval==="consumed"||((approval==="none"||approval==="denied"||approval==="revoked")&&effect==="none");
    case "succeeded":return approval==="consumed"&&effect==="applied";
    case "failed":return (approval==="revoked"||approval==="consumed")&&effect==="none";
  }
}
function approvalStatus(raw:unknown):Approval{
  const a=dataRecord(raw,["id","digest","expiresAt","status","intent"]);
  id(a.get("id")?.value);
  const hash=a.get("digest")?.value,expiry=a.get("expiresAt")?.value;
  need(typeof hash==="string"&&hash.length===64&&!/[^0-9a-f]/.test(hash));
  need(typeof expiry==="string"&&expiry.length<=32&&Number.isFinite(Date.parse(expiry))&&new Date(Date.parse(expiry)).toISOString()===expiry);
  const intent=dataRecord(a.get("intent")?.value,["accountId","operation","destination","payload","attachmentDigests","maxChargeMicroUsd","preconditions"]);
  need(intent.get("accountId")?.value==="demo-account"&&intent.get("operation")?.value==="demo.deliver"&&intent.get("maxChargeMicroUsd")?.value==="0"&&typeof intent.get("destination")?.value==="string");
  const payload=dataRecord(intent.get("payload")?.value,["text"]),preconditions=dataRecord(intent.get("preconditions")?.value,["resourceId","resourceVersion"]),attachments=intent.get("attachmentDigests")?.value;
  need(typeof payload.get("text")?.value==="string"&&typeof preconditions.get("resourceId")?.value==="string"&&preconditions.get("resourceVersion")?.value==="1");
  need(!types.isProxy(attachments)&&Array.isArray(attachments)&&Object.getPrototypeOf(attachments)===Array.prototype&&attachments.length===0&&Reflect.ownKeys(attachments).length===1);
  const status=member(a.get("status")?.value,approvals);need(status!=="none");return status;
}
function project(raw:unknown,runId:string):DiagnosticPreview{
  const data=dataRecord(raw,["id","state","version","effect"],["approval","receipt"]);
  need(data.get("id")?.value===runId);
  const version=data.get("version")?.value;need(typeof version==="string"&&version.length>=1&&version.length<=16&&version[0]!=="0"&&!/[^0-9]/.test(version)&&Number.isSafeInteger(Number(version)));
  const state=member(data.get("state")?.value,states),effect=member(data.get("effect")?.value,effects);
  const approval=data.has("approval")?approvalStatus(data.get("approval")?.value):"none";
  const receiptPresent=data.has("receipt");
  if(receiptPresent)id(data.get("receipt")?.value);
  const candidate:Candidate={source:"local-offline-fixture",state,approval,effect,receiptPresent};
  need(coherent(candidate));
  return Object.freeze(candidate);
}
export function previewDiagnosticReport(journal:LocalJournal,rawBinding:DiagnosticBinding,authorize:DiagnosticPreviewFence):DiagnosticPreview{
  try{
    need(typeof authorize==="function"&&journal!==null&&typeof journal==="object"&&!types.isProxy(journal)&&Object.getPrototypeOf(journal)===LocalJournal.prototype);
    const binding=snapshot(rawBinding);
    need(authorize(Object.freeze({phase:"before-read",binding,journal}))===true);
    const result=project(LocalJournal.prototype.get.call(journal,binding.runId),binding.runId);
    need(authorize(Object.freeze({phase:"before-disclosure",binding,journal}))===true);
    return result;
  }catch{throw new DiagnosticPreviewError();}
}
