import {mountCachedSearch} from './view.ts';
const token=document.querySelector<HTMLMetaElement>('meta[name="fixture-token"]')?.content;if(!token)throw new Error('Synthetic fixture unavailable');
async function send(path:string,body:unknown):Promise<unknown>{
  const r=await fetch(path,{method:'POST',headers:{'x-fixture-token':token!,'content-type':'application/json'},body:JSON.stringify(body),credentials:'omit',cache:'no-store',redirect:'error'});
  if(!r.ok||r.headers.get('content-type')!=='application/json; charset=utf-8')throw new Error('Fixture response unavailable');return r.json();
}
const host=document.querySelector<HTMLElement>('#cached-panel');if(!host)throw new Error('Synthetic fixture unavailable');
mountCachedSearch(host,{search:query=>send('/search',{query}),next:expectedPageRevision=>send('/next',{expectedPageRevision})});
