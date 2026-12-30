import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {createFixture,Refused,type Fixture} from './fixture.ts';
import {parseSelection,parsePrepare} from './shape.ts';
const security={'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=()'};
const assets=new Map<string,{body:string;type:string}>();
for(const [route,file,type] of [['/','preview.html','text/html; charset=utf-8'],['/preview.css','preview.css','text/css; charset=utf-8'],['/panel.ts','panel.ts','text/javascript; charset=utf-8'],['/shape.ts','shape.ts','text/javascript; charset=utf-8']] as const){
  const source=readFileSync(new URL(file,import.meta.url),'utf8');assets.set(route,{type,body:file.endsWith('.ts')?ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023}}).outputText:source});
}
const refuse=(status=403,code='unavailable'):never=>{throw new Refused(status,code);};
function header(req:IncomingMessage,k:string){const values=req.headersDistinct[k];return values===undefined?undefined:values.length===1?values[0]:refuse(400,'invalid');}
function json(res:ServerResponse,status:number,value:unknown,close=false){const body=JSON.stringify(value);if(close)res.shouldKeepAlive=false;res.writeHead(status,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(body),...(close?{'Connection':'close'}:{})}).end(body);}
async function readBody(req:IncomingMessage){
  const length=header(req,'content-length');if(header(req,'content-type')!=='application/json'||header(req,'content-encoding')!==undefined||header(req,'transfer-encoding')!==undefined||typeof length!=='string'||!/^[1-9][0-9]{0,3}$/u.test(length)||Number(length)>2048)return refuse(400,'invalid');
  let size=0;const chunks:Buffer[]=[];for await(const chunk of req as AsyncIterable<Buffer>){size+=chunk.length;if(size>2048||size>Number(length))return refuse(400,'invalid');chunks.push(chunk);}
  if(!req.complete||size!==Number(length))return refuse(400,'invalid');try{const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks));const value:unknown=JSON.parse(text);if(JSON.stringify(value)!==text)return refuse(400,'invalid');return value;}catch{return refuse(400,'invalid');}
}
export async function startPreview(fixture:Fixture=createFixture()){
  const session=randomUUID();let origin='',host='',omit=false,closed=false;
  const authorized=(req:IncomingMessage)=>{if(header(req,'x-nimmee-fixture-session')!==session)refuse();};
  const server=createServer({maxHeaderSize:4096,connectionsCheckingInterval:1000},(req,res)=>{void(async()=>{try{
    if(req.rawHeaders.length>48)refuse(431);if(header(req,'host')!==host)refuse();const supplied=header(req,'origin');if(supplied!==undefined&&supplied!==origin||req.method==='POST'&&supplied!==origin)refuse();
    if(req.method==='GET'){
      const length=header(req,'content-length');
      if(length!==undefined&&length!=='0'||header(req,'transfer-encoding')!==undefined||header(req,'content-encoding')!==undefined)refuse(400,'invalid');
    }
    const path=req.url??'',asset=assets.get(path);
    if(req.method==='GET'&&asset){if(path==='/')authorized(req);const body=path==='/'?asset.body.replace('FIXTURE_SESSION',session):asset.body;res.writeHead(200,{...security,'Content-Type':asset.type,'Content-Length':Buffer.byteLength(body)}).end(body);return;}
    authorized(req);
    if(path==='/fixture/state'&&req.method==='GET'){json(res,200,fixture.read());return;}
    if(req.method==='POST'&&['/fixture/prepare','/fixture/cancel','/fixture/apply'].includes(path)){
      const raw=await readBody(req);authorized(req);
      if(path==='/fixture/prepare'){let command;try{command=parsePrepare(raw);}catch{return refuse(400,'invalid');}json(res,200,fixture.prepare(command));return;}
      let selected;try{selected=parseSelection(raw);}catch{return refuse(400,'invalid');}
      if(path==='/fixture/cancel'){json(res,200,fixture.cancel(selected.plan));return;}
      const result=fixture.apply(selected.plan);
      if(omit){omit=false;res.writeHead(200,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':'0'}).end();return;}
      json(res,200,result);return;
    }
    refuse(404);
  }catch(error){if(!res.headersSent&&!res.destroyed){const status=error instanceof Refused?error.status:503,code=error instanceof Refused?error.code:'unavailable';json(res,status,{code},true);}else res.destroy();}})();});
  server.requestTimeout=5000;server.headersTimeout=5000;server.keepAliveTimeout=500;server.maxHeadersCount=24;server.setTimeout(5500,socket=>socket.destroy());
  try{await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});}catch(error){fixture.close();throw error;}
  const a=server.address();if(!a||typeof a==='string'){server.close();fixture.close();throw new Error('Unavailable');}host='127.0.0.1:'+a.port;origin='http://'+host;
  return {url:origin,session,fixture,omitNextApplyBody(){omit=true;},async close(){if(closed)return;closed=true;try{await new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections();});}finally{fixture.close();}}};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){const preview=await startPreview();process.stdout.write('Synthetic profile copy fixture: '+preview.url+' (trusted browser session required)\n');}
