import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {createSelectedNoteFixture} from './fixture.ts';
const staticFiles=new Map();
for(const [route,file,type] of [['/','preview.html','text/html; charset=utf-8'],['/preview.css','preview.css','text/css; charset=utf-8'],['/client.ts','client.ts','text/javascript; charset=utf-8'],['/view.ts','view.ts','text/javascript; charset=utf-8']]){
 const source=readFileSync(new URL('../../../packages/ui/selected-note-workflow/'+file,import.meta.url),'utf8');staticFiles.set(route,{type,body:file.endsWith('.ts')?ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023}}).outputText:source});
}
const security={'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const refuse=(res,code=404)=>res.writeHead(code,security).end();
function json(res,value){const body=JSON.stringify(value);res.writeHead(200,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(body)}).end(body);}
function one(req,name){const values=req.headersDistinct[name];return Array.isArray(values)&&values.length===1?values[0]:undefined;}
async function requestBody(req){
 const length=one(req,'content-length');if(typeof length!=='string'||!/^[1-9][0-9]{0,3}(?![\s\S])/.test(length)||Number(length)>2048||req.headers['transfer-encoding']!==undefined)throw new Error('Invalid fixture body');
 const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>2048||size>Number(length))throw new Error('Invalid fixture body');chunks.push(chunk);}if(size!==Number(length))throw new Error('Invalid fixture body');return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size)));
}
export async function startPreview(){
 const fixture=createSelectedNoteFixture(),token=randomUUID();let server,host='',origin='',omitBody=false;
 try{
  server=createServer((req,res)=>{void(async()=>{
   if(one(req,'host')!==host||req.headers.origin!==undefined&&one(req,'origin')!==origin)return refuse(res);
   if(req.method==='GET'){
    if(req.url==='/review'){if(one(req,'x-fixture-token')!==token)return refuse(res);return json(res,fixture.readReview());}
    const file=staticFiles.get(req.url);if(!file)return refuse(res);const body=req.url==='/'?file.body.replace('FIXTURE_TOKEN',token):file.body;return res.writeHead(200,{...security,'Content-Type':file.type,'Content-Length':Buffer.byteLength(body)}).end(body);
   }
   if(req.method!=='POST'||req.url!=='/store'||one(req,'origin')!==origin||one(req,'x-fixture-token')!==token||one(req,'content-type')!=='application/json')return refuse(res);
   let body;try{body=await requestBody(req);}catch{return refuse(res,400);}
   if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).length!==1||!Object.hasOwn(body,'viewKey'))return refuse(res,400);
   const result=await fixture.store(body.viewKey);
   if(omitBody){omitBody=false;if(result.status==='ready')return res.writeHead(200,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':'0'}).end();}
   return json(res,result);
  })().catch(()=>{if(!res.headersSent&&!res.destroyed)refuse(res,500);else res.destroy();});});
  server.requestTimeout=5000;server.headersTimeout=5000;await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});host=`127.0.0.1:${server.address().port}`;origin=`http://${host}`;
  return {url:origin+'/',counts:()=>fixture.counts(),rows:()=>fixture.rows(),setApproved:v=>fixture.setApproved(v),setText:(v,change)=>fixture.setText(v,change),approveFreshSelection:()=>fixture.approveFreshSelection(),reopen:()=>fixture.reopen(),omitNextBody(){omitBody=true;},close:()=>new Promise((resolve,reject)=>{server.close(error=>{try{fixture.close();}catch(e){reject(e);return;}error?reject(error):resolve();});server.closeAllConnections();})};
 }catch(error){server?.close();fixture.close();throw error;}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){const preview=await startPreview();process.stdout.write(`Synthetic selected note workflow: ${preview.url}\n`);}
