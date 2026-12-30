import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import ts from 'typescript';
import type {AgentProfiles,Authority,Confirmation} from '../agent-profiles/index.ts';
import {BODY_LIMIT,parseProfile,parsePending,parseApproval,parseSaved,parseCommit,parseTicket,sameProfile,ticket,type Profile} from './shape.ts';
const assets=new Map<string,{body:string;type:string}>();
for(const [route,name,type] of [['/','preview.html','text/html; charset=utf-8'],['/preview.css','preview.css','text/css; charset=utf-8'],['/panel.ts','panel.ts','text/javascript; charset=utf-8'],['/shape.ts','shape.ts','text/javascript; charset=utf-8']] as const){const source=readFileSync(new URL(name,import.meta.url),'utf8');assets.set(route,{type,body:name.endsWith('.ts')?ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023}}).outputText:source});}
const security={'Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=(), usb=()'};
class Refused extends Error{readonly status:number;constructor(status:number){super('Unavailable');this.status=status;}}
const deny=():never=>{throw new Refused(403);},conflict=():never=>{throw new Refused(409);},invalid=():never=>{throw new Refused(422);};
function header(req:IncomingMessage,key:string):string|undefined{const values=req.headersDistinct[key];if(values===undefined)return;if(values.length!==1)return deny();return values[0];}
function send(res:ServerResponse,status:number,type:string,body:string){if(!res.destroyed&&!res.headersSent)res.writeHead(status,{...security,'Content-Type':type,'Content-Length':Buffer.byteLength(body)}).end(body);}
function json(res:ServerResponse,status:number,value:unknown){const body=JSON.stringify(value);if(Buffer.byteLength(body)>BODY_LIMIT)throw new Refused(503);send(res,status,'application/json; charset=utf-8',body);}
async function payload(req:IncomingMessage):Promise<unknown>{
  if(!/^application\/json(?:;\s*charset=utf-8)?$/iu.test(header(req,'content-type')??''))return invalid();const length=header(req,'content-length');if(length!==undefined&&(!/^\d+$/u.test(length)||Number(length)>BODY_LIMIT))throw new Refused(413);
  const transfer=header(req,'transfer-encoding');
  if(length===undefined?transfer!=='chunked':transfer!==undefined||!/^(0|[1-9][0-9]*)$/u.test(length))return invalid();
  const chunks:Buffer[]=[];let total=0,large=false;try{for await(const chunk of req as AsyncIterable<Buffer>){total+=chunk.length;if(total>BODY_LIMIT){large=true;chunks.length=0;}else if(!large)chunks.push(chunk);}}catch{return invalid();}
  if(large)throw new Refused(413);
  if(!req.complete||req.rawTrailers.length||(length!==undefined&&Number(length)!==total))return invalid();
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks)));}catch{return invalid();}
}
function sameScope(a:Authority|null,b:Authority):boolean{return !!a&&a.workspaceId===b.workspaceId&&a.subjectId===b.subjectId&&a.authorizationRevision===b.authorizationRevision&&a.policyRevision===b.policyRevision;}
type Command=Readonly<{kind:'create';profile:Profile}>;
type Pending=Readonly<{ticket:string;key:string;command:Command;proof:Confirmation}>;
type Known=Readonly<{ticket:string;id:string;revision:number}>;
export async function startFixture(options:Readonly<{store:AgentProfiles;scope:Authority;currentScope:()=>Authority|null;reviewAccepted:(proof:Confirmation)=>boolean;session?:string;port?:number}>){
  const {store,currentScope,reviewAccepted}=options,scope=Object.freeze({...options.scope}),session=options.session??randomUUID();if(!ticket(session))throw new Error('Invalid fixture session');
  let origin='',hostname='',closed=false,pending:Pending|null=null,known:Known|null=null,omitBody=false,unknownCommit=false;
  function current(){if(!sameScope(currentScope(),scope))return deny();}
  function admitted(req:IncomingMessage){if(header(req,'x-nimmee-fixture-session')!==session)return deny();}
  function prepare(profile:Profile){
    current();const command:Command=Object.freeze({kind:'create',profile}),view=store.preview(scope,command);current();
    if(view.kind!=='create'||view.expected!==null||view.destinationWorkspace!==scope.workspaceId||view.sourceWorkspace!==null||!sameProfile(view.profile,profile)||!/^([a-f0-9]{64})(?![\s\S])/u.test(view.digest))throw new Refused(503);
    return {command,digest:view.digest,profile:view.profile};
  }
  function select(value:string):Pending{if(!pending||pending.ticket!==value)return conflict();return pending;}
  function fresh(p:Pending){const next=prepare(p.command.profile);if(next.digest!==p.proof.reviewDigest||!sameProfile(next.profile,p.command.profile))return conflict();}
  function saved(p:Pending){
    if(!known||known.ticket!==p.ticket||known.revision!==1||!ticket(known.id))throw new Refused(503);current();const actual=store.get(scope,known.id);current();
    if(actual.id!==known.id||actual.revision!==1||!sameProfile(actual.profile,p.command.profile))throw new Refused(503);
    return parseSaved({ticket:p.ticket,revision:1,profile:actual.profile});
  }
  function headerTicket(req:IncomingMessage):string{const value=header(req,'x-nimmee-preview-ticket');if(!ticket(value))return invalid();return value;}
  function bodyTicket(raw:unknown):string{try{return parseTicket(raw);}catch{return invalid();}}
  const server=createServer({maxHeaderSize:4096},(req,res)=>{void(async()=>{try{
    if(req.rawHeaders.length>48||header(req,'host')!==hostname)return deny();
    if(header(req,'content-encoding')!==undefined||header(req,'trailer')!==undefined)return deny();
    if(req.method==='GET'){
      const length=header(req,'content-length');
      if(header(req,'transfer-encoding')!==undefined||(length!==undefined&&length!=='0'))return deny();
      for await(const _chunk of req)return deny();
      if(!req.complete||req.rawTrailers.length!==0)return deny();
    }
    const supplied=header(req,'origin');if((supplied!==undefined&&supplied!==origin)||(req.method==='POST'&&supplied!==origin))return deny();
    const path=req.url??'',asset=assets.get(path);if(req.method==='GET'){
      const length=header(req,'content-length');if(header(req,'transfer-encoding')!==undefined||(length!==undefined&&length!=='0'))return deny();
      if(asset){let body=asset.body;if(path==='/'){admitted(req);body=body.replace('<meta name="nimmee-fixture-session" content="">','<meta name="nimmee-fixture-session" content="'+session+'">');}send(res,200,asset.type,body);return;}
      if(path==='/fixture/approval'){admitted(req);if(known||unknownCommit)return conflict();const p=select(headerTicket(req));fresh(p);const approved=reviewAccepted(p.proof)===true;current();json(res,200,parseApproval({ticket:p.ticket,approved}));return;}
      if(path==='/fixture/result'){admitted(req);json(res,200,saved(select(headerTicket(req))));return;}
    }
    if(req.method==='POST'&&['/fixture/preview','/fixture/cancel','/fixture/create'].includes(path)){
      admitted(req);const raw=await payload(req);admitted(req);current();
      if(path==='/fixture/preview'){
        if(known||unknownCommit)return conflict();let profile:Profile;try{profile=parseProfile(raw);}catch{return invalid();}
        const ready=prepare(profile),proof:Confirmation=Object.freeze({reviewId:randomUUID(),reviewDigest:ready.digest,destination:scope,source:null});
        pending=Object.freeze({ticket:randomUUID(),key:randomUUID(),command:ready.command,proof});json(res,200,parsePending({ticket:pending.ticket,profile:ready.profile}));return;
      }
      const p=select(bodyTicket(raw));
      if(path==='/fixture/cancel'){if(known||unknownCommit)return conflict();pending=null;json(res,200,{cancelled:true});return;}
      if(unknownCommit)return conflict();fresh(p);if(reviewAccepted(p.proof)!==true)return deny();current();
      unknownCommit=true;
      let result:ReturnType<AgentProfiles['apply']>;try{result=store.apply(scope,p.command,{key:p.key,digest:p.proof.reviewDigest,reviewId:p.proof.reviewId});}catch(error){if(error instanceof Error&&['not_authorized','review_required','preview_changed','review_used','key_reused','stale_revision'].includes(error.message))unknownCommit=false;throw error;}
      const id=result.id,revision=result.revision,replay=result.replay;
      if(!ticket(id)||revision!==1||typeof replay!=='boolean'||(known&&(known.ticket!==p.ticket||known.id!==id||known.revision!==revision)))throw new Refused(503);
      known=Object.freeze({ticket:p.ticket,id,revision});unknownCommit=false;
      const observed=saved(p),response=parseCommit({...observed,replay});
      if(omitBody){omitBody=false;send(res,200,'application/json; charset=utf-8','');return;}
      json(res,200,response);return;
    }
    throw new Refused(404);
  }catch(error){const status=error instanceof Refused?error.status:error instanceof Error&&['not_authorized','review_required','agent_not_found'].includes(error.message)?403:error instanceof Error&&['preview_changed','review_used','key_reused','stale_revision'].includes(error.message)?409:503;send(res,status,'application/json; charset=utf-8','{"code":"unavailable"}');}})();});
  server.requestTimeout=5000;server.headersTimeout=5000;server.keepAliveTimeout=500;server.maxHeadersCount=0;
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(options.port??0,'127.0.0.1',resolve);});const address=server.address();if(!address||typeof address==='string'){server.close();throw new Error('Fixture unavailable');}hostname='127.0.0.1:'+address.port;origin='http://'+hostname;
  return {url:origin,session,port:address.port,currentReview:()=>pending?.proof??null,knownCommit:()=>known&&pending?Object.freeze({id:known.id,command:pending.command,key:pending.key,proof:pending.proof}):null,omitNextCommitBody(){omitBody=true;},async close(){if(closed)return;closed=true;await new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections();});}};
}
