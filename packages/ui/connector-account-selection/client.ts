import {mountAccountSelection} from './view.ts';
import type {RefreshRequest,SelectRequest} from '../../../apps/local/connector-accounts/index.ts';
const token=document.querySelector<HTMLMetaElement>('meta[name="fixture-token"]')?.content;
if(!token)throw new Error('Synthetic fixture unavailable');
async function send(path:string,body?:RefreshRequest|SelectRequest):Promise<unknown>{
  const headers:Record<string,string>={'x-fixture-token':token!};
  if(body!==undefined)headers['content-type']='application/json';
  const response=await fetch(path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),credentials:'omit',cache:'no-store',redirect:'error'});
  if(!response.ok||response.headers.get('content-type')!=='application/json; charset=utf-8')throw new Error('Unavailable fixture response');
  return response.json();
}
const host=document.querySelector<HTMLElement>('#account-panel');if(!host)throw new Error('Synthetic fixture unavailable');
const panel=mountAccountSelection(host,{read:()=>send('/state'),refresh:q=>send('/refresh',q),select:q=>send('/choose',q)});
void panel.read();
