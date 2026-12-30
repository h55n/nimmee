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

export async function recoverPending(host:Host){
  const {url,session}=host;
  if(typeof url!=='string'||!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}(?![\s\S])/u.test(url)||
    new URL(url).origin!==url||typeof session!=='string'||!/^[a-f0-9]{64}(?![\s\S])/u.test(session))return unavailable();
  const signal=AbortSignal.timeout(15000);
  async function post(path:'history'|'reconcile',body:object){
    signal.throwIfAborted();
    const response=await fetch(url+'/fixture/'+path,{method:'POST',signal,redirect:'error',
      headers:{origin:url,'x-nimmee-fixture-session':session,'content-type':'application/json; charset=utf-8'},
      body:JSON.stringify(body)});
    const value=await read(response,signal);
    if(response.status===200)return value;
    if(path==='reconcile'&&response.status===409&&JSON.stringify(value)==='{"code":"conflict"}')return undefined;
    return unavailable();
  }
  try{
    const page=await post('history',{cursor:null,limit:HISTORY_LIMIT});
    const {more}=projectHistory(page);
    const {rows}=page as {rows:{run:string;status:string}[]};
    let settled=0,replayed=0,pending=0;
    for(const {run,status} of rows){
      if(status!=='reconciling')continue;
      const result=await post('reconcile',{run});
      if(result===undefined){pending++;continue;}
      if(!result||typeof result!=='object'||Object.keys(result).length!==2||
        !('state' in result)||result.state!=='settled'||!('replay' in result)||typeof result.replay!=='boolean')return unavailable();
      if(result.replay)replayed++;else settled++;
    }
    return {settled,replayed,pending,more};
  }catch{return unavailable();}
}
