import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import ts from 'typescript';
import {createProviderCandidateReview} from './index.ts';
const asset=(path)=>readFileSync(new URL(path,import.meta.url),'utf8');
const js=(path)=>ts.transpileModule(asset(path),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
function one(req,name,value){return req.rawHeaders.filter((item,i)=>i%2===0&&item.toLowerCase()===name).length===1&&req.headers[name]===value;}
export async function startFixture(){
  if(process.platform!=='linux')throw new Error('Linux native fixture required.');
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'nimmee-provider-candidate-browser-'));
  const a=join(dir,'first'),b=join(dir,'second');mkdirSync(a);mkdirSync(b);
  const marker=join(dir,'executed');const codex=join(a,'codex');
  writeFileSync(codex,'#!/bin/sh\n: > '+JSON.stringify(marker)+'\n',{mode:0o700});chmodSync(codex,0o700);
  mkdirSync(join(b,'claude'));
  const selected={scope:'synthetic-browser-selection',revision:1,context:{host:'private-synthetic-candidate-host',consent:true,roots:[a,b]},selection:{providers:['codex','claude','gemini'],custom:{gemini:join(b,'absent-custom')}}};
  let current=selected,checks=0,origin='',host='';const token=randomUUID();
  const review=createProviderCandidateReview(selected,()=>current);
  const assets=new Map([
    ['/', ['text/html; charset=utf-8',asset('./fixture.html')]],
    ['/fixture.css',['text/css; charset=utf-8',asset('./fixture.css')]],
    ['/client.mjs',['text/javascript; charset=utf-8',asset('./client.mjs')]],
    ['/model.ts',['text/javascript; charset=utf-8',js('../../../packages/ui/provider-candidate-review/model.ts')]],
    ['/view.ts',['text/javascript; charset=utf-8',js('../../../packages/ui/provider-candidate-review/view.ts')]],
  ]);
  function send(res,status,type,body){
    if(res.destroyed||res.writableEnded)return;
    res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",'Referrer-Policy':'no-referrer'});res.end(body);
  }
  function rejected(res,status=404){send(res,status,'application/json; charset=utf-8','{"kind":"unavailable"}');}
  async function handle(req,res){
    if(req.rawHeaders.length>64||!one(req,'host',host)||!one(req,'x-nimmee-fixture-session',token)){rejected(res);return;}
    if(req.method==='GET'&&assets.has(req.url)){const [type,body]=assets.get(req.url);send(res,200,type,body);return;}
    if(req.method!=='POST'||req.url!=='/fixture/check'){rejected(res);return;}
    if(!one(req,'origin',origin)||!one(req,'content-type','application/json')||!one(req,'content-length','2')||req.headers['transfer-encoding']!==undefined){rejected(res,400);return;}
    let body=Buffer.alloc(0);
    for await(const part of req){const bytes=Buffer.isBuffer(part)?part:Buffer.from(part);if(body.length+bytes.length>2){rejected(res,400);return;}body=Buffer.concat([body,bytes]);}
    if(req.aborted||!req.complete||res.destroyed||body.toString('utf8')!=='{}'){rejected(res,400);return;}
    checks++;const result=review.inspect();send(res,200,'application/json; charset=utf-8',JSON.stringify(result));
  }
  const server=createServer((req,res)=>{void handle(req,res).catch(()=>rejected(res,400));});
  server.requestTimeout=5000;server.headersTimeout=5000;server.keepAliveTimeout=1000;server.maxHeadersCount=0;
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const address=server.address();if(!address||typeof address==='string'){server.close();throw new Error('Fixture address unavailable.');}
  host='127.0.0.1:'+address.port;origin='http://'+host;
  return {url:origin,token,checks:()=>checks,markerExists:()=>existsSync(marker),hasPrivate:(text)=>[dir,selected.scope,selected.context.host].some(v=>text.includes(v)),setCodexExecutable(value){chmodSync(codex,value?0o700:0o600);},revoke(){current={...selected,revision:2,context:{...selected.context,consent:false}};},close(){return new Promise((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections();});}};
}
