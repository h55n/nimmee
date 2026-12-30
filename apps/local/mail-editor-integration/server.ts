import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import ts from 'typescript';
import {openMailDraftStore,type Subject,type WriteResult} from '../mail-drafts/index.ts';
import {parseSubject,parseContent,id} from '../mail-drafts/validation.ts';
import {BODY_LIMIT,parseState,parseSave,parseSaved,type State} from './shape.ts';
const assets=new Map<string,{body:string;type:string}>();
for(const [route,name,type] of [['/','preview.html','text/html; charset=utf-8'],['/preview.css','preview.css','text/css; charset=utf-8'],['/panel.ts','panel.ts','text/javascript; charset=utf-8'],['/shape.ts','shape.ts','text/javascript; charset=utf-8']] as const){const source=readFileSync(new URL(name,import.meta.url),'utf8');assets.set(route,{type,body:name.endsWith('.ts')?ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023}}).outputText:source});}
const security={'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=(), usb=()'};
class Refused extends Error{readonly status:number;readonly code:string;constructor(status:number,code:string){super(code);this.status=status;this.code=code;}}
const denied=():never=>{throw new Refused(403,'unavailable');},invalid=():never=>{throw new Refused(422,'invalid');};
function header(req:IncomingMessage,key:string):string|undefined{const values=req.headersDistinct[key];return values===undefined?undefined:values.length===1?values[0]:invalid();}
function json(res:ServerResponse,status:number,value:unknown){const body=JSON.stringify(value);res.writeHead(status,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(body)}).end(body);}
async function body(req:IncomingMessage):Promise<unknown>{if(!/^application\/json(?:;\s*charset=utf-8)?$/iu.test(header(req,'content-type')??''))throw new Refused(415,'invalid');const length=header(req,'content-length');if(length!==undefined&&(!/^\d+$/u.test(length)||Number(length)>BODY_LIMIT))throw new Refused(413,'invalid');const chunks:Buffer[]=[];let size=0,large=false;try{for await(const chunk of req as AsyncIterable<Buffer>){size+=chunk.length;if(size>BODY_LIMIT){large=true;chunks.length=0;}else if(!large)chunks.push(chunk);}}catch{return invalid();}if(large)throw new Refused(413,'invalid');try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{return invalid();}}
function saved(result:WriteResult,draftId:string){if(result.status==='saved'&&result.id===draftId)return result.revision;if(result.status==='missing')return denied();if(result.status==='invalid')return invalid();if(result.status==='stale'||result.status==='key-reused'||result.status==='exists')throw new Refused(409,'conflict');throw new Refused(503,'unavailable');}
export async function startFixture(options:Readonly<{path:string;scope:Subject;draftId:string;port?:number;session?:string}>){
  const parsed=parseSubject(options.scope);if(!parsed||!id(options.draftId))throw new Error('Trusted fixture selection required');const scope=Object.freeze(parsed),draftId=options.draftId;
  const store=openMailDraftStore(options.path,'open-existing');const session=options.session??randomUUID();if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(session)){store.close();throw new Error('Invalid fixture session');}let hostname='',origin='',closed=false,omitBody=false;
  function state():State{const result=store.drafts.read(scope,draftId);if(result.status==='missing'||result.status==='invalid')return denied();if(result.status!=='found'||result.id!==draftId)throw new Refused(503,'unavailable');const c=result.content;if(c.attachments.length!==0)return denied();return parseState({revision:result.revision,content:{to:c.to,cc:c.cc,bcc:c.bcc,subject:c.subject,body:c.body}});}
  function authorized(req:IncomingMessage){if(header(req,'x-nimmee-fixture-session')!==session)return denied();}
  const server=createServer({maxHeaderSize:4096},(req,res)=>{void(async()=>{try{
    if(req.rawHeaders.length>48||header(req,'host')!==hostname)return denied();const supplied=header(req,'origin');if((supplied!==undefined&&supplied!==origin)||(req.method==='POST'&&supplied!==origin))return denied();
    const path=req.url??'',asset=assets.get(path);if(req.method==='GET'&&asset){let html=asset.body;if(path==='/'){authorized(req);html=html.replace('<meta name="nimmee-fixture-session" content="">','<meta name="nimmee-fixture-session" content="'+session+'">');}res.writeHead(200,{...security,'Content-Type':asset.type,'Content-Length':Buffer.byteLength(html)}).end(html);return;}
    if(path==='/fixture/draft'&&req.method==='GET'){authorized(req);json(res,200,state());return;}
    if(path==='/fixture/draft'&&req.method==='POST'){
      authorized(req);state();const data=await body(req);let request;try{request=parseSave(data);}catch{return invalid();}authorized(req);const observed=state();
      if(request.expectedRevision>observed.revision)throw new Refused(409,'conflict');
      const content=parseContent({...request.content,attachments:[]});if(!content)return invalid();
      const result=saved(store.drafts.edit(scope,{id:draftId,key:request.key,expectedRevision:request.expectedRevision,content}),draftId);
      const fresh=state();if(result!==request.expectedRevision+1||fresh.revision<result||fresh.revision<observed.revision||(fresh.revision===result&&JSON.stringify(fresh.content)!==JSON.stringify(request.content)))throw new Refused(503,'unavailable');
      if(omitBody){omitBody=false;res.writeHead(200,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':0}).end();return;}
      json(res,200,parseSaved({savedRevision:result,state:fresh}));return;
    }
    throw new Refused(404,'unavailable');
  }catch(error){const result=error instanceof Refused?{status:error.status,code:error.code}:{status:503,code:'unavailable'};if(!res.headersSent&&!res.destroyed)json(res,result.status,{code:result.code});}})();});
  server.requestTimeout=5000;server.headersTimeout=5000;server.keepAliveTimeout=500;server.maxHeadersCount=0;
  try{await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(options.port??0,'127.0.0.1',resolve);});}catch(error){store.close();throw error;}
  const address=server.address();if(!address||typeof address==='string'){server.close();store.close();throw new Error('Fixture unavailable');}hostname=`127.0.0.1:${address.port}`;origin=`http://${hostname}`;
  return {url:origin,port:address.port,session,omitNextSaveBody(){omitBody=true;},async close(){if(closed)return;closed=true;try{await new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections();});}finally{store.close();}}};
}
