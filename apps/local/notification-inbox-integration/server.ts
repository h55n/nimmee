import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import ts from 'typescript';
import {openNotificationInbox,NotificationError,type Authority,type MemberScope,type InboxEntry,type SourceRef} from '../notification-inbox/service.ts';
import {REQUEST_LIMIT,parseState,parseAction,token,titles,type State} from './shape.ts';
const assets=new Map<string,{body:string;type:string}>();
for(const [route,name,type] of [['/','preview.html','text/html; charset=utf-8'],['/preview.css','preview.css','text/css; charset=utf-8'],['/panel.ts','panel.ts','text/javascript; charset=utf-8'],['/shape.ts','shape.ts','text/javascript; charset=utf-8']] as const){const source=readFileSync(new URL(name,import.meta.url),'utf8');assets.set(route,{type,body:name.endsWith('.ts')?ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023}}).outputText:source});}
const security={'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=(), usb=()'};
class Refused extends Error{readonly status:number;readonly code:string;constructor(status:number,code:string){super(code);this.status=status;this.code=code;}}
const denied=():never=>{throw new Refused(403,'unavailable');},invalid=():never=>{throw new Refused(422,'invalid');},conflict=():never=>{throw new Refused(409,'conflict');},unavailable=():never=>{throw new Refused(503,'unavailable');};
function header(req:IncomingMessage,key:string):string|undefined{const values=req.headersDistinct[key];return values===undefined?undefined:values.length===1?values[0]:invalid();}
function json(res:ServerResponse,status:number,value:unknown){const body=JSON.stringify(value);res.writeHead(status,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(body)}).end(body);}
async function body(req:IncomingMessage):Promise<unknown>{if(!/^application\/json(?:;\s*charset=utf-8)?$/iu.test(header(req,'content-type')??''))throw new Refused(415,'invalid');const length=header(req,'content-length');if(length!==undefined&&(!/^\d+$/u.test(length)||Number(length)>REQUEST_LIMIT))throw new Refused(413,'invalid');const transfer=header(req,'transfer-encoding');
  if(length===undefined?transfer!=='chunked':transfer!==undefined||!/^(0|[1-9][0-9]*)$/u.test(length))return invalid();
  const chunks:Buffer[]=[];let size=0,large=false;try{for await(const chunk of req as AsyncIterable<Buffer>){size+=chunk.length;if(size>REQUEST_LIMIT){large=true;chunks.length=0;}else if(!large)chunks.push(chunk);}}catch{return invalid();}if(large)throw new Refused(413,'invalid');
  if(!req.complete||req.rawTrailers.length||(length!==undefined&&Number(length)!==size))return invalid();
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks)));}catch{return invalid();}}
function errorResult(error:unknown){if(error instanceof Refused)return {status:error.status,code:error.code};if(error instanceof NotificationError){if(error.code==='forbidden'||error.code==='missing-or-hidden')return {status:403,code:'unavailable'};if(error.code==='invalid')return {status:422,code:'invalid'};}return {status:503,code:'unavailable'};}
const sameSource=(a:SourceRef,b:SourceRef)=>a.hostId===b.hostId&&a.agentId===b.agentId&&a.eventId===b.eventId;
function rowData(e:InboxEntry){return {category:e.category,occurredAt:e.occurredAt,pinned:e.pinned,urgent:e.urgent,readAt:e.readAt,acknowledgedAt:e.acknowledgedAt};}
function exactEntry(a:InboxEntry,b:InboxEntry){return sameSource(a.source,b.source)&&JSON.stringify(rowData(a))===JSON.stringify(rowData(b));}
export async function startFixture(options:Readonly<{path:string;scope:MemberScope;authority:Authority;now:()=>string;port?:number;session?:string}>){
  const scope=Object.freeze({...options.scope}),authority=options.authority;const same=(s:MemberScope)=>s.workspaceId===scope.workspaceId&&s.memberId===scope.memberId&&s.authorizationRevision===scope.authorizationRevision;
  const narrowed:Authority={member(s,action){return same(s)&&authority.member(s,'read')===true&&(action==='read'||authority.member(s,action)===true);},source(s,event,action){return same(s)&&authority.source(s,event,'read')===true&&(action==='read'||authority.source(s,event,action)===true);}};
  const session=token(options.session??randomUUID()),store=openNotificationInbox(options.path,'open-existing',narrowed,options.now);let hostname='',origin='',closed=false,omitBody=false,active:{id:string;items:Map<string,InboxEntry>}|null=null;
  function current(){try{if(narrowed.member(scope,'read')===true)return;}catch{}active=null;return denied();}
  function sessionOnly(req:IncomingMessage){if(header(req,'x-nimmee-fixture-session')!==session)return denied();}
  function authorized(req:IncomingMessage){sessionOnly(req);current();}
  function snapshot():State{
    active=null;current();const p=store.preferences(scope),observed=store.inbox(scope),today=store.today(scope),fresh=store.inbox(scope),freshPrefs=store.preferences(scope);current();
    if(p.revision!==today.preferenceRevision||JSON.stringify(p)!==JSON.stringify(freshPrefs)||observed.length!==fresh.length||observed.some((entry,i)=>!exactEntry(entry,fresh[i]))||today.items.some(entry=>!fresh.some(x=>exactEntry(x,entry))))return unavailable();
    const map=new Map<string,InboxEntry>(),id=randomUUID();const rows=fresh.map(entry=>{const key=randomUUID();if(map.has(key))return unavailable();map.set(key,entry);return {token:key,...rowData(entry)};});
    const next=parseState({snapshotId:id,rows,today:{quiet:today.quiet,labels:today.items.map(entry=>entry.preview.kind==='generic'?'Notification':titles[entry.preview.category])}});active={id,items:map};return next;
  }
  const server=createServer({maxHeaderSize:4096},(req,res)=>{void(async()=>{try{
    if(req.rawHeaders.length>48)return denied();
    if(header(req,'host')!==hostname)return denied();
    if(header(req,'content-encoding')!==undefined||header(req,'trailer')!==undefined)return denied();
    if(req.method==='GET'){
      const length=header(req,'content-length');
      if(header(req,'transfer-encoding')!==undefined||(length!==undefined&&length!=='0'))return denied();
      for await(const _chunk of req)return denied();
      if(!req.complete||req.rawTrailers.length!==0)return denied();
    }
    const supplied=header(req,'origin');if((supplied!==undefined&&supplied!==origin)||(req.method==='POST'&&supplied!==origin))return denied();
    const path=req.url??'',asset=assets.get(path);if(req.method==='GET'&&asset){let content=asset.body;if(path==='/'){sessionOnly(req);content=content.replace('<meta name="nimmee-fixture-session" content="">','<meta name="nimmee-fixture-session" content="'+session+'">');}res.writeHead(200,{...security,'Content-Type':asset.type,'Content-Length':Buffer.byteLength(content)}).end(content);return;}
    if(path==='/fixture/inbox'&&req.method==='GET'){authorized(req);json(res,200,snapshot());return;}
    if(path==='/fixture/action'&&req.method==='POST'){
      authorized(req);const data=await body(req);authorized(req);const observed=active;active=null;let request;try{request=parseAction(data);}catch{return invalid();}
      if(!observed||observed.id!==request.snapshotId)return conflict();const original=observed.items.get(request.token);if(!original)return conflict();
      const fresh=store.inbox(scope).find(entry=>sameSource(entry.source,original.source));if(!fresh)return denied();if(!exactEntry(fresh,original))return conflict();
      if(request.action==='mark-read'&&fresh.readAt!==null||request.action==='acknowledge'&&fresh.acknowledgedAt!==null)return conflict();current();
      const result=request.action==='mark-read'?store.markRead(scope,original.source):store.acknowledge(scope,original.source);
      if(!sameSource(result.source,original.source)||result.readAt===null||request.action==='acknowledge'&&result.acknowledgedAt===null)return unavailable();
      const next=snapshot();const latest=active as {id:string;items:Map<string,InboxEntry>}|null;if(!latest||![...latest.items.values()].some(e=>sameSource(e.source,result.source)&&e.readAt===result.readAt&&(request.action==='mark-read'||e.acknowledgedAt===result.acknowledgedAt))){active=null;return denied();}
      if(omitBody){omitBody=false;res.writeHead(200,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':0}).end();return;}json(res,200,next);return;
    }
    throw new Refused(404,'unavailable');
  }catch(error){const result=errorResult(error);if(!res.headersSent&&!res.destroyed)json(res,result.status,{code:result.code});}})();});
  server.requestTimeout=5000;server.headersTimeout=5000;server.keepAliveTimeout=500;server.maxHeadersCount=0;
  try{await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(options.port??0,'127.0.0.1',resolve);});}catch(error){store.close();throw error;}
  const address=server.address();if(!address||typeof address==='string'){server.close();store.close();throw new Error('Fixture unavailable');}hostname=`127.0.0.1:${address.port}`;origin=`http://${hostname}`;
  return {url:origin,port:address.port,session,omitNextMutationBody(){omitBody=true;},async close(){if(closed)return;closed=true;active=null;try{await new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections();});}finally{store.close();}}};
}
