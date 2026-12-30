import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {createWorkflowFixture,type WorkflowFixture} from './fixture.ts';
import {reviewOf,observationOf,selectionOf,MAX_UPLOAD} from './shape.ts';
const security={'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=()'};
const assets=new Map<string,{body:string;type:string}>();
for(const [route,file,type] of [
 ['/','preview.html','text/html; charset=utf-8'],['/preview.css','preview.css','text/css; charset=utf-8'],['/panel.ts','panel.ts','text/javascript; charset=utf-8'],['/shape.ts','shape.ts','text/javascript; charset=utf-8'],
 ['/packages/ui/table/workbook/view.ts','../../../packages/ui/table/workbook/view.ts','text/javascript; charset=utf-8'],['/packages/ui/table/presentation.ts','../../../packages/ui/table/presentation.ts','text/javascript; charset=utf-8']
] as const){
 const source=readFileSync(new URL(file,import.meta.url),'utf8');assets.set(route,{type,body:file.endsWith('.ts')?ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023}}).outputText:source});
}
class Refused extends Error{readonly status:number;constructor(status:number){super('Unavailable');this.status=status;}}
const refuse=(status=403):never=>{throw new Refused(status);};
function header(req:IncomingMessage,name:string){const h=req.headersDistinct[name];return h===undefined?undefined:h.length===1?h[0]:refuse(400);}
function json(res:ServerResponse,status:number,value:unknown,close=false){
 const body=JSON.stringify(value);if(close)res.shouldKeepAlive=false;
 res.writeHead(status,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(body),...(close?{'Connection':'close'}:{})}).end(body);
}
function length(value:string|undefined,max:number){if(value===undefined||!/^(?:0|[1-9][0-9]{0,6})$/u.test(value)||Number(value)>max)return refuse(400);return Number(value);}
function reviewHeaders(req:IncomingMessage){
 try{return reviewOf({requestKey:header(req,'x-reviewed-key'),length:length(header(req,'x-reviewed-length'),MAX_UPLOAD),digest:header(req,'x-reviewed-sha'),contentType:header(req,'x-reviewed-type')});}catch{return refuse(400);}
}
async function body(req:IncomingMessage,expected:number,max:number){
 if(header(req,'content-encoding')!==undefined||header(req,'transfer-encoding')!==undefined||header(req,'trailer')!==undefined||length(header(req,'content-length'),max)!==expected)return refuse(400);
 let size=0;const chunks:Buffer[]=[];
 try{for await(const part of req as AsyncIterable<Buffer>){size+=part.byteLength;if(size>expected||size>max)return refuse(400);chunks.push(part);}}catch{return refuse(400);}
 if(!req.complete||req.rawTrailers.length!==0||size!==expected)return refuse(400);
 return new Uint8Array(Buffer.concat(chunks,size));
}
async function jsonBody(req:IncomingMessage){
 if(header(req,'content-type')!=='application/json')return refuse(400);
 const bytes=await body(req,length(header(req,'content-length'),1024),1024);
 try{const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);const value:unknown=JSON.parse(text);if(JSON.stringify(value)!==text)return refuse(400);return value;}catch{return refuse(400);}
}
export async function startPreview(fixture:WorkflowFixture=createWorkflowFixture()){
 const session=randomUUID();let host='',origin='',omit=false,closed=false;
 const authorized=(req:IncomingMessage)=>{if(header(req,'x-fixture-token')!==session)refuse();};
 const server=createServer({maxHeaderSize:4096,connectionsCheckingInterval:1000},(req,res)=>{void(async()=>{
  try{
   if(req.rawHeaders.length>48)refuse(431);
   if(header(req,'host')!==host)refuse();
   const supplied=header(req,'origin');if(supplied!==undefined&&supplied!==origin||req.method==='POST'&&supplied!==origin)refuse();
   if(req.method==='GET'){
    const len=header(req,'content-length');if(len!==undefined&&len!=='0'||header(req,'transfer-encoding')!==undefined||header(req,'content-encoding')!==undefined||header(req,'trailer')!==undefined)refuse(400);
   }
   const path=req.url??'',asset=assets.get(path);
   if(req.method==='GET'&&asset){if(path==='/')authorized(req);const body=path==='/'?asset.body.replace('FIXTURE_TOKEN',session):asset.body;res.writeHead(200,{...security,'Content-Type':asset.type,'Content-Length':Buffer.byteLength(body)}).end(body);return;}
   authorized(req);
   if(path==='/fixture/commit'&&req.method==='POST'){
    if(header(req,'content-type')!=='application/octet-stream')refuse(400);
    const review=reviewHeaders(req),bytes=await body(req,review.length,MAX_UPLOAD);authorized(req);
    const response=await fixture.commit(review,bytes);
    if(omit&&response.result.status==='ready'){omit=false;res.writeHead(200,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':'0'}).end();return;}
    json(res,200,response);return;
   }
   if(path==='/fixture/reconcile'&&req.method==='GET'){json(res,200,fixture.reconcile(reviewHeaders(req)));return;}
   if(path==='/fixture/open'&&req.method==='POST'){
    const raw=await jsonBody(req);authorized(req);let marker;try{marker=observationOf(raw);}catch{return refuse(400);}
    json(res,200,fixture.open(marker));return;
   }
   if(path==='/fixture/workbook'&&req.method==='GET'){
    let key;try{key=selectionOf({selectionKey:header(req,'x-selection-key')});}catch{return refuse(400);}
    json(res,200,fixture.read(key));return;
   }
   if(path==='/fixture/retire'&&req.method==='POST'){
    const raw=await jsonBody(req);authorized(req);let key;try{key=selectionOf(raw);}catch{return refuse(400);}
    json(res,200,fixture.retire(key));return;
   }
   refuse(404);
  }catch(error){if(!res.headersSent&&!res.destroyed)json(res,error instanceof Refused?error.status:403,{code:'unavailable'},true);else res.destroy();}
 })();});
 server.maxHeadersCount=0;server.requestTimeout=18000;server.headersTimeout=5000;server.keepAliveTimeout=500;server.setTimeout(18500,s=>s.destroy());
 try{await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});}catch(error){fixture.close();throw error;}
 const address=server.address();if(!address||typeof address==='string'){server.close();fixture.close();throw Error('Unavailable');}
 host='127.0.0.1:'+address.port;origin='http://'+host;
 return {url:origin,session,fixture,omitNextCommitBody(){omit=true;},async close(){if(closed)return;closed=true;try{await new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections();});}finally{fixture.close();}}};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){const h=await startPreview();process.stdout.write('Synthetic uploaded workbook fixture: '+h.url+' (trusted session required)\n');}
