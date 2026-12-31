import {mountAccountSelection} from './view.ts';
import type {RefreshRequest,SelectRequest} from '../../../apps/local/connector-accounts/index.ts';
const token=document.querySelector<HTMLMetaElement>('meta[name="fixture-token"]')?.content;
if(!token)throw new Error('Synthetic fixture unavailable');
async function send(path:string,signal:AbortSignal,body?:RefreshRequest|SelectRequest):Promise<unknown>{
  signal=AbortSignal.any([signal,AbortSignal.timeout(12000)]);signal.throwIfAborted();
  const headers:Record<string,string>={'x-fixture-token':token!};
  if(body!==undefined)headers['content-type']='application/json';
  const response=await fetch(path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),credentials:'omit',cache:'no-store',redirect:'error',signal});
  const length=response.headers.get('content-length'),max=65536;
  if(response.status!==200||response.headers.get('content-type')!=='application/json; charset=utf-8'||response.headers.get('content-encoding')!==null||response.headers.get('transfer-encoding')!==null||response.headers.get('trailer')!==null||!response.body||length===null||!/^(0|[1-9][0-9]{0,4})(?![\s\S])/u.test(length)||Number(length)>max)throw new Error('Unavailable fixture response');
  const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});let bytes=0,text='',complete=false;
  try{
    while(true){signal.throwIfAborted();const {done,value}=await reader.read();if(done){complete=true;break}bytes+=value.byteLength;if(bytes>max||bytes>Number(length))throw new Error('Unavailable fixture response');text+=decoder.decode(value,{stream:true});}
    signal.throwIfAborted();text+=decoder.decode();if(bytes!==Number(length))throw new Error('Unavailable fixture response');
    const parsed:unknown=JSON.parse(text);if(JSON.stringify(parsed)!==text)throw new Error('Unavailable fixture response');return parsed;
  }finally{if(!complete)void reader.cancel().catch(()=>{});reader.releaseLock()}
}
const host=document.querySelector<HTMLElement>('#account-panel');if(!host)throw new Error('Synthetic fixture unavailable');
const panel=mountAccountSelection(host,{read:signal=>send('/state',signal),refresh:(q,signal)=>send('/refresh',signal,q),select:(q,signal)=>send('/choose',signal,q)});
void panel.read();
