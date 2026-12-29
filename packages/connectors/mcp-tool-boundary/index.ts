import { createHash } from 'node:crypto';
import { copyBytes, decodeBounded, freezeJson, isObject, LIMITS, type JsonObject } from './json.ts';
import { compile, conforms, type RestrictedSchema } from './schema.ts';

export interface ToolScope {
  readonly workspaceId:string;
  readonly memberId:string;
  readonly agentId:string;
  readonly hostId:string;
  readonly serverId:string;
  readonly grantRevision:number;
  readonly manifestRevision:number;
}
export interface CurrentToolBinding {
  readonly scope:ToolScope;
  readonly tool:string;
  readonly transportId:string;
  readonly authorization:'read-only'|'denied'|'write';
  readonly inputSchema:Uint8Array;
  readonly outputSchema:Uint8Array;
}
export interface TrustedInvocation {
  readonly scope:ToolScope;
  readonly tool:string;
  readonly transportId:string;
  readonly inputSchemaDigest:string;
  readonly outputSchemaDigest:string;
  readonly arguments:Readonly<JsonObject>;
}
export interface BoundaryDependencies {
  readonly resolve:(scope:ToolScope,tool:string)=>CurrentToolBinding|undefined;
  readonly transport:(invocation:TrustedInvocation,signal:AbortSignal)=>Promise<Uint8Array>;
  readonly timeoutMs?:number;
}
export type ToolBoundaryResult =
  | {status:'ok';structuredContent:Readonly<JsonObject>}
  | {status:'denied'|'authority-stale'|'unsupported-schema'|'invalid-request'|'request-too-large'|'unsupported-request'|
      'invalid-arguments'|'transport-failed'|'transport-timeout'|'invalid-response'|'response-too-large'|'unsupported-response'|
      'unsupported-content'|'invalid-structured-result'|'tool-error'};
type Snapshot = {transportId:string;inputSchema:Uint8Array;outputSchema:Uint8Array;inputDigest:string;outputDigest:string};
type Capture = {kind:'ok';value:Snapshot}|{kind:'denied'|'unsupported-schema'};
const SCOPE_KEYS=['workspaceId','memberId','agentId','hostId','serverId','grantRevision','manifestRevision'] as const;
const ID=/^[A-Za-z0-9_-]{1,96}(?![\s\S])/;
const TOOL=/^[A-Za-z0-9_.-]{1,128}(?![\s\S])/;

function plain(value:unknown):value is Record<string,unknown>{
  if(value===null||typeof value!=='object'||Array.isArray(value))return false;
  const prototype=Object.getPrototypeOf(value);
  return prototype===Object.prototype||prototype===null;
}
function identifier(value:unknown):value is string{return typeof value==='string'&&ID.test(value);}
function revision(value:unknown):value is number{return typeof value==='number'&&Number.isSafeInteger(value)&&value>=1&&value<=2147483647;}
function parseScope(value:unknown):ToolScope|undefined{
  if(!plain(value))return;
  const descriptors=Object.getOwnPropertyDescriptors(value);
  if(Reflect.ownKeys(descriptors).length!==SCOPE_KEYS.length||
    !SCOPE_KEYS.every(key=>Object.hasOwn(descriptors,key)&&Object.hasOwn(descriptors[key],'value')&&descriptors[key].enumerable))return;
  if(!(identifier(value.workspaceId)&&identifier(value.memberId)&&identifier(value.agentId)&&identifier(value.hostId)&&identifier(value.serverId)&&
       revision(value.grantRevision)&&revision(value.manifestRevision)))return;
  return Object.freeze({workspaceId:value.workspaceId,memberId:value.memberId,agentId:value.agentId,hostId:value.hostId,serverId:value.serverId,
    grantRevision:value.grantRevision,manifestRevision:value.manifestRevision});
}
function scopesMatch(a:ToolScope,b:ToolScope):boolean{return SCOPE_KEYS.every(key=>a[key]===b[key]);}
function schemaBytes(value:unknown):Uint8Array|undefined{
  const copied=copyBytes(value,LIMITS.schemaBytes);
  if(copied.kind==='ok'&&copied.bytes.byteLength>0)return copied.bytes;
}
function digest(bytes:Uint8Array):string{return createHash('sha256').update(bytes).digest('hex');}
function capture(deps:BoundaryDependencies,scope:ToolScope,tool:string):Capture{
  try{
    const binding=deps.resolve(scope,tool);
    if(!binding||binding.authorization!=='read-only'||binding.tool!==tool||
      !identifier(binding.transportId))return {kind:'denied'};
    const current=parseScope(binding.scope);
    if(!current||!scopesMatch(scope,current))return {kind:'denied'};
    const inputSchema=schemaBytes(binding.inputSchema),outputSchema=schemaBytes(binding.outputSchema);
    if(!inputSchema||!outputSchema)return {kind:'unsupported-schema'};
    return {kind:'ok',value:{transportId:binding.transportId,inputSchema,outputSchema,inputDigest:digest(inputSchema),outputDigest:digest(outputSchema)}};
  }catch{return {kind:'denied'};}
}
function sameBinding(a:Snapshot,b:Capture):boolean{
  return b.kind==='ok'&&a.transportId===b.value.transportId&&a.inputDigest===b.value.inputDigest&&a.outputDigest===b.value.outputDigest;
}
function declaredObject(bytes:Uint8Array):RestrictedSchema|undefined{
  const decoded=decodeBounded(bytes,LIMITS.schemaBytes);
  if(decoded.kind!=='ok')return;
  const schema=compile(decoded.value);
  if(schema?.type==='object')return schema;
}
function resultOf(raw:unknown,output:RestrictedSchema):ToolBoundaryResult{
  const decoded=decodeBounded(raw,LIMITS.responseBytes);
  if(decoded.kind==='too-large')return {status:'response-too-large'};
  if(decoded.kind==='unsupported-json')return {status:'unsupported-response'};
  if(decoded.kind!=='ok'||!isObject(decoded.value))return {status:'invalid-response'};
  const value=decoded.value;
  if(Object.keys(value).some(key=>!['content','structuredContent','isError'].includes(key))||
    !Array.isArray(value.content)||(Object.hasOwn(value,'isError')&&typeof value.isError!=='boolean')||
    (Object.hasOwn(value,'structuredContent')&&!isObject(value.structuredContent)))return {status:'invalid-response'};
  for(const block of value.content){
    if(!isObject(block)||typeof block.type!=='string')return {status:'invalid-response'};
    if(block.type!=='text'||Object.keys(block).some(key=>!['type','text'].includes(key)))return {status:'unsupported-content'};
    if(typeof block.text!=='string')return {status:'invalid-response'};
  }
  if(value.isError===true)return {status:'tool-error'};
  if(!isObject(value.structuredContent)||!conforms(output,value.structuredContent))return {status:'invalid-structured-result'};
  return {status:'ok',structuredContent:freezeJson(value.structuredContent)};
}

export async function executeMcpTool(scopeInput:unknown,rawRequest:unknown,deps:BoundaryDependencies):Promise<ToolBoundaryResult>{
  let scope:ToolScope|undefined;
  try{scope=parseScope(scopeInput);}catch{return {status:'denied'};}
  if(!scope)return {status:'denied'};
  const timeout=deps.timeoutMs??5000;
  if(!Number.isSafeInteger(timeout)||timeout<1||timeout>30000)return {status:'invalid-request'};
  const decoded=decodeBounded(rawRequest,LIMITS.requestBytes);
  if(decoded.kind==='too-large')return {status:'request-too-large'};
  if(decoded.kind==='unsupported-json')return {status:'unsupported-request'};
  if(decoded.kind!=='ok'||!isObject(decoded.value))return {status:'invalid-request'};
  const request=decoded.value;
  if(Object.keys(request).length!==2||typeof request.name!=='string'||!TOOL.test(request.name)||
     !isObject(request.arguments))return {status:'invalid-request'};
  const tool=request.name, args=freezeJson(request.arguments);
  const initial=capture(deps,scope,tool);
  if(initial.kind!=='ok')return {status:initial.kind};
  const bound=initial.value;
  const input=declaredObject(bound.inputSchema),output=declaredObject(bound.outputSchema);
  if(!input||!output)return {status:'unsupported-schema'};
  if(!conforms(input,args))return {status:'invalid-arguments'};
  if(!sameBinding(bound,capture(deps,scope,tool)))return {status:'authority-stale'};
  const invocation:TrustedInvocation=Object.freeze({scope,tool,transportId:bound.transportId,
    inputSchemaDigest:bound.inputDigest,outputSchemaDigest:bound.outputDigest,arguments:args});
  const controller=new AbortController();
  type Completion={kind:'received';bytes:unknown}|{kind:'failed'}|{kind:'timeout'};
  let timer:ReturnType<typeof setTimeout>|undefined;
  let completed:Completion;
  const dispatchStarted=performance.now();
  try {
    const deadline=new Promise<Completion>(resolve=>{timer=setTimeout(()=>{resolve({kind:'timeout'});controller.abort();},timeout);});
    const dispatched=Promise.resolve(deps.transport(invocation,controller.signal))
      .then<Completion,Completion>(bytes=>({kind:'received',bytes}),()=>({kind:'failed'}));
    completed=await Promise.race([deadline,dispatched]);
  }catch{completed={kind:'failed'};}
  finally{if(timer!==undefined)clearTimeout(timer);}
  if(completed.kind!=='timeout' && performance.now()-dispatchStarted>=timeout){
    controller.abort();completed={kind:'timeout'};
  }
  if(!sameBinding(bound,capture(deps,scope,tool)))return {status:'authority-stale'};
  if(completed.kind==='timeout')return {status:'transport-timeout'};
  if(completed.kind==='failed')return {status:'transport-failed'};
  const result=resultOf(completed.bytes,output);
  if(!sameBinding(bound,capture(deps,scope,tool)))return {status:'authority-stale'};
  return result;
}
