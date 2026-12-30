import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import ts from 'typescript';
import {SkillError,type SkillRegistry,type SkillScope,type SkillIntent,type SkillReceipt} from '../skill-registry/registry.ts';
import {BODY_LIMIT,ticket,digest,nativeText,parseSnapshot,parseLoaded,parseEdit,parseTicket,parseReview,parseApproval,parseResult,sameText,sameSnapshot,type Snapshot,type Loaded} from './shape.ts';
type VersionIntent=Extract<SkillIntent,{kind:'version'}>;
export type Proof=Readonly<{scope:SkillScope;reviewId:string;reviewDigest:string;contentDigest:string;intent:VersionIntent}>;
type Pending=Readonly<{ticket:string;key:string;previous:Snapshot;proof:Proof}>;
const assets=new Map<string,{body:string;type:string}>();
for(const [route,name,type] of [['/','preview.html','text/html; charset=utf-8'],['/preview.css','preview.css','text/css; charset=utf-8'],['/panel.ts','panel.ts','text/javascript; charset=utf-8'],['/shape.ts','shape.ts','text/javascript; charset=utf-8']] as const){const source=readFileSync(new URL(name,import.meta.url),'utf8');assets.set(route,{type,body:name.endsWith('.ts')?ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023}}).outputText:source});}
const security={'Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=(), usb=()'};
class Refused extends Error{readonly status:number;readonly code:'unavailable'|'stale';constructor(status:number,code:'unavailable'|'stale'='unavailable'){super('Unavailable');this.status=status;this.code=code;}}
const refuse=(status:number):never=>{throw new Refused(status);};
function header(req:IncomingMessage,key:string):string|undefined{const values=req.headersDistinct[key];if(values===undefined)return;if(values.length!==1)return refuse(403);return values[0];}
function send(res:ServerResponse,status:number,type:string,body:string){if(!res.destroyed&&!res.headersSent)res.writeHead(status,{...security,'Content-Type':type,'Content-Length':Buffer.byteLength(body)}).end(body);}
function json(res:ServerResponse,status:number,value:unknown){const body=JSON.stringify(value);if(Buffer.byteLength(body)>BODY_LIMIT)return refuse(503);send(res,status,'application/json; charset=utf-8',body);}
async function payload(req:IncomingMessage):Promise<unknown>{
  if(!/^application\/json(?:;\s*charset=utf-8)?$/iu.test(header(req,'content-type')??''))return refuse(422);const length=header(req,'content-length');if(length!==undefined&&(!/^\d+$/u.test(length)||Number(length)>BODY_LIMIT))return refuse(413);
  const transfer=header(req,'transfer-encoding');
  if(length===undefined?transfer!=='chunked':transfer!==undefined||!/^(0|[1-9][0-9]*)$/u.test(length))return refuse(422);
  const chunks:Buffer[]=[];let total=0,large=false;try{for await(const chunk of req as AsyncIterable<Buffer>){total+=chunk.length;if(total>BODY_LIMIT){large=true;chunks.length=0;}else if(!large)chunks.push(chunk);}}catch{return refuse(422);}
  if(large)return refuse(413);
  if(!req.complete||req.rawTrailers.length||(length!==undefined&&Number(length)!==total))return refuse(422);
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks)));}catch{return refuse(422);}
}
const sameScope=(a:SkillScope|null,b:SkillScope)=>!!a&&a.workspace===b.workspace&&a.member===b.member&&a.authorityRevision===b.authorityRevision;
export async function startFixture(options:Readonly<{store:SkillRegistry;skill:string;scope:SkillScope;currentScope:()=>SkillScope|null;reviewAccepted:(proof:Proof)=>boolean;port?:number;session?:string}>){
  const {store,skill,currentScope,reviewAccepted}=options,scope=Object.freeze({...options.scope}),session=options.session??randomUUID();
  if(!ticket(session)||!/^[-A-Za-z0-9_]{1,128}$/u.test(skill))throw new Error('Invalid fixture binding');
  let origin='',hostname='',closed=false,loaded:Loaded|null=null,pending:Pending|null=null,attempted=false,known:SkillReceipt|null=null,omitBody=false;
  function current(){if(closed||!sameScope(currentScope(),scope))return refuse(403);}
  function admitted(req:IncomingMessage){if(header(req,'x-nimmee-fixture-session')!==session)return refuse(403);}
  function observed():Snapshot{
    current();const head=store.readHead(scope,skill);if(!head)return refuse(403);
    const original=store.readVersion(scope,skill,head.digest),value=parseSnapshot({revision:head.revision,digest:head.digest,text:nativeText(original)});
    const again=store.readHead(scope,skill);current();if(!again||again.revision!==value.revision||again.digest!==value.digest)return refuse(409);return value;
  }
  function retainable(previous:Snapshot){current();const old=store.readVersion(scope,skill,previous.digest);if(!sameText(nativeText(old),previous.text))return refuse(503);current();}
  function staleFor(previous:Snapshot):never{retainable(previous);throw new Refused(409,'stale');}
  function prepare(previous:Snapshot,intent:VersionIntent){
    if(!sameSnapshot(observed(),previous))return staleFor(previous);
    const view=store.preview(scope,intent);current();
    if(view.intent.kind!=='version'||view.intent.skill!==skill||!view.intent.expected||view.intent.expected.revision!==previous.revision||view.intent.expected.digest!==previous.digest||!view.current||view.current.revision!==previous.revision||view.current.digest!==previous.digest||!sameText(nativeText(view.intent.document),nativeText(intent.document))||!digest(view.digest)||!digest(view.contentDigest)||view.contentDigest===previous.digest)return refuse(503);
    if(!sameSnapshot(observed(),previous))return staleFor(previous);return view;
  }
  function selected(value:string):Pending{if(!pending||pending.ticket!==value)return refuse(409);return pending;}
  function fresh(p:Pending){const view=prepare(p.previous,p.proof.intent);if(view.digest!==p.proof.reviewDigest||view.contentDigest!==p.proof.contentDigest)return refuse(409);}
  function headerTicket(req:IncomingMessage):string{const value=header(req,'x-nimmee-preview-ticket');if(!ticket(value))return refuse(422);return value;}
  function bodyTicket(raw:unknown):string{try{return parseTicket(raw);}catch{return refuse(422);}}
  function result(p:Pending){
    if(!attempted)return refuse(409);const actual=observed();current();
    const confirmed=!!known&&known.revision===actual.revision&&known.digest===actual.digest&&sameText(actual.text,nativeText(p.proof.intent.document));
    return parseResult({ticket:p.ticket,state:confirmed?'confirmed':'observed',current:actual});
  }
  const server=createServer({maxHeaderSize:4096},(req,res)=>{void(async()=>{try{
    if(req.rawHeaders.length>48||header(req,'host')!==hostname)return refuse(403);
    if(header(req,'content-encoding')!==undefined||header(req,'trailer')!==undefined)return refuse(403);
    if(req.method==='GET'){
      const length=header(req,'content-length');
      if(header(req,'transfer-encoding')!==undefined||(length!==undefined&&length!=='0'))return refuse(403);
      for await(const _chunk of req)return refuse(403);
      if(!req.complete||req.rawTrailers.length!==0)return refuse(403);
    }
    const supplied=header(req,'origin');if((supplied!==undefined&&supplied!==origin)||(req.method==='POST'&&supplied!==origin))return refuse(403);
    const path=req.url??'',asset=assets.get(path);
    if(req.method==='GET'){
      const length=header(req,'content-length');if(header(req,'transfer-encoding')!==undefined||(length!==undefined&&length!=='0'))return refuse(403);
      if(asset){let body=asset.body;if(path==='/'){admitted(req);body=body.replace('<meta name="nimmee-fixture-session" content="">','<meta name="nimmee-fixture-session" content="'+session+'">');}send(res,200,asset.type,body);return;}
      if(path==='/fixture/current'){admitted(req);current();if(attempted)return refuse(409);loaded=null;pending=null;loaded=parseLoaded({ticket:randomUUID(),...observed()});json(res,200,loaded);return;}
      if(path==='/fixture/approval'){admitted(req);current();if(attempted)return refuse(409);const p=selected(headerTicket(req));fresh(p);const approved=reviewAccepted(p.proof)===true;current();json(res,200,parseApproval({ticket:p.ticket,approved}));return;}
      if(path==='/fixture/result'){admitted(req);json(res,200,result(selected(headerTicket(req))));return;}
    }
    if(req.method==='POST'&&['/fixture/preview','/fixture/cancel','/fixture/save'].includes(path)){
      admitted(req);const raw=await payload(req);admitted(req);if(attempted)return refuse(409);
      if(path==='/fixture/preview'){
        current();let edit:ReturnType<typeof parseEdit>;try{edit=parseEdit(raw);}catch{return refuse(422);}
        if(!loaded||loaded.ticket!==edit.selection)return refuse(409);pending=null;
        const previous=parseSnapshot({revision:loaded.revision,digest:loaded.digest,text:loaded.text});
        const intent:VersionIntent=Object.freeze({kind:'version',skill,expected:Object.freeze({revision:previous.revision,digest:previous.digest}),document:Object.freeze({...edit.text,declaredTools:Object.freeze([])})});
        const view=prepare(previous,intent),proof:Proof=Object.freeze({scope,reviewId:randomUUID(),reviewDigest:view.digest,contentDigest:view.contentDigest,intent});
        pending=Object.freeze({ticket:randomUUID(),key:randomUUID(),previous,proof});
        json(res,200,parseReview({ticket:pending.ticket,previous,candidate:edit.text,contentDigest:proof.contentDigest}));return;
      }
      const p=selected(bodyTicket(raw));
      if(path==='/fixture/cancel'){retainable(p.previous);pending=null;json(res,200,{cancelled:true});return;}
      attempted=true;
      try{current();fresh(p);if(reviewAccepted(p.proof)!==true)return refuse(403);current();}
      catch(error){if(error instanceof Refused&&error.status===409&&error.code==='stale'){attempted=false;loaded=null;pending=null;}throw error;}
      let receipt:SkillReceipt;
      try{receipt=store.apply(scope,p.proof.intent,p.proof.reviewId,p.proof.reviewDigest,p.key);}catch(error){
        if(error instanceof SkillError&&error.code==='conflict'){retainable(p.previous);attempted=false;loaded=null;pending=null;throw new Refused(409,'stale');}throw error;
      }
      let view:ReturnType<typeof result>;
      try{
        if(receipt.kind!=='version'||receipt.skill!==skill||receipt.revision!==p.previous.revision+1||receipt.digest!==p.proof.contentDigest||receipt.agent!==undefined||receipt.enabled!==undefined)return refuse(503);
        known=Object.freeze({kind:'version',skill,revision:receipt.revision,digest:receipt.digest});view=result(p);if(view.state!=='confirmed')return refuse(503);
      }catch{return refuse(503);}
      if(omitBody){omitBody=false;send(res,200,'application/json; charset=utf-8','');return;}json(res,200,view);return;
    }
    return refuse(404);
  }catch(error){const status=error instanceof Refused?error.status:error instanceof SkillError&&error.code==='conflict'?409:error instanceof SkillError&&error.code==='invalid'?422:503;const code=error instanceof Refused?error.code:'unavailable';send(res,status,'application/json; charset=utf-8',JSON.stringify({code}));}})();});
  server.requestTimeout=5000;server.headersTimeout=5000;server.keepAliveTimeout=500;server.maxHeadersCount=0;
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(options.port??0,'127.0.0.1',resolve);});const address=server.address();if(!address||typeof address==='string'){server.close();throw new Error('Fixture unavailable');}hostname='127.0.0.1:'+address.port;origin='http://'+hostname;
  return {url:origin,session,port:address.port,currentReview:()=>!attempted?pending?.proof??null:null,knownCommit:()=>known&&pending?Object.freeze({receipt:known,intent:pending.proof.intent,proof:pending.proof,key:pending.key}):null,omitNextCommitBody(){omitBody=true;},async close(){if(closed)return;closed=true;await new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections();});}};
}
