import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import ts from 'typescript';
import {RoutineScheduler,type Authority,type Broker,type Routine} from '../routine-scheduler/index.ts';
import {BODY_LIMIT,parseState,parsePreview,parseReview,previewRequest,saveRequest,enabledRequest,type State,type Review} from './shape.ts';
const assets=new Map<string,{body:string;type:string}>();
for(const [route,name,type] of [['/','preview.html','text/html; charset=utf-8'],['/preview.css','preview.css','text/css; charset=utf-8'],['/panel.ts','panel.ts','text/javascript; charset=utf-8'],['/shape.ts','shape.ts','text/javascript; charset=utf-8']] as const){const source=readFileSync(new URL(name,import.meta.url),'utf8');assets.set(route,{type,body:name.endsWith('.ts')?ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023}}).outputText:source});}
const security={'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=(), usb=()'};
class Refused extends Error{readonly status:number;readonly code:string;constructor(status:number,code:string){super(code);this.status=status;this.code=code;}}
const denied=():never=>{throw new Refused(403,'unavailable');},invalid=():never=>{throw new Refused(422,'invalid');},conflict=():never=>{throw new Refused(409,'conflict');};
function header(req:IncomingMessage,key:string):string|undefined{const values=req.headersDistinct[key];return values===undefined?undefined:values.length===1?values[0]:invalid();}
function json(res:ServerResponse,status:number,value:unknown){const body=JSON.stringify(value);res.writeHead(status,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(body)}).end(body);}
async function body(req:IncomingMessage):Promise<unknown>{if(!/^application\/json(?:;\s*charset=utf-8)?$/iu.test(header(req,'content-type')??''))throw new Refused(415,'invalid');const length=header(req,'content-length');if(length!==undefined&&(!/^\d+$/u.test(length)||Number(length)>BODY_LIMIT))throw new Refused(413,'invalid');const chunks:Buffer[]=[];let size=0,large=false;try{for await(const chunk of req as AsyncIterable<Buffer>){size+=chunk.length;if(size>BODY_LIMIT){large=true;chunks.length=0;}else if(!large)chunks.push(chunk);}}catch{return invalid();}if(large)throw new Refused(413,'invalid');try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{return invalid();}}
function decode<T>(parse:(input:unknown)=>T,input:unknown):T{try{return parse(input);}catch{return invalid();}}
function errorResult(error:unknown){if(error instanceof Refused)return {status:error.status,code:error.code};if(error instanceof Error){if(error.message==='not_authorized'||error.message==='routine_not_found')return {status:403,code:'unavailable'};if(error.message==='stale_revision')return {status:409,code:'conflict'};}return {status:503,code:'unavailable'};}
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
export async function startFixture(options:Readonly<{path:string;scope:Authority;routineId:string;authorize:Broker;clock:()=>number;port?:number;session?:string}>){
  const scope=Object.freeze({...options.scope}),routineId=options.routineId;
  const authorize:Broker=s=>s.role==='owner'&&s.role===scope.role&&s.workspaceId===scope.workspaceId&&s.subjectId===scope.subjectId&&s.revision===scope.revision&&options.authorize(s)===true;
  const scheduler=new RoutineScheduler(options.path,{authorize,clock:options.clock});
  const session=options.session??randomUUID();let hostname='',origin='',closed=false,omitBody=false,review:Review|null=null;
  function current(){try{if(authorize(scope)===true)return;}catch{}review=null;return denied();}
  function authorized(req:IncomingMessage){if(header(req,'x-nimmee-fixture-session')!==session)return denied();current();}
  function project(r:Routine):State{if(r.id!==routineId)throw new Refused(503,'unavailable');return parseState({revision:r.revision,enabled:r.enabled,nextDue:r.nextDue,schedule:r.schedule});}
  function state(){current();const result=project(scheduler.get(scope,routineId));current();return result;}
  function compare(expected:number){const s=state();if(s.revision!==expected)return conflict();return s;}
  function finish(res:ServerResponse,result:Routine){const exact=project(result),fresh=state();if(!equal(exact,fresh))throw new Refused(503,'unavailable');if(omitBody){omitBody=false;res.writeHead(200,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':0}).end();return;}json(res,200,fresh);}
  const server=createServer({maxHeaderSize:4096},(req,res)=>{void(async()=>{try{
    if(req.rawHeaders.length>48||header(req,'host')!==hostname)return denied();const supplied=header(req,'origin');if((supplied!==undefined&&supplied!==origin)||(req.method==='POST'&&supplied!==origin))return denied();
    const path=req.url??'',asset=assets.get(path);if(req.method==='GET'&&asset){res.writeHead(200,{...security,'Content-Type':asset.type,'Content-Length':Buffer.byteLength(asset.body)}).end(asset.body);return;}
    if(path==='/fixture/routine'&&req.method==='GET'){authorized(req);review=null;json(res,200,state());return;}
    if(path==='/fixture/preview'&&req.method==='POST'){
      authorized(req);review=null;const requested=decode(previewRequest,await body(req));authorized(req);const selected=compare(requested.expectedRevision);
      let preview;try{preview=parsePreview(scheduler.preview(scope,requested.spec));}catch(error){if(error instanceof RangeError||error instanceof TypeError)return invalid();throw error;}
      const fresh=compare(requested.expectedRevision);if(!equal(selected,fresh))return conflict();current();review=parseReview({id:randomUUID(),expectedRevision:selected.revision,enabled:selected.enabled,spec:requested.spec,preview});json(res,200,review);return;
    }
    if(path==='/fixture/save'&&req.method==='POST'){
      authorized(req);const requested=decode(saveRequest,await body(req));authorized(req);const candidate=review;review=null;
      if(!candidate||candidate.id!==requested.reviewId||candidate.expectedRevision!==requested.expectedRevision)return conflict();
      const selected=compare(requested.expectedRevision);if(selected.enabled!==candidate.enabled)return conflict();
      const preview=parsePreview(scheduler.preview(scope,candidate.spec));if(!equal(preview,candidate.preview))return conflict();
      if(!equal(selected,compare(requested.expectedRevision)))return conflict();current();
      finish(res,scheduler.save(scope,routineId,requested.expectedRevision,{...candidate.spec,timeZone:preview.timeZone},selected.enabled));return;
    }
    if(path==='/fixture/enabled'&&req.method==='POST'){
      authorized(req);review=null;const requested=decode(enabledRequest,await body(req));authorized(req);const selected=compare(requested.expectedRevision);if(selected.enabled===requested.enabled)return conflict();
      finish(res,scheduler.setEnabled(scope,routineId,requested.expectedRevision,requested.enabled));return;
    }
    throw new Refused(404,'unavailable');
  }catch(error){const result=errorResult(error);if(!res.headersSent&&!res.destroyed)json(res,result.status,{code:result.code});}})();});
  server.requestTimeout=5000;server.headersTimeout=5000;server.keepAliveTimeout=500;server.maxHeadersCount=0;
  try{await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(options.port??0,'127.0.0.1',resolve);});}catch(error){scheduler.close();throw error;}
  const address=server.address();if(!address||typeof address==='string'){server.close();scheduler.close();throw new Error('Fixture unavailable');}hostname=`127.0.0.1:${address.port}`;origin=`http://${hostname}`;
  return {url:origin,port:address.port,session,omitNextMutationBody(){omitBody=true;},async close(){if(closed)return;closed=true;review=null;try{await new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections();});}finally{scheduler.close();}}};
}
