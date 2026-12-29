import type {CachedSearchPage,CachedSearchResult} from '../../../apps/local/cached-history-search/index.ts';
export type CachedSearchPort=Readonly<{search(query:string):Promise<unknown>;next(expectedPageRevision:number):Promise<unknown>}>;
const maxTime=253402300799999,maxItems=10;
function exact(raw:unknown,keys:readonly string[]):Record<string,unknown>{
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Invalid cached page');
  const proto=Object.getPrototypeOf(raw),d=Object.getOwnPropertyDescriptors(raw);
  if((proto!==Object.prototype&&proto!==null)||Reflect.ownKeys(d).length!==keys.length||keys.some(k=>!Object.hasOwn(d,k)||!Object.hasOwn(d[k],'value')||!d[k].enumerable))throw new Error('Invalid cached page');
  return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
function own(raw:unknown,key:string):unknown{if(!raw||typeof raw!=='object')throw new Error('Invalid cached page');const d=Object.getOwnPropertyDescriptor(raw,key);if(!d||!Object.hasOwn(d,'value')||!d.enumerable)throw new Error('Invalid cached page');return d.value;}
function literal(raw:unknown,max:number):string{
  if(typeof raw!=='string'||raw.length>max||raw.includes('\0'))throw new Error('Invalid literal text');
  const bytes=new TextEncoder().encode(raw);if(bytes.length>max||new TextDecoder('utf-8',{ignoreBOM:true}).decode(bytes)!==raw)throw new Error('Invalid literal text');return raw;
}
export function parseCachedPage(raw:unknown):CachedSearchResult{
  const status=own(raw,'status');
  if(status==='unavailable'||status==='changed'||status==='invalid-query'){exact(raw,['status']);return Object.freeze({status});}
  if(status!=='page')throw new Error('Invalid cached page');
  const o=exact(raw,['status','query','pageRevision','items','hasNext']),query=literal(o.query,256),pageRevision=o.pageRevision,hasNext=o.hasNext;
  if(typeof pageRevision!=='number'||!Number.isSafeInteger(pageRevision)||pageRevision<1||typeof hasNext!=='boolean'||!Array.isArray(o.items)||o.items.length>maxItems||Reflect.ownKeys(o.items).length!==o.items.length+1||hasNext&&o.items.length!==maxItems)throw new Error('Invalid cached page');
  const items:CachedSearchPage['items'][number][]=[];let previous=maxTime;
  for(let i=0;i<o.items.length;i++){
    const x=Object.getOwnPropertyDescriptor(o.items,String(i));if(!x||!Object.hasOwn(x,'value')||!x.enumerable)throw new Error('Invalid cached item');
    const item=exact(x.value,['sentAtMs','body']),sentAtMs=item.sentAtMs,body=literal(item.body,4096);
    if(typeof sentAtMs!=='number'||!Number.isSafeInteger(sentAtMs)||sentAtMs<0||sentAtMs>previous||!body.includes(query))throw new Error('Invalid cached item');
    previous=sentAtMs;items.push(Object.freeze({sentAtMs,body}));
  }
  return Object.freeze({status,query,pageRevision,items:Object.freeze(items),hasNext});
}
let instance=0;
export function mountCachedSearch(container:HTMLElement,port:CachedSearchPort){
  const d=container.ownerDocument,root=d.createElement('section');root.className='cached-search';root.setAttribute('aria-label','Cached history search');
  const heading=d.createElement('h1');heading.textContent='Search cached messages';
  const intro=d.createElement('p');intro.textContent='Search only the selected authorized local cache. Matches are literal and case-sensitive. This is not complete provider history.';
  const form=d.createElement('form'),label=d.createElement('label'),query=d.createElement('input'),search=d.createElement('button');
  query.id='nimmee-cached-query-'+ ++instance;query.type='text';query.autocomplete='off';query.maxLength=256;label.htmlFor=query.id;label.textContent='Search text (leave empty to browse cache)';search.type='submit';search.textContent='Search cache';form.append(label,query,search);
  const status=d.createElement('output');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const rows=d.createElement('ol');rows.className='cached-rows';rows.setAttribute('role','list');rows.setAttribute('aria-label','Cached messages');
  const next=d.createElement('button');next.type='button';next.textContent='Next page';
  root.append(heading,intro,form,status,rows,next);container.append(root);
  let current:CachedSearchPage|null=null,busy=false,disposed=false,generation=0;
  function controls(){query.disabled=search.disabled=busy;next.disabled=busy||!current?.hasNext;root.setAttribute('aria-busy',String(busy));}
  function clear(message:string,waiting=false){current=null;busy=waiting;rows.replaceChildren();status.textContent=message;controls();}
  function render(page:CachedSearchPage){
    current=page;busy=false;rows.replaceChildren();
    for(const item of page.items){
      const row=d.createElement('li'),time=d.createElement('time'),body=d.createElement('p'),iso=new Date(item.sentAtMs).toISOString();
      time.dateTime=iso;time.textContent=iso+' UTC';body.dir='auto';body.textContent=item.body;row.append(time,body);rows.append(row);
    }
    status.textContent=page.items.length===0?'No cached matches.':page.items.length+(page.items.length===1?' cached message on this page.':' cached messages on this page.')+(page.hasNext?' More results available.':' No next page.');controls();
  }
  async function perform(kind:'search'|'next'){
    if(disposed||busy||kind==='next'&&!current?.hasNext)return false;
    const previous=current,captured=kind==='next'?previous!.query:query.value;let input:string;
    if(kind==='next'&&query.value!==captured){clear('Search text changed. Search cache to continue.');return false;}
    try{input=literal(captured,256);}catch{clear('Search text exceeds the supported limit or is invalid.');return false;}
    const ticket=++generation;clear(kind==='search'?'Searching the selected local cache.':'Checking the next cached page.',true);
    try{
      const raw=kind==='search'?await port.search(input):await port.next(previous!.pageRevision);
      if(disposed||generation!==ticket)return false;
      if(query.value!==input){clear('Search text changed. Search cache to continue.');return false;}
      const page=parseCachedPage(raw);
      if(page.status==='page'){
        if(page.query!==input||kind==='next'&&page.pageRevision<=previous!.pageRevision){clear('Cached page changed. Search again.');return false;}
        render(page);return true;
      }
      clear(page.status==='invalid-query'?'Search text exceeds the supported limit or is invalid.':page.status==='changed'?'Cached page changed. Search again.':'Cached history unavailable. Search again.');return false;
    }catch{if(!disposed&&generation===ticket)clear('Cached history unavailable. Search again.');return false;}
  }
  form.addEventListener('submit',e=>{e.preventDefault();void perform('search');});next.addEventListener('click',()=>{void perform('next');});
  query.addEventListener('input',()=>{if(!disposed&&!busy)clear('Search text changed. Search cache to continue.');});
  clear('Enter search text, or search with an empty field to browse cached messages.');
  return {disconnect(){generation++;clear('Cached history unavailable. Search again.');},dispose(){disposed=true;generation++;clear('');root.remove();}};
}
