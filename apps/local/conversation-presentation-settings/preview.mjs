import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {createSettingsFixture} from './fixture.ts';
const staticFiles=new Map();
for(const [route,file,type] of [['/','preview.html','text/html; charset=utf-8'],['/preview.css','preview.css','text/css; charset=utf-8'],['/client.ts','client.ts','text/javascript; charset=utf-8'],['/view.ts','view.ts','text/javascript; charset=utf-8']]){
  const source=readFileSync(new URL('../../../packages/ui/conversation-presentation-settings/'+file,import.meta.url),'utf8');
  staticFiles.set(route,{type,body:file.endsWith('.ts')?ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023}}).outputText:source});
}
const security={'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'};
const refuse=(res,code=404)=>res.writeHead(code,security).end();
function json(res,value){const body=JSON.stringify(value);res.writeHead(200,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':Buffer.byteLength(body)}).end(body);}
async function requestBody(req){
  const length=req.headers['content-length'];if(typeof length!=='string'||!/^[1-9][0-9]{0,3}$/.test(length)||Number(length)>2048||req.headers['transfer-encoding']!==undefined)throw new Error('Invalid fixture body');
  const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>2048||size>Number(length))throw new Error('Invalid fixture body');chunks.push(chunk);}if(size!==Number(length))throw new Error('Invalid fixture body');
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size)));
}
export async function startPreview(){
  const fixture=createSettingsFixture(),token=randomUUID();let server,host='',origin='',omitBody=false;
  try{
    fixture.seedKnownRead();
    server=createServer((req,res)=>{void(async()=>{
      if(req.headers.host!==host||req.headers.origin!==undefined&&req.headers.origin!==origin)return refuse(res);
      if(req.method==='GET'){
        if(req.url==='/state'){if(req.headers['x-fixture-token']!==token)return refuse(res);return json(res,fixture.read());}
        const file=staticFiles.get(req.url);if(!file)return refuse(res);const body=req.url==='/'?file.body.replace('FIXTURE_TOKEN',token):file.body;
        return res.writeHead(200,{...security,'Content-Type':file.type,'Content-Length':Buffer.byteLength(body)}).end(body);
      }
      if(req.method!=='POST'||req.url!=='/action'||req.headers.origin!==origin||req.headers['x-fixture-token']!==token||req.headers['content-type']!=='application/json')return refuse(res);
      let body;try{body=await requestBody(req);}catch{return refuse(res,400);}
      const result=fixture.apply(body);
      if(omitBody){omitBody=false;if(result.outcome==='confirmed')return res.writeHead(200,{...security,'Content-Type':'application/json; charset=utf-8','Content-Length':'0'}).end();}
      return json(res,result);
    })().catch(()=>{if(!res.headersSent&&!res.destroyed)refuse(res,500);else res.destroy();});});
    server.requestTimeout=5000;server.headersTimeout=5000;
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});host=`127.0.0.1:${server.address().port}`;origin=`http://${host}`;
    return {url:origin+'/',counts:()=>fixture.counts(),reopen:()=>fixture.reopen(),nativeRead:()=>fixture.nativeRead(),setAccessible:v=>{fixture.state.accessible=v;},newVisibleActivity(){fixture.state.highestVisible='20';},
      otherEdit(){const s=fixture.bound.read();if(s.status!=='current')throw new Error('Synthetic view unavailable');return fixture.bound.apply({kind:'preferences',key:'fixture-competing-edit',epoch:s.epoch,visibilityRevision:s.visibilityRevision,expected:s.preferencesRevision,patch:{archived:true}});},
      omitNextActionBody(){omitBody=true;},close:()=>new Promise((resolve,reject)=>{server.close(error=>{try{fixture.close();}catch(e){reject(e);return;}error?reject(error):resolve();});server.closeAllConnections();})};
  }catch(error){server?.close();fixture.close();throw error;}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){const preview=await startPreview();process.stdout.write(`Synthetic conversation presentation settings: ${preview.url}\n`);}
