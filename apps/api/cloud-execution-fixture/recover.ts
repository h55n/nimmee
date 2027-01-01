import {HISTORY_LIMIT,projectHistory} from '../usage-history-workflow/shape.ts';

type Host=Readonly<{url:string;session:string}>;
const unavailable=():never=>{throw new Error('Recovery unavailable. Refresh scoped history.');};

async function read(response:Response,signal:AbortSignal):Promise<unknown>{
  if(!response.body||response.headers.get('content-type')!=='application/json; charset=utf-8'||response.headers.has('content-encoding')){
    await response.body?.cancel();
    return unavailable();
  }
  const reader=response.body.getReader();
  const chunks:Uint8Array[]=[];
  let total=0;
  try{
    for(;;){
      signal.throwIfAborted();
      const {done,value}=await reader.read();
      if(done)break;
      total+=value.length;
      if(total>16384){await reader.cancel();return unavailable();}
      chunks.push(value);
    }
  }finally{reader.releaseLock();}
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks,total));
  const value:unknown=JSON.parse(text);
  if(JSON.stringify(value)!==text)return unavailable();
  return value;
}

const cursorToken=/^[a-f0-9]{64}(?![\s\S])/u;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?![\s\S])/u;
const retryStatuses=['waiting','leased','reconciling','settled','unavailable'] as const;
type RetryRow={child:string;parent:string;status:typeof retryStatuses[number]};
type Path='history'|'reconcile'|'retryHistory'|'retryReconcile';

function recoveryClient(host:Host){
  const {url,session}=host;
  if(typeof url!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}(?![\s\S])/u.test(url)||
    new URL(url).origin!==url||typeof session!=='string'||!cursorToken.test(session))return unavailable();
  const signal=AbortSignal.timeout(15000);
  return async function post(path:Path,body:object){
    signal.throwIfAborted();
    const response=await fetch(url+'/fixture/'+path,{method:'POST',signal,redirect:'error',
      headers:{origin:url,'x-nimmee-fixture-session':session,'content-type':'application/json; charset=utf-8'},
      body:JSON.stringify(body)});
    const value=await read(response,signal);
    if(response.status===200)return value;
    if((path==='reconcile'||path==='retryReconcile')&&response.status===409&&JSON.stringify(value)==='{"code":"conflict"}')return undefined;
    return unavailable();
  };
}

async function reconcileRows<T extends {status:string}>(rows:readonly T[],reconcile:(row:T)=>Promise<unknown>){
  let settled=0,replayed=0,pending=0;
  for(const row of rows){
    if(row.status!=='reconciling')continue;
    const result=await reconcile(row);
    if(result===undefined){pending++;continue;}
    if(!result||typeof result!=='object'||Object.keys(result).length!==2||
      !('state' in result)||result.state!=='settled'||!('replay' in result)||typeof result.replay!=='boolean')return unavailable();
    if(result.replay)replayed++;else settled++;
  }
  return {settled,replayed,pending};
}

export async function recoverPending(host:Host){
  const post=recoveryClient(host);
  try{
    const page=await post('history',{cursor:null,limit:HISTORY_LIMIT});
    const {more}=projectHistory(page);
    const {rows}=page as {rows:{run:string;status:string}[]};
    const counts=await reconcileRows(rows,({run})=>post('reconcile',{run}));
    return {...counts,more};
  }catch{return unavailable();}
}

function retryPage(page:unknown){
  if(!page||typeof page!=='object'||Object.keys(page).length!==2||
    !('rows' in page)||!Array.isArray(page.rows)||page.rows.length>HISTORY_LIMIT||!('next' in page))return unavailable();
  const {rows,next}=page;
  if(next!==null&&(typeof next!=='string'||!cursorToken.test(next)||rows.length!==HISTORY_LIMIT))return unavailable();
  let previous:string|undefined;
  for(const row of rows){
    if(!row||typeof row!=='object'||Object.keys(row).length!==3||
      typeof row.child!=='string'||!uuid.test(row.child)||typeof row.parent!=='string'||!uuid.test(row.parent)||
      row.child===row.parent||!retryStatuses.some(status=>status===row.status)||
      previous!==undefined&&row.child>=previous)return unavailable();
    previous=row.child;
  }
  return {rows:rows as RetryRow[],next};
}

async function recoverPage(post:ReturnType<typeof recoveryClient>,cursor:string|null,after?:string,seen?:ReadonlySet<string>){
  try{
    if(cursor!==null&&(typeof cursor!=='string'||!cursorToken.test(cursor)))return unavailable();
    const {rows,next}=retryPage(await post('retryHistory',{cursor,limit:HISTORY_LIMIT}));
    if(after!==undefined&&rows.length&&rows[0]!.child>=after)return unavailable();
    if(next!==null&&(next===cursor||seen?.has(next)))return unavailable();
    const counts=await reconcileRows(rows,({child})=>post('retryReconcile',{child}));
    return {...counts,more:next!==null,cursor:next,last:rows.at(-1)?.child};
  }catch{return unavailable();}
}

export async function recoverRetries(host:Host,cursor:string|null=null){
  const {settled,replayed,pending,more,cursor:next}=await recoverPage(recoveryClient(host),cursor);
  return {settled,replayed,pending,more,cursor:next};
}

export async function openRecoveryPass({url,session}:Host){
  const host=Object.freeze({url,session});
  let cursor:string|null=null;
  let after:string|undefined;
  let running=false;
  const seen=new Set<string>();
  function restart(){
    cursor=null;
    after=undefined;
    seen.clear();
  }
  async function run(post:ReturnType<typeof recoveryClient>){
    if(running)throw Error('Recovery already running');
    running=true;
    const totals={settled:0,replayed:0,pending:0};
    try{
      for(let page=0;page<5;page++){
        const result=await recoverPage(post,cursor,after,seen);
        totals.settled+=result.settled;
        totals.replayed+=result.replayed;
        totals.pending+=result.pending;
        if(result.cursor===null){restart();break;}
        cursor=result.cursor;
        after=result.last;
        seen.add(cursor);
        if(seen.size>25)seen.delete(seen.values().next().value!);
      }
      return {...totals,more:cursor!==null};
    }catch(error){
      restart();
      throw error;
    }finally{running=false;}
  }
  const post=recoveryClient(host);
  const initial=await run(post);
  const startup={...initial};
  for(let batch=1;batch<5&&startup.more;batch++){
    const next=await run(post);
    startup.settled+=next.settled;
    startup.replayed+=next.replayed;
    startup.pending+=next.pending;
    startup.more=next.more;
  }
  return {initial,startup,sweep:()=>run(recoveryClient(host))};
}
