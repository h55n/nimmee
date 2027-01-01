import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import ts from 'typescript';
import {reviewSelectedMailDraft,MailDraftReviewUnavailable,type MailDraftReviewBinding,type MailDraftReviewResolver} from '../mail-draft-review/index.ts';
import type {ArtifactIntake} from '../artifact-intake/service.ts';
import type {LocalMailDraftStore} from '../mail-drafts/index.ts';
import {RESPONSE_LIMIT,isFixtureTicket,parseReview} from './shape.ts';
const assets=new Map<string,{type:string;body:string}>();
for(const [route,name,type] of [['/','preview.html','text/html; charset=utf-8'],['/preview.css','preview.css','text/css; charset=utf-8'],['/panel.ts','panel.ts','text/javascript; charset=utf-8'],['/shape.ts','shape.ts','text/javascript; charset=utf-8']] as const){
  const source=readFileSync(new URL(name,import.meta.url),'utf8');assets.set(route,{type,body:name.endsWith('.ts')?ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023}}).outputText:source});
}
const security={'Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=(), usb=()'};
class Refused extends Error{readonly status:number;constructor(status:number){super('Unavailable');this.status=status;}}
function deny():never{throw new Refused(403);}
function header(req:IncomingMessage,key:string):string|undefined{const entries=req.headersDistinct[key];if(entries===undefined)return;if(entries.length!==1)return deny();return entries[0];}
function send(res:ServerResponse,status:number,type:string,body:string){if(!res.destroyed&&!res.headersSent)res.writeHead(status,{...security,'Content-Type':type,'Content-Length':Buffer.byteLength(body)}).end(body);}
type CapturedReview=Readonly<{body:string;length:number;outcome:Promise<'finished'|'closed-before-finish'>}>;
type Hold={used:boolean;captured:(value:CapturedReview)=>void;wait:Promise<boolean>;settle:(ok:boolean)=>void};
function responseOutcome(res:ServerResponse):Promise<'finished'|'closed-before-finish'>{
  return new Promise(resolve=>{if(res.destroyed){resolve(res.writableFinished?'finished':'closed-before-finish');return;}res.once('finish',()=>resolve('finished'));res.once('close',()=>resolve(res.writableFinished?'finished':'closed-before-finish'));});
}
export async function startFixture(options:Readonly<{draftStore:LocalMailDraftStore;artifactStore:ArtifactIntake;artifactSession:object;binding:MailDraftReviewBinding;authorize:MailDraftReviewResolver;port?:number;session?:string}>){
  const {draftStore,artifactStore,artifactSession,binding,authorize}=options,session=options.session??randomUUID();
  if(!isFixtureTicket(session))throw new Error('Invalid fixture ticket');let origin='',hostname='',closed=false,hold:Hold|null=null;
  function admitted(req:IncomingMessage){if(header(req,'x-nimmee-fixture-session')!==session)return deny();}
  const server=createServer({maxHeaderSize:4096},(req,res)=>{void(async()=>{try{
    if(req.rawHeaders.length>48||header(req,'host')!==hostname)return deny();const supplied=header(req,'origin');if(supplied!==undefined&&supplied!==origin)return deny();
    const length=header(req,'content-length');if(header(req,'transfer-encoding')!==undefined||(length!==undefined&&length!=='0'))return deny();
    if(req.method!=='GET')throw new Refused(404);const path=req.url??'',asset=assets.get(path);
    if(asset){let body=asset.body;if(path==='/'){admitted(req);body=body.replace('<meta name="nimmee-fixture-session" content="">','<meta name="nimmee-fixture-session" content="'+session+'">');}send(res,200,asset.type,body);return;}
    if(path!=='/fixture/review')throw new Refused(404);admitted(req);
    const selected=reviewSelectedMailDraft(draftStore,artifactStore,artifactSession,binding,authorize);
    const safe=parseReview({revision:selected.revision,to:selected.to,cc:selected.cc,bcc:selected.bcc,subject:selected.subject,body:selected.body,noRecipients:selected.noRecipients,attachments:selected.attachments.map(item=>({contentType:item.contentType,length:item.length,state:item.state}))});
    const body=JSON.stringify(safe);if(Buffer.byteLength(body)>RESPONSE_LIMIT)throw new Refused(503);
    const slot=hold;if(slot&&!slot.used){slot.used=true;slot.captured(Object.freeze({body,length:Buffer.byteLength(body),outcome:responseOutcome(res)}));const released=await slot.wait;if(hold===slot)hold=null;if(!released||closed)throw new Refused(503);}
    send(res,200,'application/json; charset=utf-8',body);
  }catch(error){send(res,error instanceof MailDraftReviewUnavailable?403:error instanceof Refused?error.status:503,'application/json; charset=utf-8','{"code":"unavailable"}');}})();});
  server.requestTimeout=5000;server.headersTimeout=5000;server.keepAliveTimeout=500;server.maxHeadersCount=0;
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(options.port??0,'127.0.0.1',resolve);});
  const address=server.address();if(!address||typeof address==='string'){server.close();throw new Error('Fixture unavailable');}hostname=`127.0.0.1:${address.port}`;origin=`http://${hostname}`;
  function holdNextReview(){
    if(closed||hold)throw new Error('Fixture hold unavailable');let capture!:(value:CapturedReview)=>void,finish!:(value:boolean)=>void,done=false;
    const captured=new Promise<CapturedReview>(resolve=>{capture=resolve;}),wait=new Promise<boolean>(resolve=>{finish=resolve;});
    const slot:Hold={used:false,captured:capture,wait,settle(ok){if(done)return;done=true;clearTimeout(timer);if(!slot.used&&hold===slot)hold=null;finish(ok);}};
    const timer=setTimeout(()=>slot.settle(false),10000);timer.unref();hold=slot;
    return Object.freeze({captured,release(){if(!slot.used)throw new Error('Nothing captured');slot.settle(true);}});
  }
  return {url:origin,port:address.port,session,holdNextReview,async close(){if(closed)return;closed=true;hold?.settle(false);await new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections();});}};
}
