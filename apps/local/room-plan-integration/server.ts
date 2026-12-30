import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import ts from 'typescript';
import {RoomRouting,type Broker,type Snapshot} from '../room-routing/index.ts';
import {scope as parseScope,id,capture,type Scope,type Capture,type Decision} from '../room-routing/policy.ts';
import {BODY_LIMIT,parseState,parsePlan,parseResult,token,type State} from './shape.ts';
const assets=new Map<string,{body:string;type:string}>();
for(const [route,name,type] of [['/','preview.html','text/html; charset=utf-8'],['/preview.css','preview.css','text/css; charset=utf-8'],['/panel.ts','panel.ts','text/javascript; charset=utf-8'],['/shape.ts','shape.ts','text/javascript; charset=utf-8']] as const){const source=readFileSync(new URL(name,import.meta.url),'utf8');assets.set(route,{type,body:name.endsWith('.ts')?ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023}}).outputText:source});}
const security={'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=(), usb=()'};
class Refused extends Error{readonly status:number;readonly code:string;constructor(status:number,code:string){super(code);this.status=status;this.code=code;}}
const denied=():never=>{throw new Refused(403,'unavailable');},invalid=():never=>{throw new Refused(422,'invalid');},conflict=():never=>{throw new Refused(409,'conflict');},unavailable=():never=>{throw new Refused(503,'unavailable');};
function header(req:IncomingMessage,key:string):string|undefined{const values=req.headersDistinct[key];return values===undefined?undefined:values.length===1?values[0]:invalid();}
function json(res:ServerResponse,status:number,value:unknown){const body=JSON.stringify(value);res.writeHead(status,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(body)}).end(body);}
async function body(req:IncomingMessage):Promise<unknown>{if(!/^application\/json(?:;\s*charset=utf-8)?$/iu.test(header(req,'content-type')??''))throw new Refused(415,'invalid');const length=header(req,'content-length');if(length!==undefined&&(!/^\d+$/u.test(length)||Number(length)>BODY_LIMIT))throw new Refused(413,'invalid');const chunks:Buffer[]=[];let size=0,large=false;try{for await(const chunk of req as AsyncIterable<Buffer>){size+=chunk.length;if(size>BODY_LIMIT){large=true;chunks.length=0;}else if(!large)chunks.push(chunk);}}catch{return invalid();}if(large)throw new Refused(413,'invalid');try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{return invalid();}}
function errorResult(error:unknown){if(error instanceof Refused)return {status:error.status,code:error.code};if(error instanceof Error){if(error.message==='message_not_found')return {status:403,code:'unavailable'};if(['stale_route','stale_route_revision','stale_source_revision','key_reused'].includes(error.message))return {status:409,code:'conflict'};}return {status:503,code:'unavailable'};}
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
type Observation=Readonly<{facts:Capture;snapshot:Snapshot}>;
export async function startFixture(options:Readonly<{path:string;scope:Scope;roomId:string;messageId:string;broker:Broker;labelFor:(agentId:string)=>string|undefined;port?:number;session?:string}>){
  const scope=parseScope(options.scope),roomId=id(options.roomId),messageId=id(options.messageId),session=token(options.session??randomUUID());const same=(s:Scope)=>s.workspaceId===scope.workspaceId&&s.hostId===scope.hostId&&s.actorId===scope.actorId&&s.authorizationRevision===scope.authorizationRevision&&s.policyRevision===scope.policyRevision;
  let planFence:Capture|null=null,inspectFence:Capture|null=null;
  const broker:Broker={accepted(s,r,m,operation){if(!same(s)||r!==roomId||m!==messageId)return null;const fence=operation==='plan'?planFence:inspectFence;if(!fence)return null;const raw=options.broker.accepted(s,r,m,operation);try{if(!equal(capture(raw,scope,roomId,messageId),fence))return null;}catch{return null;}return raw;}};
  const service=new RoomRouting(options.path,broker);let hostname='',origin='',closed=false,omitBody=false,active:{id:string;observation:Observation;state:State}|null=null;
  function facts(operation:'plan'|'inspect'){return capture(options.broker.accepted(scope,roomId,messageId,operation),scope,roomId,messageId);}
  function sessionOnly(req:IncomingMessage){if(header(req,'x-nimmee-fixture-session')!==session)return denied();}
  function authorized(req:IncomingMessage){sessionOnly(req);try{facts('inspect');}catch(error){active=null;throw error;}}
  function observe():Observation{const before=facts('inspect');inspectFence=before;let snapshot:Snapshot;try{snapshot=service.inspect(scope,roomId,messageId);}finally{inspectFence=null;}const after=facts('inspect');if(!equal(before,after))return unavailable();return Object.freeze({facts:after,snapshot});}
  function displayDecision(d:Decision){if(d.kind==='unassigned')return {kind:d.kind,reason:d.reason};const owner=options.labelFor(d.ownerId),recipients=d.recipients.map(agent=>options.labelFor(agent));if(!owner||recipients.some(x=>!x))return unavailable();return {kind:d.kind,method:d.method,reason:d.reason,owner,recipients};}
  function project(observed:Observation):State{const s=observed.snapshot,observationId=randomUUID();const next=parseState({observationId,mode:observed.facts.mode,kind:s.kind,revision:s.kind==='missing'?null:s.revision,decision:s.kind==='current'?displayDecision(s.decision):null});active={id:observationId,observation:observed,state:next};return next;}
  const server=createServer({maxHeaderSize:4096},(req,res)=>{void(async()=>{try{
    if(req.rawHeaders.length>48||header(req,'host')!==hostname)return denied();const supplied=header(req,'origin');if((supplied!==undefined&&supplied!==origin)||(req.method==='POST'&&supplied!==origin))return denied();
    const path=req.url??'',asset=assets.get(path);if(req.method==='GET'&&asset){let content=asset.body;if(path==='/'){sessionOnly(req);content=content.replace('<meta name="nimmee-fixture-session" content="">','<meta name="nimmee-fixture-session" content="'+session+'">');}res.writeHead(200,{...security,'Content-Type':asset.type,'Content-Length':Buffer.byteLength(content)}).end(content);return;}
    if(path==='/fixture/plan'&&req.method==='GET'){authorized(req);active=null;json(res,200,project(observe()));return;}
    if(path==='/fixture/plan'&&req.method==='POST'){
      authorized(req);const raw=await body(req);authorized(req);const selected=active;active=null;let request;try{request=parsePlan(raw);}catch{return invalid();}
      if(!selected||selected.id!==request.observationId||selected.state.revision!==request.expectedRevision||selected.state.kind==='current')return conflict();
      const fresh=observe();if(!equal(fresh,selected.observation))return conflict();if(!equal(facts('plan'),fresh.facts))return conflict();
      planFence=fresh.facts;let result;try{result=service.plan(scope,{roomId,messageId,expectedRevision:request.expectedRevision,key:request.key});}finally{planFence=null;}
      const after=observe();if(after.snapshot.kind!=='current'||after.snapshot.revision!==result.revision||!equal(after.snapshot.decision,result.decision)||!equal(after.facts,fresh.facts))return unavailable();
      const response=parseResult({continuation:result.continuation,state:project(after)});if(omitBody){omitBody=false;res.writeHead(200,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':0}).end();return;}json(res,200,response);return;
    }
    throw new Refused(404,'unavailable');
  }catch(error){const result=errorResult(error);if(!res.headersSent&&!res.destroyed)json(res,result.status,{code:result.code});}})();});
  server.requestTimeout=5000;server.headersTimeout=5000;server.keepAliveTimeout=500;server.maxHeadersCount=0;
  try{await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(options.port??0,'127.0.0.1',resolve);});}catch(error){service.close();throw error;}
  const address=server.address();if(!address||typeof address==='string'){server.close();service.close();throw new Error('Fixture unavailable');}hostname=`127.0.0.1:${address.port}`;origin=`http://${hostname}`;
  return {url:origin,port:address.port,session,omitNextMutationBody(){omitBody=true;},async close(){if(closed)return;closed=true;active=null;try{await new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections();});}finally{service.close();}}};
}
