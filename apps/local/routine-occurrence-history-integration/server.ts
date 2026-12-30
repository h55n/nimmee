import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { performance } from 'node:perf_hooks';
import type { History } from '../routine-scheduler/index.ts';
import { seedHistory } from './fixture.ts';

const header='x-nimmee-fixture-session',token=/^[a-f0-9]{64}$/,pageSize=2,maxHandles=64,ttl=30_000;
const assets=[['/','index.html','text/html; charset=utf-8'],['/panel.mjs','panel.mjs','text/javascript; charset=utf-8'],
  ['/panel.css','panel.css','text/css; charset=utf-8']] as const;
const opaque=()=>randomBytes(32).toString('hex');
function project(h:History) {
  return h.kind==='skipped'?{kind:h.kind,revision:h.revision,firstDueAt:h.firstDueAt,throughAt:h.throughAt,recordedAt:h.recordedAt}:
    {kind:h.kind,revision:h.revision,dueAt:h.dueAt,recordedAt:h.recordedAt};
}
type Handle={kind:'page'|'detail';cursor:number;expires:number};
export async function startHistoryFixture(fixture:ReturnType<typeof seedHistory>,monotone=()=>performance.now()) {
  const files=new Map(await Promise.all(assets.map(async ([path,file,type])=>[path,{type,text:await readFile(new URL(file,import.meta.url),'utf8')}] as const)));
  const handles=new Map<string,Handle>();
  const session=opaque();
  let admitted=true,host='',last=-Infinity,closing:Promise<void>|undefined;
  function now(){const t=monotone();if(!Number.isFinite(t)||t<0||t<last){handles.clear();throw Error('unavailable');}last=t;return t;}
  function valid(req:IncomingMessage){return admitted&&fixture.allowed()&&req.headersDistinct.host?.length===1&&req.headers.host===host&&
    req.headersDistinct[header]?.length===1&&req.headers[header]===session;}
  const send=(res:ServerResponse,status:number,type:string,body:string)=>{res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none';script-src 'self';style-src 'self';connect-src 'self';object-src 'none';base-uri 'none';frame-ancestors 'none'",
    'Referrer-Policy':'no-referrer'});res.end(body);};
  const json=(res:ServerResponse,status:number,obj:unknown)=>send(res,status,'application/json; charset=utf-8',JSON.stringify(obj));
  const deny=(req:IncomingMessage,res:ServerResponse)=>{res.setHeader('Connection','close');req.resume();json(res,404,{kind:'unavailable'});};
  function issue(kind:Handle['kind'],cursor:number,expires:number){
    if(handles.size>=maxHandles)throw Error('unavailable');
    const value=opaque();if(handles.has(value))throw Error('unavailable');handles.set(value,{kind,cursor,expires});return value;
  }
  const server=createServer({headersTimeout:5000,requestTimeout:5000,keepAliveTimeout:500},(req,res)=>{
    try {
      if(!valid(req)||req.method!=='GET'||Object.hasOwn(req.headersDistinct,'transfer-encoding')||
        (Object.hasOwn(req.headersDistinct,'content-length')&&(req.headersDistinct['content-length']?.length!==1||req.headers['content-length']!=='0'))||
        (Object.hasOwn(req.headersDistinct,'origin')&&(req.headersDistinct.origin?.length!==1||req.headers.origin!=='http://'+host)))return deny(req,res);
      const file=files.get(req.url as '/'|'/panel.mjs'|'/panel.css');
      if(file)return send(res,200,file.type,file.text);
      const t=now();for(const [k,v] of handles)if(v.expires<=t)handles.delete(k);
      const initial=req.url==='/fixture/history';
      const match=/^\/fixture\/(history|occurrence)\/([a-f0-9]{64})$/.exec(req.url??'');
      if(!initial&&!match)return deny(req,res);
      let cursor=0,expiry=t+ttl;
      if(initial)handles.clear();
      else {
        const raw=match![2],record=token.test(raw)?handles.get(raw):undefined;
        if(!record||record.kind!==(match![1]==='history'?'page':'detail'))return deny(req,res);
        cursor=record.cursor;expiry=record.expires;handles.delete(raw);
      }
      if(now()>=expiry||!valid(req))return deny(req,res);
      if(initial||match![1]==='history'){
        const entries=fixture.service.history(fixture.owner,fixture.routine,cursor,pageSize+1);
        if(now()>=expiry||!valid(req))return deny(req,res);
        // Retire previous page detail handles rather than carrying stale selections.
        handles.clear();
        const shown=entries.slice(0,pageSize);
        const rows=shown.map(item=>({...project(item),handle:issue('detail',item.cursor,expiry)}));
        const next=entries.length>pageSize?issue('page',shown[shown.length-1].cursor,expiry):null;
        if(!valid(req))return deny(req,res);
        return json(res,200,{kind:'page',rows,next});
      }
      const result=fixture.service.inspectOccurrence(fixture.owner,fixture.routine,cursor);
      if(now()>=expiry||!valid(req))return deny(req,res);
      return json(res,200,{kind:'detail',occurrence:project(result.occurrence),schedule:result.schedule});
    }catch{handles.clear();if(!res.headersSent&&!res.destroyed)deny(req,res);}
  });
  server.setTimeout(5000,s=>s.destroy());server.maxHeadersCount=24;
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.off('error',reject);resolve();});});
  const address=server.address();if(!address||typeof address==='string')throw Error('unavailable');
  host='127.0.0.1:'+address.port;
  return {url:'http://'+host,session,fixture,revoke(){admitted=false;handles.clear();fixture.revoke();},
    close(){admitted=false;handles.clear();return closing??=new Promise<void>((resolve,reject)=>{server.close(e=>e?reject(e):resolve());server.closeAllConnections();});}};
}
