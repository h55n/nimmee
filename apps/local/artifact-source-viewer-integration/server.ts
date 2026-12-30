import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import ts from 'typescript';
import type {ArtifactIntake} from '../artifact-intake/service.ts';
import {previewSelectedArtifactText,ArtifactTextUnavailable,type ArtifactTextBinding,type ArtifactTextResolver} from '../artifact-text-preview/index.ts';
import {parseSource,token,RESPONSE_LIMIT} from './shape.ts';
const assets=new Map<string,{body:string;type:string}>();
for(const [route,name,type] of [['/','preview.html','text/html; charset=utf-8'],['/preview.css','preview.css','text/css; charset=utf-8'],['/panel.ts','panel.ts','text/javascript; charset=utf-8'],['/shape.ts','shape.ts','text/javascript; charset=utf-8']] as const){const source=readFileSync(new URL(name,import.meta.url),'utf8');assets.set(route,{type,body:name.endsWith('.ts')?ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023}}).outputText:source});}
const security={'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=(), usb=()'};
class Refused extends Error{readonly status:number;readonly code:string;constructor(status:number,code:string){super(code);this.status=status;this.code=code;}}
const denied=():never=>{throw new Refused(403,'unavailable');},invalid=():never=>{throw new Refused(422,'invalid');};
function header(req:IncomingMessage,key:string):string|undefined{const values=req.headersDistinct[key];return values===undefined?undefined:values.length===1?values[0]:invalid();}
function jsonBody(value:unknown){const body=JSON.stringify(value);if(Buffer.byteLength(body)>RESPONSE_LIMIT)throw new Refused(503,'unavailable');return body;}
function sendBody(res:ServerResponse,status:number,body:string){res.writeHead(status,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(body)}).end(body);}
function json(res:ServerResponse,status:number,value:unknown){sendBody(res,status,jsonBody(value));}
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(done=>{resolve=done;});return {promise,resolve};}
type HoldGate=Readonly<{attach(res:ServerResponse,body:string):void;cancel():void}>;
type HeldEntry=Readonly<{status:200;body:string}|{status:'cancelled'}>;
type HoldEnd='sent'|'closed'|'expired'|'cancelled'|'failed';
export async function startFixture(options:Readonly<{store:ArtifactIntake;artifactSession:object;selection:()=>ArtifactTextBinding|null;authorize:ArtifactTextResolver;closeOwned:()=>void;port?:number;session?:string}>){
  let session:string;try{session=token(options.session??randomUUID());}catch(error){options.closeOwned();throw error;}
  let hostname='',origin='',closed=false;
  let nextHold:HoldGate|null=null;const holds=new Set<HoldGate>();
  function armNextSourceResponse(){
    if(closed||nextHold||holds.size>=2)throw new Error('Synthetic response hold unavailable');
    const entered=deferred<HeldEntry>(),finished=deferred<HoldEnd>();
    let response:ServerResponse|null=null,prepared:string|null=null,timer:ReturnType<typeof setTimeout>|undefined,settled=false,released=false;
    const onFinish=()=>settle('sent'),onClose=()=>settle(response?.writableFinished?'sent':'closed'),onError=()=>settle('failed');
    function settle(outcome:HoldEnd){
      if(settled)return;settled=true;clearTimeout(timer);
      if(response){response.removeListener('finish',onFinish);response.removeListener('close',onClose);response.removeListener('error',onError);}
      if(nextHold===gate)nextHold=null;holds.delete(gate);response=null;prepared=null;
      entered.resolve({status:'cancelled'});finished.resolve(outcome);
    }
    function attach(res:ServerResponse,body:string){
      if(settled||response)throw new Error('Synthetic response hold unavailable');
      response=res;prepared=body;res.once('finish',onFinish);res.once('close',onClose);res.once('error',onError);
      timer=setTimeout(()=>{settle('expired');if(!res.destroyed)res.destroy();},5000);
      if(res.destroyed){settle('closed');return;}
      entered.resolve(Object.freeze({status:200,body}));
    }
    function release(){
      if(settled||released||!response||prepared===null)throw new Error('Synthetic response hold not active');
      released=true;const res=response,body=prepared;
      if(res.destroyed){settle('closed');return;}
      try{sendBody(res,200,body);}catch(error){settle('failed');if(!res.destroyed)res.destroy();throw error;}
    }
    function cancel(){const res=response;settle('cancelled');if(res&&!res.destroyed&&!res.writableEnded)res.destroy();}
    const gate:HoldGate={attach,cancel};nextHold=gate;holds.add(gate);
    return Object.freeze({entered:entered.promise,release,finished:finished.promise});
  }
  function sessionOnly(req:IncomingMessage){if(header(req,'x-nimmee-fixture-session')!==session)return denied();}
  const server=createServer({maxHeaderSize:4096},async(req,res)=>{try{
    if(req.rawHeaders.length>48||header(req,'host')!==hostname)return denied();
    if(header(req,'content-encoding')!==undefined||header(req,'trailer')!==undefined)return denied();
    if(req.method==='GET'){
      const length=header(req,'content-length');
      if(header(req,'transfer-encoding')!==undefined||(length!==undefined&&length!=='0'))return denied();
      for await(const _chunk of req)return denied();
      if(!req.complete||req.rawTrailers.length!==0)return denied();
    }
    const supplied=header(req,'origin');if(supplied!==undefined&&supplied!==origin)return denied();
    const path=req.url??'',asset=assets.get(path);if(req.method==='GET'&&asset){let content=asset.body;if(path==='/'){sessionOnly(req);content=content.replace('<meta name="nimmee-fixture-session" content="">','<meta name="nimmee-fixture-session" content="'+session+'">');}res.writeHead(200,{...security,'Content-Type':asset.type,'Content-Length':Buffer.byteLength(content)}).end(content);return;}
    if(path==='/fixture/source'&&req.method==='GET'){
      sessionOnly(req);const hold=nextHold;nextHold=null;
      try{
        const selected=options.selection();if(!selected)return denied();
        const source=parseSource(previewSelectedArtifactText(options.store,options.artifactSession,selected,options.authorize)),body=jsonBody(source);
        if(hold){hold.attach(res,body);return;}
        sendBody(res,200,body);return;
      }catch(error){hold?.cancel();throw error;}
    }
    throw new Refused(404,'unavailable');
  }catch(error){const result=error instanceof Refused?{status:error.status,code:error.code}:error instanceof ArtifactTextUnavailable?{status:403,code:'unavailable'}:{status:503,code:'unavailable'};if(!res.headersSent&&!res.destroyed)json(res,result.status,{code:result.code});}});
  server.requestTimeout=5000;server.headersTimeout=5000;server.keepAliveTimeout=500;server.maxHeadersCount=0;
  try{await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(options.port??0,'127.0.0.1',resolve);});}catch(error){options.closeOwned();throw error;}
  const address=server.address();if(!address||typeof address==='string'){server.close();options.closeOwned();throw new Error('Fixture unavailable');}hostname=`127.0.0.1:${address.port}`;origin=`http://${hostname}`;
  return {url:origin,port:address.port,session,armNextSourceResponse,async close(){if(closed)return;closed=true;for(const hold of [...holds])hold.cancel();try{await new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections();});}finally{options.closeOwned();}}};
}
