import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {readFile} from 'node:fs/promises';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {HISTORY_LIMIT,projectHistory,range,validateReport} from './shape.ts';

type Admission=Readonly<{generation:string;canReadUsage:boolean;canReadHistory:boolean}>;
export interface WorkflowOptions {
  usage:Readonly<{url:string;token:string}>;
  history:Readonly<{url:string;session:string}>;
  authority:()=>Admission|undefined;
}
const unavailable=()=>{throw Error('Unavailable');};
const HEX=/^[a-f0-9]{64}(?![\s\S])/u;
const CSP="default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
function upstream(value:string){if(typeof value!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}(?![\s\S])/u.test(value))return unavailable();const u=new URL(value);if(u.origin!==value)return unavailable();return value;}
function credential(value:string){if(typeof value!=='string'||!HEX.test(value))return unavailable();return value;}
function equal(a:string|undefined,b:string){return typeof a==='string'&&a.length===b.length&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));}
const allowedAssets=new Map([['/',['index.html','text/html; charset=utf-8']],['/panel.js',['panel.js','text/javascript; charset=utf-8']],['/style.css',['style.css','text/css; charset=utf-8']]]);
function reply(res:ServerResponse,status:number,body:string|Buffer,mime='application/json; charset=utf-8'){
  if(res.destroyed||res.writableEnded)return;
  res.writeHead(status,{'Content-Type':mime,'Content-Length':Buffer.byteLength(body),'Cache-Control':'no-store','Connection':'close','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':CSP});res.end(body);
}
function header(req:IncomingMessage,k:string){const values=req.headersDistinct[k];if(values===undefined)return undefined;if(values.length!==1) return unavailable();return values[0];}
async function framing(req:IncomingMessage,host:string,session:string){
  if(req.method!=='GET'||req.rawHeaders.length>64||req.rawHeaders.reduce((sum,v)=>sum+v.length+2,0)>8192)return unavailable();
  const seen=new Set<string>();
  for(let i=0;i<req.rawHeaders.length;i+=2){const key=req.rawHeaders[i].toLowerCase(),value=req.rawHeaders[i+1];if(seen.has(key)||value.length>2048||/[\u0000-\u001f\u007f]/u.test(value))return unavailable();seen.add(key);}
  if(header(req,'host')!==host||!equal(header(req,'cookie'),'fixture_session='+session))return unavailable();
  for(const h of ['transfer-encoding','content-encoding','trailer','expect','upgrade'])if(header(req,h)!==undefined)return unavailable();
  if(![undefined,'0'].includes(header(req,'content-length'))||![undefined,'http://'+host].includes(header(req,'origin'))||![undefined,'same-origin','none'].includes(header(req,'sec-fetch-site')))return unavailable();
  for await(const chunk of req.iterator({destroyOnReturn:false}))if((chunk as Buffer).byteLength!==0)return unavailable();
  if(!req.complete||req.rawTrailers.length!==0)return unavailable();
}
async function nativeJson(url:string,init:RequestInit,signal:AbortSignal,max:number):Promise<unknown>{
  const response=await fetch(url,{...init,signal,redirect:'error',...(init.method==='GET'?{cache:'no-store' as const}:{})});
  const length=response.headers.get('content-length');
  if(response.status!==200||response.headers.get('content-type')!=='application/json; charset=utf-8'||response.headers.has('content-encoding')||!response.body||length!==null&&(!/^(0|[1-9][0-9]{0,5})(?![\s\S])/u.test(length)||Number(length)>max)){void response.body?.cancel().catch(()=>{});return unavailable();}
  const reader=response.body.getReader();const parts:Uint8Array[]=[];let count=0,done=false;
  try{for(;;){signal.throwIfAborted();const next=await reader.read();if(next.done){done=true;break;}count+=next.value.byteLength;if(count>max)return unavailable();parts.push(next.value);}
    signal.throwIfAborted();if(length!==null&&count!==Number(length))return unavailable();
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(parts,count));
    const value:unknown=JSON.parse(text);if(JSON.stringify(value)!==text)return unavailable();return value;
  }finally{if(!done)void reader.cancel().catch(()=>{});reader.releaseLock();}
}
export async function startUsageHistoryWorkflow(options:WorkflowOptions){
  const usage=upstream(options.usage.url),history=upstream(options.history.url);if(usage===history)return unavailable();
  const token=credential(options.usage.token),historySession=credential(options.history.session),authority=options.authority;
  const session=randomBytes(32).toString('hex'),active=new Set<Promise<void>>(),controllers=new Set<AbortController>();
  let host='',open=true,retired=false,closing:Promise<void>|undefined;
  function observe():Admission {
    if(!open||retired)return unavailable();
    try {
      const value=authority();
      if(!open||!value||Object.getPrototypeOf(value)!==Object.prototype)return unavailable();
      const descriptors=Object.getOwnPropertyDescriptors(value);
      if(Reflect.ownKeys(descriptors).length!==3||!['generation','canReadUsage','canReadHistory'].every(k=>Object.hasOwn(descriptors,k)&&Object.hasOwn(descriptors[k as keyof Admission],'value')))return unavailable();
      const generation=descriptors.generation.value,canReadUsage=descriptors.canReadUsage.value,canReadHistory=descriptors.canReadHistory.value;
      if(typeof generation!=='string'||!/^[A-Za-z0-9_.:-]{1,96}(?![\s\S])/u.test(generation)||typeof canReadUsage!=='boolean'||typeof canReadHistory!=='boolean'||!open)return unavailable();
      return {generation,canReadUsage,canReadHistory};
    } catch { retired=true;return unavailable(); }
  }
  const enrolled=observe();
  if(!enrolled.canReadUsage&&!enrolled.canReadHistory)return unavailable();
  function current(kind:'usage'|'history'|'asset'):Admission{
    const a=observe();
    if(a.generation!==enrolled.generation){retired=true;return unavailable();}
    if((kind==='usage'&&!a.canReadUsage)||(kind==='history'&&!a.canReadHistory)||(kind==='asset'&&!a.canReadHistory&&!a.canReadUsage))return unavailable();
    return a;
  }
  function verify(before:Admission,kind:'usage'|'history'|'asset'){const after=current(kind);if(before.generation!==after.generation||before.canReadUsage!==after.canReadUsage||before.canReadHistory!==after.canReadHistory)return unavailable();}
  async function handle(req:IncomingMessage,res:ServerResponse){
    await framing(req,host,session);
    const path=req.url;if(!path||path.length>128)return unavailable();
    const match=/^\/fixture\/usage\?start=(\d{4}-\d{2}-\d{2})&end=(\d{4}-\d{2}-\d{2})(?![\s\S])/u.exec(path);
    if(match){try{range(match[1],match[2]);}catch{return reply(res,400,'{"error":"Invalid report range"}');}}
    const asset=allowedAssets.get(path),kind=match?'usage':path==='/fixture/history'?'history':asset?'asset':null;
    if(!kind)return reply(res,404,'{"error":"Unavailable"}');
    const before=current(kind);if(!open||res.destroyed)return unavailable();const controller=new AbortController();controllers.add(controller);
    const stop=()=>controller.abort();res.once('close',stop);
    const timer=setTimeout(stop,11_000);
    try{
      const signal=controller.signal;let data:unknown;
      if(kind==='asset'){
        const [file,mime]=asset!;const bytes=await readFile(new URL(file,import.meta.url));signal.throwIfAborted();verify(before,kind);return reply(res,200,bytes,mime);
      }
      if(kind==='usage'){
        const start=match![1],end=match![2];
        data=validateReport(await nativeJson(usage+'/report?start='+start+'&end='+end,{method:'GET',headers:{cookie:'fixture_session='+token}},signal,100000),start,end);
      }else{
        data=projectHistory(await nativeJson(history+'/fixture/history',{method:'POST',headers:{origin:history,'x-nimmee-fixture-session':historySession,'content-type':'application/json; charset=utf-8'},body:JSON.stringify({cursor:null,limit:HISTORY_LIMIT})},signal,16384));
      }
      signal.throwIfAborted();verify(before,kind);if(!open||res.destroyed)return unavailable();return reply(res,200,JSON.stringify(data));
    }finally{clearTimeout(timer);controllers.delete(controller);res.off('close',stop);}
  }
  const server=createServer({requestTimeout:4_000,headersTimeout:4_000,keepAliveTimeout:500,connectionsCheckingInterval:500,maxHeaderSize:8192},(req,res)=>{
    if(active.size>=8){req.resume();reply(res,503,'{"error":"Unavailable"}');return;}
    const task=handle(req,res).catch(()=>{req.resume();reply(res,403,'{"error":"Unavailable"}');});
    active.add(task);void task.finally(()=>active.delete(task));
  });
  server.maxHeadersCount=0;server.maxConnections=32;server.setTimeout(12_000,socket=>socket.destroy());
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.off('error',reject);resolve();});});
  const address=server.address();if(address===null||typeof address==='string'){server.close();return unavailable();}host='127.0.0.1:'+address.port;
  return {url:'http://'+host,session,close(){open=false;for(const c of controllers)c.abort();return closing??=new Promise<void>((resolve,reject)=>{server.close(err=>{if(err){reject(err);return;}void Promise.allSettled(active).then(()=>resolve());});server.closeAllConnections();});}};
}
