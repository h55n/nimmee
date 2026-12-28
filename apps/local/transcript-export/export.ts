import {createHash} from "node:crypto";
import {performance} from "node:perf_hooks";
import {types} from "node:util";

export type ExportScope=Readonly<{workspace:string;member:string;device:string;thread:string;epoch:string;authorityRevision:string;snapshotId:string;snapshotRevision:string}>;
export type ExportSelection=Readonly<{kind:"all"}>|Readonly<{kind:"ids";ids:readonly string[]}>;
export type ExportFormat="text"|"json"|"markdown";
export type ExportRequest=Readonly<{scope:ExportScope;selection:ExportSelection;format:ExportFormat;attachments:"omit"|"metadata"}>;
export type ExportQuery=Readonly<{request:ExportRequest;digest:string}>;
export type AttachmentMetadata=Readonly<{name:string;mediaType:string;size:number}>;
export type ExportMessage=Readonly<{id:string;ordinal:string;revision:string;at:string;role:"member"|"assistant";author:string;text:string;
  visibility:"visible";state:"final";attachments:readonly AttachmentMetadata[]}>;
export type ExportPage=Readonly<{scope:ExportScope;queryDigest:string;cursor:string|null;next:string|null;total:number;records:readonly ExportMessage[]}>;
export interface TranscriptBroker{
  current(query:ExportQuery):boolean;
  page(query:ExportQuery,cursor:string|null,limit:number,signal:AbortSignal):Promise<ExportPage>;
}
export type ExportArtifact=Readonly<{bytes:Buffer;sha256:string;filename:string;mediaType:string;messageCount:number;attachmentCount:number}>;
type Failure="invalid"|"unavailable"|"inconsistent"|"capacity"|"cancelled"|"timeout";
export class ExportError extends Error{
  readonly code:Failure;
  constructor(code:Failure){super("Transcript export "+code);this.name="ExportError";this.code=code;}
}
function need(ok:unknown,code:Failure="inconsistent"):asserts ok{if(!ok)throw new ExportError(code);}
const maximum=9_223_372_036_854_775_807n;
const limits=Object.freeze({messages:5000,pages:128,pageSize:64,textBytes:65_536,outputBytes:8*1024*1024,attachmentsPerMessage:16,attachmentsTotal:8192});
const ordinal=(v:unknown):v is string=>typeof v==="string"&&v.length>=1&&v.length<=19&&v[0]!=="0"&&!/[^0-9]/.test(v)&&BigInt(v)<=maximum;
const id=(v:unknown):v is string=>typeof v==="string"&&v.length>=1&&v.length<=512&&Array.from(v).length<=256&&!/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(v);
const cursor=(v:unknown):v is string=>typeof v==="string"&&v.length>0&&v.length<=512&&Buffer.byteLength(v,"utf8")<=512&&!/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(v);
const bounded=(v:unknown,bytes:number,lines:boolean):v is string=>typeof v==="string"&&v.length<=bytes&&Buffer.byteLength(v,"utf8")<=bytes&&
  !(lines?/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uD800-\uDFFF]/u:/[\u0000-\u001f\u007f\uD800-\uDFFF]/u).test(v);
const sha=(v:Buffer|string)=>createHash("sha256").update(v).digest("hex");
function fields(v:unknown,names:readonly string[]):boolean{
  if(!v||typeof v!=="object"||types.isProxy(v)||(Object.getPrototypeOf(v)!==Object.prototype&&Object.getPrototypeOf(v)!==null))return false;
  const d=Object.getOwnPropertyDescriptors(v);
  return Reflect.ownKeys(d).length===names.length&&names.every(k=>Object.hasOwn(d,k)&&Object.hasOwn(d[k],"value"));
}
const parts=(s:ExportScope)=>[s.workspace,s.member,s.device,s.thread,s.epoch,s.authorityRevision,s.snapshotId,s.snapshotRevision] as const;
function scopeOf(s:ExportScope,code:Failure):ExportScope{
  const names=["workspace","member","device","thread","epoch","authorityRevision","snapshotId","snapshotRevision"];
  need(fields(s,names)&&id(s.workspace)&&id(s.member)&&id(s.device)&&id(s.thread)&&ordinal(s.epoch)&&ordinal(s.authorityRevision)&&id(s.snapshotId)&&ordinal(s.snapshotRevision),code);
  return Object.freeze({workspace:s.workspace,member:s.member,device:s.device,thread:s.thread,epoch:s.epoch,
    authorityRevision:s.authorityRevision,snapshotId:s.snapshotId,snapshotRevision:s.snapshotRevision});
}
function queryOf(input:ExportRequest):ExportQuery{
  need(fields(input,["scope","selection","format","attachments"]),"invalid");
  const s=scopeOf(input.scope,"invalid");
  need(input.format==="text"||input.format==="json"||input.format==="markdown","invalid");
  need(input.attachments==="omit"||input.attachments==="metadata","invalid");
  let selection:ExportSelection;const v=input.selection;
  if(fields(v,["kind"])&&v.kind==="all")selection=Object.freeze({kind:"all"});
  else{
    need(fields(v,["kind","ids"])&&v.kind==="ids"&&Array.isArray(v.ids)&&v.ids.length>0&&v.ids.length<=limits.messages,"invalid");
    const ids=[...v.ids];need(ids.every(id)&&new Set(ids).size===ids.length,"invalid");
    need(ids.reduce((n,x)=>n+Buffer.byteLength(x,"utf8"),0)<=512*1024,"capacity");
    selection=Object.freeze({kind:"ids",ids:Object.freeze(ids.sort())});
  }
  const request=Object.freeze({scope:s,selection,format:input.format,attachments:input.attachments});
  return Object.freeze({request,digest:sha(JSON.stringify(["nimmee-transcript-export-v1",...parts(s),selection.kind,
    selection.kind==="ids"?selection.ids:[],input.format,input.attachments]))});
}
function utc(v:unknown):v is string{
  if(typeof v!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(v))return false;
  const n=Date.parse(v);return Number.isFinite(n)&&new Date(n).toISOString()===(v.length===20?v.slice(0,-1)+".000Z":v);
}
function attachment(v:AttachmentMetadata):AttachmentMetadata{
  need(fields(v,["name","mediaType","size"])&&bounded(v.name,512,false)&&v.name.length>0&&!/[\\/]/.test(v.name)&&v.name!=="."&&v.name!==".."&&
    bounded(v.mediaType,127,false)&&/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(v.mediaType)&&
    Number.isSafeInteger(v.size)&&v.size>=0);
  return Object.freeze({name:v.name,mediaType:v.mediaType,size:v.size});
}
function attachmentsOf(v:unknown,policy:ExportRequest["attachments"]):readonly AttachmentMetadata[]{
  need(!types.isProxy(v)&&Array.isArray(v)&&Object.getPrototypeOf(v)===Array.prototype);
  const length=Object.getOwnPropertyDescriptor(v,"length");
  need(length&&Object.hasOwn(length,"value"));
  const n:unknown=length.value;
  need(typeof n==="number"&&Number.isSafeInteger(n)&&n>=0&&n<=limits.attachmentsPerMessage);
  need((policy==="metadata"||n===0)&&Reflect.ownKeys(v).length===n+1);
  const result:AttachmentMetadata[]=[];
  for(let i=0;i<n;i++){
    const item=Object.getOwnPropertyDescriptor(v,String(i));
    need(item&&item.enumerable===true&&Object.hasOwn(item,"value"));
    result.push(attachment(item.value));
  }
  return Object.freeze(result);
}
function message(v:ExportMessage,policy:ExportRequest["attachments"]):ExportMessage{
  need(fields(v,["id","ordinal","revision","at","role","author","text","visibility","state","attachments"])&&
    id(v.id)&&ordinal(v.ordinal)&&ordinal(v.revision)&&utc(v.at)&&(v.role==="member"||v.role==="assistant")&&
    bounded(v.author,512,false)&&v.author.length>0&&bounded(v.text,limits.textBytes,true)&&v.visibility==="visible"&&v.state==="final");
  const attachments=attachmentsOf(v.attachments,policy);
  return {id:v.id,ordinal:v.ordinal,revision:v.revision,at:v.at,role:v.role,author:v.author,text:v.text,
    visibility:"visible",state:"final",attachments};
}
class Writer{
  readonly #chunks:Buffer[]=[];
  #bytes=0;
  add(text:string){
    const n=Buffer.byteLength(text,"utf8");need(this.#bytes+n<=limits.outputBytes,"capacity");
    this.#chunks.push(Buffer.from(text,"utf8"));this.#bytes+=n;
  }
  finish():Buffer{return Buffer.concat(this.#chunks,this.#bytes);}
  clear(){for(const b of this.#chunks)b.fill(0);this.#chunks.length=0;this.#bytes=0;}
}
function visibleRecord(v:ExportMessage,policy:ExportRequest["attachments"]){
  return {id:v.id,ordinal:v.ordinal,revision:v.revision,at:v.at,role:v.role,author:v.author,text:v.text,
    ...(policy==="metadata"?{attachments:v.attachments}:{} )};
}
function display(w:Writer,v:ExportMessage,index:number,format:ExportFormat,policy:ExportRequest["attachments"]){
  if(format==="json"){w.add((index===1?"":",")+JSON.stringify(visibleRecord(v,policy)));return;}
  const prefix=format==="markdown"?"    ":"  ";
  const literal=(line:string)=>prefix+line.replace(/\r\n|\r|\n|\u2028|\u2029/g,"\n"+prefix)+"\n";
  let output=(format==="markdown"?"## Message ":"Message ")+index+"\n\n";
  for(const line of ["ID: "+v.id,"Ordinal: "+v.ordinal,"Revision: "+v.revision,"Author: "+v.author+" ("+v.role+")","UTC: "+v.at,"Text:"])output+=literal(line);
  output+=literal(v.text);
  if(policy==="metadata"){
    output+=literal("Attachments (metadata only): "+v.attachments.length);
    for(const a of v.attachments)output+=literal(a.name+" ["+a.mediaType+", "+a.size+" bytes]");
  }
  w.add(output+"\n");
}
function verifyPage(p:ExportPage,q:ExportQuery,wanted:string|null,total:number|null){
  need(fields(p,["scope","queryDigest","cursor","next","total","records"]));
  const s=scopeOf(p.scope,"inconsistent");
  need(JSON.stringify(parts(s))===JSON.stringify(parts(q.request.scope))&&p.queryDigest===q.digest&&p.cursor===wanted);
  need((p.next===null||cursor(p.next))&&Number.isSafeInteger(p.total)&&p.total>=0,"inconsistent");
  need(p.total<=limits.messages,"capacity");
  need(total===null||p.total===total);
  need(Array.isArray(p.records)&&p.records.length<=limits.pageSize);
  if(q.request.selection.kind==="ids")need(p.total===q.request.selection.ids.length,"unavailable");
}
function cancellation(signal:AbortSignal|undefined,timeoutMs:number){
  const local=new AbortController(),deadline=performance.now()+timeoutMs;
  let reason:Failure="cancelled";
  const expire=()=>{if(!local.signal.aborted){reason="timeout";local.abort();}};
  const cancel=()=>{if(!local.signal.aborted){reason="cancelled";local.abort();}};
  const timer=setTimeout(expire,timeoutMs);
  signal?.addEventListener("abort",cancel,{once:true});if(signal?.aborted)cancel();
  const check=()=>{if(performance.now()>=deadline&&!local.signal.aborted)expire();if(local.signal.aborted)throw new ExportError(reason);};
  const awaitPage=(fn:()=>Promise<ExportPage>):Promise<ExportPage>=>new Promise((resolve,reject)=>{
    let settled=false;
    const clean=()=>local.signal.removeEventListener("abort",onAbort);
    const onAbort=()=>{if(settled)return;settled=true;clean();reject(new ExportError(reason));};
    local.signal.addEventListener("abort",onAbort,{once:true});
    if(local.signal.aborted){onAbort();return;}
    Promise.resolve().then(()=>{check();return fn();}).then(p=>{
      if(!settled){settled=true;clean();resolve(p);}
    },()=>{if(!settled){settled=true;clean();reject(new ExportError("unavailable"));}});
  });
  return {signal:local.signal,check,awaitPage,close:()=>{clearTimeout(timer);signal?.removeEventListener("abort",cancel);}};
}
const formatInfo={
  text:{filename:"transcript.txt",mediaType:"text/plain;charset=utf-8"},
  json:{filename:"transcript.json",mediaType:"application/json"},
  markdown:{filename:"transcript.md",mediaType:"text/markdown;charset=utf-8"},
} as const;
export async function exportTranscript(input:ExportRequest,broker:TranscriptBroker,options:Readonly<{signal?:AbortSignal;timeoutMs?:number}>={}):Promise<ExportArtifact>{
  const q=queryOf(input),time=options.timeoutMs??30_000;
  need(Number.isSafeInteger(time)&&time>=10&&time<=30_000,"invalid");
  const stop=cancellation(options.signal,time),w=new Writer(),seen=new Set<string>(),cursors=new Set<string>();
  const selected=q.request.selection.kind==="ids"?new Set(q.request.selection.ids):null;
  let ordinalLast=0n,expectedTotal:number|null=null,position:string|null=null,count=0,attachments=0,complete=false;
  const current=()=>{stop.check();try{need(broker.current(q)===true,"unavailable");}catch{throw new ExportError("unavailable");}stop.check();};
  try{
    current();
    w.add(q.request.format==="json"?`{"version":1,"attachmentPolicy":"${q.request.attachments}","messages":[`:q.request.format==="markdown"?"# Transcript\n\n":"Transcript\n\n");
    for(let pageNo=0;pageNo<limits.pages;pageNo++){
      current();
      const page=await stop.awaitPage(()=>broker.page(q,position,limits.pageSize,stop.signal));
      current();verifyPage(page,q,position,expectedTotal);
      if(expectedTotal===null)expectedTotal=page.total;
      for(const raw of page.records){
        stop.check();
        const m=message(raw,q.request.attachments),o=BigInt(m.ordinal);
        need(!seen.has(m.id)&&o>ordinalLast&&count<expectedTotal);
        if(selected)need(selected.has(m.id),"unavailable");
        ordinalLast=o;seen.add(m.id);count++;
        attachments+=m.attachments.length;need(attachments<=limits.attachmentsTotal,"capacity");
        display(w,m,count,q.request.format,q.request.attachments);
      }
      if(page.next===null){complete=true;break;}
      need(!cursors.has(page.next),"inconsistent");cursors.add(page.next);position=page.next;
    }
    need(complete,"capacity");need(expectedTotal!==null&&count===expectedTotal,"unavailable");
    if(selected)need(seen.size===selected.size,"unavailable");
    if(q.request.format==="json")w.add("]}\n");
    current();
    const bytes=w.finish(),digest=sha(bytes);
    try{current();}catch(e){bytes.fill(0);throw e;}
    return {...formatInfo[q.request.format],bytes,sha256:digest,messageCount:count,attachmentCount:attachments};
  }catch(e){
    if(e instanceof ExportError)throw e;
    throw new ExportError("unavailable");
  }finally{w.clear();stop.close();}
}
