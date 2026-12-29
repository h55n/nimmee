export interface HistoryScope {
  readonly workspaceId:string;
  readonly hostId:string;
  readonly memberId:string;
  readonly installationId:string;
  readonly chatId:string;
  readonly topicId:string|null;
  readonly senderId:string;
  readonly chatGeneration:number;
  readonly bindingGeneration:number;
  readonly visibilityRevision:number;
}
type SourceRecord={capturedScope:HistoryScope;messageId:string;sentAtMs:number;sourceRevision:number};
export type HistoryEvent=(SourceRecord&{kind:'message';body:string})|(SourceRecord&{kind:'delete'});
export interface Cursor {sentAtMs:number;messageId:string;fingerprint:string}
export interface PageRequest {query:string;limit:number;cursor?:Cursor}
export const MAX_TIME=253402300799999;
export const RETENTION_MS=90*86400000;
const ID=/^[A-Za-z0-9_-]{1,96}(?![\s\S])/;
const HASH=/^[a-f0-9]{64}(?![\s\S])/;
const SCOPE=['workspaceId','hostId','memberId','installationId','chatId','topicId','senderId','chatGeneration','bindingGeneration','visibilityRevision'] as const;

export function id(value:unknown):value is string{return typeof value==='string'&&ID.test(value);}
export function revision(value:unknown):value is number{return typeof value==='number'&&Number.isSafeInteger(value)&&value>=1;}
export function time(value:unknown):value is number{return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=MAX_TIME;}
function text(value:unknown,max:number):value is string{return typeof value==='string'&&value.length<=max&&Buffer.byteLength(value,'utf8')<=max&&Buffer.from(value,'utf8').toString('utf8')===value&&!value.includes('\u0000');}
function shape(value:unknown,keys:readonly string[]):value is Record<string,unknown>{
  if(value===null||typeof value!=='object'||Array.isArray(value))return false;
  const proto=Object.getPrototypeOf(value);
  if(proto!==Object.prototype&&proto!==null)return false;
  const descriptors=Object.getOwnPropertyDescriptors(value);
  return Reflect.ownKeys(descriptors).length===keys.length&&keys.every(key=>
    Object.hasOwn(descriptors,key)&&Object.hasOwn(descriptors[key],'value')&&descriptors[key].enumerable);
}
export function parseScope(value:unknown):HistoryScope|undefined{
  if(!shape(value,SCOPE)||!id(value.workspaceId)||!id(value.hostId)||!id(value.memberId)||!id(value.installationId)||!id(value.chatId)||
    !(value.topicId===null||id(value.topicId))||!id(value.senderId)||!revision(value.chatGeneration)||
    !revision(value.bindingGeneration)||!revision(value.visibilityRevision))return;
  return Object.freeze({workspaceId:value.workspaceId,hostId:value.hostId,memberId:value.memberId,installationId:value.installationId,
    chatId:value.chatId,topicId:value.topicId,senderId:value.senderId,chatGeneration:value.chatGeneration,
    bindingGeneration:value.bindingGeneration,visibilityRevision:value.visibilityRevision});
}
export function key(scope:HistoryScope):string{return JSON.stringify(scope);}
export function parseEvent(value:unknown):HistoryEvent|undefined{
  if(shape(value,['kind','capturedScope','messageId','sentAtMs','sourceRevision','body'])&&value.kind==='message'&&
    id(value.messageId)&&time(value.sentAtMs)&&revision(value.sourceRevision)&&text(value.body,4096)){
    const capturedScope=parseScope(value.capturedScope);
    if(capturedScope)return {kind:'message',capturedScope,messageId:value.messageId,sentAtMs:value.sentAtMs,sourceRevision:value.sourceRevision,body:value.body};
  }
  if(shape(value,['kind','capturedScope','messageId','sentAtMs','sourceRevision'])&&value.kind==='delete'&&id(value.messageId)&&time(value.sentAtMs)&&revision(value.sourceRevision)){
    const capturedScope=parseScope(value.capturedScope);
    if(capturedScope)return {kind:'delete',capturedScope,messageId:value.messageId,sentAtMs:value.sentAtMs,sourceRevision:value.sourceRevision};
  }
}

function cursor(value:unknown):Cursor|undefined{
  if(!shape(value,['sentAtMs','messageId','fingerprint'])||!time(value.sentAtMs)||!id(value.messageId)||
    typeof value.fingerprint!=='string'||!HASH.test(value.fingerprint))return;
  return {sentAtMs:value.sentAtMs,messageId:value.messageId,fingerprint:value.fingerprint};
}
export function parsePage(value:unknown):PageRequest|undefined{
  if(!(shape(value,['query','limit'])||shape(value,['query','limit','cursor']))||
    !text(value.query,256)||typeof value.limit!=='number'||!Number.isSafeInteger(value.limit)||value.limit<1||value.limit>50)return;
  if(Object.hasOwn(value,'cursor')){
    const boundary=cursor(value.cursor);
    if(!boundary)return;
    return {query:value.query,limit:value.limit,cursor:boundary};
  }
  return {query:value.query,limit:value.limit};
}
