import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {MAX_ARTIFACT_BYTES} from '../artifact-intake/service.ts';
import {createFileIntakeFixture} from './fixture.ts';
const staticFiles=new Map();
for(const [route,file,type] of [['/','preview.html','text/html; charset=utf-8'],['/preview.css','preview.css','text/css; charset=utf-8'],['/client.ts','client.ts','text/javascript; charset=utf-8'],['/view.ts','view.ts','text/javascript; charset=utf-8']]){
 const source=readFileSync(new URL('../../../packages/ui/selected-file-intake/'+file,import.meta.url),'utf8');staticFiles.set(route,{type,body:file.endsWith('.ts')?ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023}}).outputText:source});
}
const security={'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const refuse=(res,code=404)=>res.writeHead(code,security).end();
function json(res,value){const body=JSON.stringify(value);res.writeHead(200,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(body)}).end(body);}
function one(req,name){const values=req.headersDistinct[name];return Array.isArray(values)&&values.length===1?values[0]:undefined;}
function length(value){if(typeof value!=='string'||!/^(?:0|[1-9][0-9]{0,6})(?![\s\S])/.test(value)||Number(value)>MAX_ARTIFACT_BYTES)throw new Error('Invalid fixture length');return Number(value);}
async function requestBody(req,expected){
 if(req.headers['transfer-encoding']!==undefined||length(one(req,'content-length'))!==expected)throw new Error('Invalid fixture body');
 const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>expected||size>MAX_ARTIFACT_BYTES)throw new Error('Invalid fixture body');chunks.push(chunk);}if(size!==expected)throw new Error('Invalid fixture body');return new Uint8Array(Buffer.concat(chunks,size));
}
export async function startPreview(){
 const fixture=createFileIntakeFixture(),token=randomUUID();let server,host='',origin='',omitBody=false;
 try{
  server=createServer((req,res)=>{void(async()=>{
   if(one(req,'host')!==host||req.headers.origin!==undefined&&one(req,'origin')!==origin)return refuse(res);
   if(req.method==='GET'){
    const file=staticFiles.get(req.url);if(!file)return refuse(res);const body=req.url==='/'?file.body.replace('FIXTURE_TOKEN',token):file.body;return res.writeHead(200,{...security,'Content-Type':file.type,'Content-Length':Buffer.byteLength(body)}).end(body);
   }
   if(req.method!=='POST'||req.url!=='/commit'||one(req,'origin')!==origin||one(req,'x-fixture-token')!==token||one(req,'content-type')!=='application/octet-stream')return refuse(res);
   let review,bytes;try{
    const expected=length(one(req,'x-reviewed-length')),requestKey=one(req,'x-reviewed-key'),digest=one(req,'x-reviewed-sha'),contentType=one(req,'x-reviewed-type');
    if(typeof requestKey!=='string'||typeof digest!=='string'||typeof contentType!=='string')throw new Error('Invalid fixture review');
    review={requestKey,length:expected,digest,contentType};bytes=await requestBody(req,expected);
   }catch{return refuse(res,400);}
   const result=await fixture.commit(review,bytes);
   if(omitBody){omitBody=false;if(result.status==='ready')return res.writeHead(200,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':'0'}).end();}
   return json(res,result);
  })().catch(()=>{if(!res.headersSent&&!res.destroyed)refuse(res,500);else res.destroy();});});
  server.requestTimeout=5000;server.headersTimeout=5000;await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});host=`127.0.0.1:${server.address().port}`;origin=`http://${host}`;
  return {url:origin+'/',counts:()=>fixture.counts(),rows:()=>fixture.rows(),reopen:()=>fixture.reopen(),setAllowed:v=>{const a=fixture.authority;if(a)fixture.setAuthority({...a,read:v,write:v});},omitNextBody(){omitBody=true;},close:()=>new Promise((resolve,reject)=>{server.close(error=>{try{fixture.close();}catch(e){reject(e);return;}error?reject(error):resolve();});server.closeAllConnections();})};
 }catch(error){server?.close();fixture.close();throw error;}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){const preview=await startPreview();process.stdout.write(`Synthetic selected file intake: ${preview.url}\n`);}
