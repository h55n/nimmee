import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {syntheticReadFixture} from './fixture-data.ts';
const asset=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const js=path=>ts.transpileModule(asset(path),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
function one(req,name,value){return req.rawHeaders.filter((item,i)=>i%2===0&&item.toLowerCase()===name).length===1&&req.headers[name]===value;}
export async function startFixture(manualUnread){
  if(typeof manualUnread!=='boolean')throw new Error('Invalid synthetic fixture.');
  const f=syntheticReadFixture();
  if(manualUnread)f.service.execute(f.scope,{kind:'manual-unread',conversationId:f.selected.conversationId,epoch:f.selected.epoch,visibilityRevision:f.selected.visibilityRevision,key:'synthetic-browser-manual',expected:'0',unread:true});
  let review=f.marker(),refreshes=0,marks=0,missing=false,origin='',host='';const token=randomUUID();
  const files=new Map([
    ['/', ['text/html; charset=utf-8',asset('./fixture.html')]],
    ['/fixture.css',['text/css; charset=utf-8',asset('./fixture.css')]],
    ['/client.mjs',['text/javascript; charset=utf-8',asset('./client.mjs')]],
    ['/model.ts',['text/javascript; charset=utf-8',js('../../../packages/ui/conversation-read-marker/model.ts')]],
    ['/view.ts',['text/javascript; charset=utf-8',js('../../../packages/ui/conversation-read-marker/view.ts')]],
  ]);
  function send(res,status,type,body){if(res.destroyed||res.writableEnded)return;res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",'Referrer-Policy':'no-referrer'});res.end(body);}
  function reject(res,status=404){send(res,status,'application/json; charset=utf-8','{"kind":"unavailable"}');}
  async function handle(req,res){
    if(req.rawHeaders.length>64||!one(req,'host',host)||!one(req,'x-nimmee-fixture-session',token)){reject(res);return;}
    if(req.method==='GET'&&files.has(req.url)){const [type,body]=files.get(req.url);send(res,200,type,body);return;}
    if(req.method!=='POST'||(req.url!=='/fixture/refresh'&&req.url!=='/fixture/mark')){reject(res);return;}
    if(!one(req,'origin',origin)||!one(req,'content-type','application/json')||!one(req,'content-length','2')||req.headers['transfer-encoding']!==undefined){reject(res,400);return;}
    let body=Buffer.alloc(0);
    for await(const part of req){const bytes=Buffer.isBuffer(part)?part:Buffer.from(part);if(body.length+bytes.length>2){reject(res,400);return;}body=Buffer.concat([body,bytes]);}
    if(req.aborted||!req.complete||res.destroyed||body.toString('utf8')!=='{}'){reject(res,400);return;}
    if(req.url==='/fixture/refresh'){refreshes++;send(res,200,'application/json; charset=utf-8',JSON.stringify(review.refresh()));return;}
    marks++;const result=review.mark();const lose=missing;missing=false;
    send(res,200,'application/json; charset=utf-8',lose&&result.kind==='marked'?'':JSON.stringify(result));
  }
  const server=createServer((req,res)=>{void handle(req,res).catch(()=>reject(res,400));});
  server.requestTimeout=5000;server.headersTimeout=5000;server.keepAliveTimeout=1000;server.maxHeadersCount=0;
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const address=server.address();if(!address||typeof address==='string'){server.close();f.close();throw new Error('Fixture address unavailable.');}
  host='127.0.0.1:'+address.port;origin='http://'+host;
  return {url:origin,token,hasPrivate:f.hasPrivate,counts:()=>({refreshes,marks,receipts:f.receiptCount()}),read:()=>f.service.get(f.scope,f.selected.conversationId),other:()=>f.service.get(f.other,f.selected.conversationId),selectedThrough:f.selected.through,highestVisible:f.state.highestVisible,
    loseNextMark(){missing=true;},revoke(){f.state.hostRecordable=false;},reopen(){f.reopen();review=f.marker();},
    close(){return new Promise((resolve,reject)=>{server.close(error=>{try{f.close();if(error)reject(error);else resolve();}catch(e){reject(e);}});server.closeAllConnections();});}};
}
