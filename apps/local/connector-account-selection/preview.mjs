import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {createSelectionFixture} from './fixture.ts';
const staticFiles=new Map();
for(const [route,file,type] of [['/','preview.html','text/html; charset=utf-8'],['/preview.css','preview.css','text/css; charset=utf-8'],['/client.ts','client.ts','text/javascript; charset=utf-8'],['/view.ts','view.ts','text/javascript; charset=utf-8']]){
  const source=readFileSync(new URL('../../../packages/ui/connector-account-selection/'+file,import.meta.url),'utf8');
  staticFiles.set(route,{type,body:file.endsWith('.ts')?ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023}}).outputText:source});
}
const security={'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Connection':'close'};
const refuse=(res,code=404)=>res.writeHead(code,security).end();
function header(req,name){const values=req.headersDistinct[name];if(values===undefined)return undefined;if(values.length!==1)throw new Error('Invalid fixture header');return values[0];}
function json(res,value){const body=JSON.stringify(value);res.writeHead(200,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(body)}).end(body);}
async function requestBody(req,length){
  if(typeof length!=='string'||!/^[1-9][0-9]{0,3}(?![\s\S])/u.test(length)||Number(length)>2048)throw new Error('Invalid fixture body');
  const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>2048||size>Number(length))throw new Error('Invalid fixture body');chunks.push(chunk);}
  if(!req.complete||req.rawTrailers.length!==0||size!==Number(length))throw new Error('Invalid fixture body');
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks,size)),parsed=JSON.parse(text);if(JSON.stringify(parsed)!==text)throw new Error('Invalid fixture body');return parsed;
}
export async function startPreview(){
  const fixture=createSelectionFixture(),token=randomUUID(),seen=new WeakSet(),rejected=new WeakSet();let server,host='',origin='',omitChoiceBody=false;
  const invalidFrame=(req,res,code=400)=>{rejected.add(req.socket);return refuse(res,code)};
  try{
    server=createServer({maxHeaderSize:4096,connectionsCheckingInterval:1000},(req,res)=>{void (async()=>{
      if(seen.has(req.socket)||rejected.has(req.socket))return invalidFrame(req,res);
      seen.add(req.socket);
      if(req.rawHeaders.length>48)return invalidFrame(req,res,431);
      let suppliedHost,suppliedOrigin,suppliedToken,contentType,length;
      try{
        suppliedHost=header(req,'host');suppliedOrigin=header(req,'origin');suppliedToken=header(req,'x-fixture-token');contentType=header(req,'content-type');length=header(req,'content-length');
        if(header(req,'transfer-encoding')!==undefined||header(req,'content-encoding')!==undefined||header(req,'trailer')!==undefined)return invalidFrame(req,res);
      }catch{return invalidFrame(req,res);}
      if(suppliedHost!==host||suppliedOrigin!==undefined&&suppliedOrigin!==origin)return refuse(res);
      if(req.method==='GET'){
        if(length!==undefined&&length!=='0')return invalidFrame(req,res);
        try{for await(const chunk of req){if(chunk.length!==0)return invalidFrame(req,res);}}catch{return invalidFrame(req,res);}
        if(!req.complete||req.rawTrailers.length!==0||rejected.has(req.socket))return invalidFrame(req,res);
        if(req.url==='/state'){
          if(suppliedToken!==token)return refuse(res);
          return json(res,fixture.read());
        }
        const file=staticFiles.get(req.url);if(!file)return refuse(res);
        const body=req.url==='/'?file.body.replace('FIXTURE_TOKEN',token):file.body;
        return res.writeHead(200,{...security,'Content-Type':file.type,'Content-Length':Buffer.byteLength(body)}).end(body);
      }
      if(req.method!=='POST'||suppliedOrigin!==origin||suppliedToken!==token||contentType!=='application/json'||!['/refresh','/choose'].includes(req.url))return refuse(res);
      let body;try{body=await requestBody(req,length);}catch{return invalidFrame(req,res);}
      if(rejected.has(req.socket))return invalidFrame(req,res);
      const result=req.url==='/choose'?fixture.select(body):fixture.refresh(body);
      if(req.url==='/choose'&&omitChoiceBody){
        omitChoiceBody=false;
        if(result.outcome==='confirmed')return res.writeHead(200,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':'0'}).end();
      }
      return json(res,result);
    })().catch(()=>{if(!res.headersSent&&!res.destroyed)refuse(res,500);else res.destroy();});});
    server.requestTimeout=5000;server.headersTimeout=5000;server.keepAliveTimeout=500;server.maxHeadersCount=0;
    server.on('checkContinue',(req,res)=>invalidFrame(req,res,417));server.on('checkExpectation',(req,res)=>invalidFrame(req,res,417));
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    host=`127.0.0.1:${server.address().port}`;origin=`http://${host}`;
    return {url:origin+'/',setReply:v=>fixture.setReply(v),reopen:()=>fixture.reopen(),counts:()=>fixture.counts(),omitNextChoiceBody(){omitChoiceBody=true;},close:()=>new Promise((resolve,reject)=>{server.close(error=>{try{fixture.close();}catch(e){reject(e);return;}error?reject(error):resolve();});server.closeAllConnections();})};
  }catch(error){server?.close();fixture.close();throw error;}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){const preview=await startPreview();process.stdout.write(`Synthetic connector account choice: ${preview.url}\n`);}
