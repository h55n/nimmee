import {createHash} from 'node:crypto';
import {request} from 'node:http';
import {types} from 'node:util';
import {executeMcpTool,type BoundaryDependencies,type CurrentToolBinding,type ToolBoundaryResult,type ToolScope,type TrustedInvocation} from '../../../packages/connectors/mcp-tool-boundary/index.ts';
import {copyBytes,decodeBounded,isObject,LIMITS,type Json,type JsonObject} from '../../../packages/connectors/mcp-tool-boundary/json.ts';

const version='2025-11-25';
const sessionHeader='x-nimmee-fixture-session';
const scopeKeys=['workspaceId','memberId','agentId','hostId','serverId','grantRevision','manifestRevision'] as const;
const id=/^[A-Za-z0-9_-]{1,96}(?![\s\S])/;
const toolId=/^[A-Za-z0-9_.-]{1,128}(?![\s\S])/;
const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const fail=():never=>{throw Error('Fixture transport unavailable');};
const equalScope=(a:ToolScope,b:ToolScope)=>scopeKeys.every(k=>a[k]===b[k]);
function ownData(value:unknown,keys:readonly string[]):Record<string,unknown>|undefined{
  if(value===null||typeof value!=='object'||types.isProxy(value)||Array.isArray(value))return;
  const proto=Object.getPrototypeOf(value);if(proto!==Object.prototype&&proto!==null)return;
  const descriptors=Object.getOwnPropertyDescriptors(value);
  if(Reflect.ownKeys(descriptors).length!==keys.length||!keys.every(k=>Object.hasOwn(descriptors,k)&&Object.hasOwn(descriptors[k],'value')&&descriptors[k].enumerable))return;
  return Object.fromEntries(keys.map(k=>[k,descriptors[k].value]));
}
function parseScope(value:unknown):ToolScope|undefined{
  const row=ownData(value,scopeKeys);if(!row)return;
  const {workspaceId,memberId,agentId,hostId,serverId,grantRevision,manifestRevision}=row;
  if(typeof workspaceId!=='string'||!id.test(workspaceId)||typeof memberId!=='string'||!id.test(memberId)||
    typeof agentId!=='string'||!id.test(agentId)||typeof hostId!=='string'||!id.test(hostId)||typeof serverId!=='string'||!id.test(serverId)||
    typeof grantRevision!=='number'||!Number.isSafeInteger(grantRevision)||grantRevision<1||grantRevision>2147483647||
    typeof manifestRevision!=='number'||!Number.isSafeInteger(manifestRevision)||manifestRevision<1||manifestRevision>2147483647)return;
  return Object.freeze({workspaceId,memberId,agentId,hostId,serverId,grantRevision,manifestRevision});
}

export interface Enrollment {
  readonly port:number;readonly session:string;readonly serverName:string;readonly serverVersion:string;
  readonly scope:ToolScope;readonly tool:string;readonly transportId:string;
  readonly inputSchema:Uint8Array;readonly outputSchema:Uint8Array;
}
function schema(raw:Uint8Array){
  const copy=copyBytes(raw,LIMITS.schemaBytes);if(copy.kind!=='ok'||!copy.bytes.byteLength)throw Error('Invalid fixture schema');
  const parsed=decodeBounded(copy.bytes,LIMITS.schemaBytes);if(parsed.kind!=='ok'||!isObject(parsed.value))throw Error('Invalid fixture schema');
  return {canonical:JSON.stringify(parsed.value),digest:digest(copy.bytes)};
}
function exact(value:Json|undefined,keys:readonly string[]):JsonObject{
  if(!isObject(value)||Object.keys(value).length!==keys.length||!keys.every(k=>Object.hasOwn(value,k)))return fail();return value;
}
function object(value:Json|undefined):JsonObject{if(!isObject(value))return fail();return value;}
function wire(port:number,session:string,body:JsonObject,notification:boolean,initialized:boolean,signal:AbortSignal):Promise<Uint8Array>{
  const data=Buffer.from(JSON.stringify(body),'utf8');if(data.byteLength>LIMITS.responseBytes||signal.aborted)return Promise.reject(Error('Fixture transport unavailable'));
  return new Promise((resolve,reject)=>{
    let done=false;
    const deny=()=>{if(!done){done=true;reject(Error('Fixture transport unavailable'));}};
    const req=request({host:'127.0.0.1',port,path:'/mcp',method:'POST',agent:false,signal,maxHeaderSize:8192,
      headers:{Host:`127.0.0.1:${port}`,Origin:`http://127.0.0.1:${port}`,[sessionHeader]:session,Accept:'application/json, text/event-stream','Content-Type':'application/json; charset=utf-8','Content-Length':String(data.byteLength),...(initialized?{'MCP-Protocol-Version':version}:{})}},res=>{
      const h=res.headersDistinct;
      const one=(key:string)=>h[key]?.length===1?h[key][0]:undefined;
      const terminate=()=>{deny();res.destroy();};
      if(res.statusCode!==(notification?202:200)||res.rawHeaders.length>48||['content-encoding','mcp-session-id','set-cookie','location','trailer'].some(k=>Object.hasOwn(h,k))||
          !notification&&one('content-type')!=='application/json'&&one('content-type')!=='application/json; charset=utf-8'||
          Object.hasOwn(h,'content-type')&&h['content-type']?.length!==1||
          Object.hasOwn(h,'mcp-protocol-version')&&one('mcp-protocol-version')!==version){terminate();return;}
      const len=one('content-length'),encoding=one('transfer-encoding'),limit=notification?0:LIMITS.responseBytes;
      if(Object.hasOwn(h,'content-length')&&(len===undefined||! /^(?:0|[1-9][0-9]{0,8})(?![\s\S])/.test(len)||Number(len)>limit)||
          Object.hasOwn(h,'transfer-encoding')&&(len!==undefined||encoding!=='chunked')){terminate();return;}
      const chunks:Buffer[]=[];let bytes=0;
      res.on('data',(part:Buffer)=>{if(done)return;bytes+=part.length;if(bytes>limit){terminate();return;}chunks.push(part);});
      res.on('aborted',deny);res.on('error',deny);res.on('end',()=>{
        if(done)return;if(!res.complete||res.rawTrailers.length!==0||signal.aborted||len!==undefined&&bytes!==Number(len)||notification&&bytes!==0||!notification&&!bytes){deny();return;}
        done=true;resolve(Buffer.concat(chunks,bytes));
      });
    });
    req.maxHeadersCount=0;req.on('error',deny);req.end(data);
  });
}
function reply(bytes:Uint8Array,expectedId:number):JsonObject{
  const decoded=decodeBounded(bytes,LIMITS.responseBytes);if(decoded.kind!=='ok'||!isObject(decoded.value))return fail();
  const value=decoded.value;if(value.jsonrpc!=='2.0'||value.id!==expectedId)return fail();
  if(Object.hasOwn(value,'error')){const e=exact(value,['jsonrpc','id','error']);const problem=object(e.error);if(typeof problem.code!=='number'||typeof problem.message!=='string'||Object.keys(problem).some(k=>!['code','message','data'].includes(k)))return fail();return fail();}
  return object(exact(value,['jsonrpc','id','result']).result);
}

export function createReadOnlyWireFixture(enrollment:Enrollment,current:BoundaryDependencies['resolve'],timeoutMs=5000){
  const {port,session,serverName,serverVersion,tool,transportId}=enrollment;
  const parsed=parseScope(enrollment.scope);if(!parsed)throw Error('Invalid fixture scope');
  const scope=parsed;
  if(!Number.isSafeInteger(port)||port<1||port>65535||!/^[a-f0-9]{64}(?![\s\S])/.test(session)||!toolId.test(serverName)||!toolId.test(serverVersion)||!toolId.test(tool)||!id.test(transportId))throw Error('Invalid fixture enrollment');
  const input=schema(enrollment.inputSchema),output=schema(enrollment.outputSchema);
  let used=false;
  function resolve(s:ToolScope,name:string):CurrentToolBinding|undefined{
    try{
      if(!equalScope(s,scope)||name!==tool)return;
      const binding=ownData(current(s,name),['scope','tool','transportId','authorization','inputSchema','outputSchema']);
      if(!binding||binding.tool!==tool||binding.transportId!==transportId||binding.authorization!=='read-only')return;
      const bound=parseScope(binding.scope);if(!bound||!equalScope(bound,scope))return;
      const i=copyBytes(binding.inputSchema,LIMITS.schemaBytes),o=copyBytes(binding.outputSchema,LIMITS.schemaBytes);
      if(i.kind!=='ok'||o.kind!=='ok'||digest(i.bytes)!==input.digest||digest(o.bytes)!==output.digest)return;
      return Object.freeze({scope:bound,tool,transportId,authorization:'read-only',inputSchema:i.bytes,outputSchema:o.bytes});
    }catch{return undefined;}
  }
  async function transport(inv:TrustedInvocation,signal:AbortSignal):Promise<Uint8Array>{
    const check=()=>{if(signal.aborted||inv.tool!==tool||inv.transportId!==transportId||inv.inputSchemaDigest!==input.digest||inv.outputSchemaDigest!==output.digest||!resolve(inv.scope,inv.tool))fail();};
    async function call(n:number,method:string,params:JsonObject,initialized:boolean){check();const bytes=await wire(port,session,{jsonrpc:'2.0',id:n,method,params},false,initialized,signal);check();return reply(bytes,n);}
    const init=exact(await call(1,'initialize',{protocolVersion:version,capabilities:{},clientInfo:{name:'nimmee-fixture',version:'1.0.0'}},false),['protocolVersion','capabilities','serverInfo']);
    if(init.protocolVersion!==version)fail();
    const caps=exact(init.capabilities,['tools']),tools=object(caps.tools);
    if(Object.keys(tools).some(k=>k!=='listChanged')||Object.hasOwn(tools,'listChanged')&&tools.listChanged!==false)fail();
    const info=exact(init.serverInfo,['name','version']);if(info.name!==serverName||info.version!==serverVersion)fail();
    check();await wire(port,session,{jsonrpc:'2.0',method:'notifications/initialized'},true,true,signal);check();
    const list=exact(await call(2,'tools/list',{},true),['tools']);
    if(!Array.isArray(list.tools)||list.tools.length!==1)fail();
    const found=exact((list.tools as Json[])[0],['name','inputSchema','outputSchema']);
    if(found.name!==tool||JSON.stringify(object(found.inputSchema))!==input.canonical||JSON.stringify(object(found.outputSchema))!==output.canonical)fail();
    const result=await call(3,'tools/call',{name:tool,arguments:inv.arguments},true);check();
    return Buffer.from(JSON.stringify(result),'utf8');
  }
  return Object.freeze({execute(s:unknown,raw:unknown):Promise<ToolBoundaryResult>{if(used)return Promise.resolve({status:'denied'});used=true;return executeMcpTool(s,raw,{resolve,transport,timeoutMs});}});
}
