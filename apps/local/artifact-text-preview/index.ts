import {types} from "node:util";
import {ArtifactIntake,MAX_ARTIFACT_BYTES} from "../artifact-intake/service.ts";

export const ARTIFACT_TEXT_PREVIEW_BYTES=8192;
export type ArtifactTextBinding=Readonly<{
  workspaceId:string;subjectId:string;authorizationRevision:string;storeRef:string;sessionRef:string;artifactId:string;selectionRevision:string;
}>;
type Phase="before-read"|"before-disclosure";
export type ArtifactTextAuthorityRequest=Readonly<{binding:ArtifactTextBinding;store:ArtifactIntake;session:object;phase:Phase}>;
export type CurrentArtifactTextAuthority=Readonly<{
  binding:ArtifactTextBinding;store:ArtifactIntake;session:object;selected:boolean;read:boolean;preview:boolean;
}>;
export type ArtifactTextResolver=(request:ArtifactTextAuthorityRequest)=>CurrentArtifactTextAuthority|null;
export type ArtifactTextPreview=Readonly<{
  kind:"inert-text-source";contentType:"text/plain"|"application/json";sourceByteLength:number;previewByteLength:number;truncated:boolean;text:string;
}>;
export class ArtifactTextUnavailable extends Error{
  readonly code="unavailable" as const;
  constructor(){super("Artifact text preview unavailable");this.name="ArtifactTextUnavailable";}
}
function need(ok:unknown):asserts ok{if(!ok)throw new ArtifactTextUnavailable();}
const keys=["workspaceId","subjectId","authorizationRevision","storeRef","sessionRef","artifactId","selectionRevision"] as const;
function exact(raw:unknown,fields:readonly string[]):Record<string,unknown>{
  need(raw!==null&&typeof raw==="object"&&!types.isProxy(raw)&&!Array.isArray(raw));
  const prototype=Object.getPrototypeOf(raw);need(prototype===Object.prototype||prototype===null);
  const actual=Reflect.ownKeys(raw);need(actual.length===fields.length&&fields.every(k=>actual.includes(k)));
  const values:Record<string,unknown>=Object.create(null);
  for(const key of fields){
    const d=Object.getOwnPropertyDescriptor(raw,key);need(d&&d.enumerable===true&&Object.hasOwn(d,"value"));values[key]=d.value;
  }
  return values;
}
function ident(raw:unknown):string{need(typeof raw==="string"&&raw.length>=1&&raw.length<=96&&!/[^a-zA-Z0-9_-]/.test(raw));return raw;}
function artifactId(raw:unknown):string{
  need(typeof raw==="string"&&raw.length===36&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(raw));return raw;
}
function bindingOf(raw:unknown):ArtifactTextBinding{
  const v=exact(raw,keys);
  return Object.freeze({workspaceId:ident(v.workspaceId),subjectId:ident(v.subjectId),authorizationRevision:ident(v.authorizationRevision),
    storeRef:ident(v.storeRef),sessionRef:ident(v.sessionRef),artifactId:artifactId(v.artifactId),selectionRevision:ident(v.selectionRevision)});
}
function same(a:ArtifactTextBinding,b:ArtifactTextBinding):boolean{return keys.every(k=>a[k]===b[k]);}
function project(raw:unknown,selected:string):ArtifactTextPreview{
  const r=exact(raw,["metadata","bytes"]),m=exact(r.metadata,["id","length","digest","contentType","state"]),bytes=r.bytes;
  const type=m.contentType,length=m.length,hash=m.digest;
  need(m.id===selected&&m.state==="ready"&&(type==="text/plain"||type==="application/json")&&
    typeof length==="number"&&Number.isSafeInteger(length)&&length>=0&&length<=MAX_ARTIFACT_BYTES&&
    typeof hash==="string"&&hash.length===64&&!/[^0-9a-f]/.test(hash)&&
    bytes!==null&&typeof bytes==="object"&&!types.isProxy(bytes)&&bytes instanceof Uint8Array&&Object.getPrototypeOf(bytes)===Uint8Array.prototype&&bytes.byteLength===length);
  const decoder=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
  const decoded=decoder.decode(bytes);
  need(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(decoded));
  let end=Math.min(length,ARTIFACT_TEXT_PREVIEW_BYTES);
  if(end<length){
    while(end>0&&(bytes[end]&0xc0)===0x80)end--;
    if(end>0&&bytes[end-1]===13&&bytes[end]===10)end--;
  }
  const text=end===length?decoded:decoder.decode(bytes.subarray(0,end));
  need(new TextEncoder().encode(text).byteLength===end);
  return Object.freeze({kind:"inert-text-source",contentType:type,sourceByteLength:length,previewByteLength:end,truncated:end<length,text});
}
export function previewSelectedArtifactText(store:ArtifactIntake,session:object,rawBinding:ArtifactTextBinding,authorize:ArtifactTextResolver):ArtifactTextPreview{
  try{
    need(store!==null&&typeof store==="object"&&!types.isProxy(store)&&Object.getPrototypeOf(store)===ArtifactIntake.prototype&&
      session!==null&&typeof session==="object"&&!types.isProxy(session)&&typeof authorize==="function"&&!types.isProxy(authorize));
    const binding=bindingOf(rawBinding);
    function fence(phase:Phase):void{
      const p=exact(authorize(Object.freeze({binding,store,session,phase})),["binding","store","session","selected","read","preview"]);
      need(p.store===store&&p.session===session&&p.selected===true&&p.read===true&&p.preview===true&&same(binding,bindingOf(p.binding)));
    }
    fence("before-read");
    const result=project(ArtifactIntake.prototype.read.call(store,session,binding.artifactId),binding.artifactId);
    fence("before-disclosure");return result;
  }catch{throw new ArtifactTextUnavailable();}
}
