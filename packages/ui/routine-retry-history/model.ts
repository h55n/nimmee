export type Scope = Readonly<{ actor:string; workspace:string; task:string; authorityEpoch:string; revision:string; grantRevision:string }>;
export type Status = 'waiting'|'leased'|'reconciling'|'settled'|'unavailable';
export type Row = Readonly<{ child:string; parent:string; status:Status }>;
export type Page = Readonly<{ rows:readonly Row[]; next:string|null }>;
export type Request = Readonly<{ scope:Scope; cursor:string|null; limit:number }>;
export type ReadTransport = (request:Request, signal:AbortSignal)=>Promise<unknown>;
export type Mode = 'unselected'|'ready'|'loading'|'loaded'|'appending'|'error'|'offline'|'bounded';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?![\s\S])/u;
const cursor = /^[a-f0-9]{64}(?![\s\S])/u;
const rev = /^[1-9][0-9]{0,18}(?![\s\S])/u;
const statuses:readonly Status[]=['waiting','leased','reconciling','settled','unavailable'];
const isUuid=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);
const isCursor=(v:unknown):v is string=>typeof v==='string'&&cursor.test(v);
const isRevision=(v:unknown):v is string=>typeof v==='string'&&rev.test(v)&&BigInt(v)<=9223372036854775807n;
const exact=(value:unknown,keys:readonly string[]):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const validLimit=(n:number)=>Number.isSafeInteger(n)&&n>=1&&n<=50;

export function readScope(value:unknown):Scope|undefined{
  if(!exact(value,['actor','workspace','task','authorityEpoch','revision','grantRevision'])||!isUuid(value.actor)||!isUuid(value.workspace)||!isUuid(value.task)||
      !isRevision(value.authorityEpoch)||!isRevision(value.revision)||!isRevision(value.grantRevision))return;
  return Object.freeze({actor:value.actor,workspace:value.workspace,task:value.task,authorityEpoch:value.authorityEpoch,revision:value.revision,grantRevision:value.grantRevision});
}
export function readPage(value:unknown,limit:number,after?:string):Page|undefined{
  if(!validLimit(limit)||!exact(value,['rows','next'])||!Array.isArray(value.rows)||value.rows.length>limit||
    value.next!==null&&(!isCursor(value.next)||value.rows.length!==limit))return;
  if(after!==undefined&&!isUuid(after))return;
  let previous=after;
  const rows:Row[]=[];
  for(const row of value.rows){
    if(!exact(row,['child','parent','status'])||!isUuid(row.child)||!isUuid(row.parent)||row.child===row.parent||
      !statuses.some(status=>status===row.status)||typeof row.status!=='string'||previous!==undefined&&row.child>=previous)return;
    const status=row.status as Status;
    rows.push(Object.freeze({child:row.child,parent:row.parent,status}));
    previous=row.child;
  }
  return Object.freeze({rows:Object.freeze(rows),next:value.next});
}

export function retryHistory(transport:ReadTransport,limit=20,maxRows=500){
  if(!validLimit(limit)||!Number.isSafeInteger(maxRows)||maxRows<limit||maxRows>500)throw Error('Invalid fixture read bound.');
  let scope:Scope|undefined,online=true,mode:Mode='unselected';
  let rows:readonly Row[]=Object.freeze([]),next:string|null=null;
  let seenCursors=new Set<string>();
  let flight:AbortController|undefined;
  let generation=0;
  function invalidate(){
    generation++;flight?.abort();flight=undefined;rows=Object.freeze([]);next=null;seenCursors=new Set();
  }
  function idle(){return !online?'offline':scope?'ready':'unselected';}
  function select(raw?:unknown){invalidate();scope=readScope(raw);mode=idle();return Boolean(scope);}
  function setOnline(value:boolean){if(value!==online){invalidate();online=value;mode=idle();}}
  async function load(append:boolean){
    if(!scope||!online||append&&(mode!=='loaded'||next===null))return false;
    if(!append)invalidate();
    if(append&&rows.length+limit>maxRows){mode='bounded';next=null;seenCursors.clear();return true;}
    const selected=scope,turn=generation,requestedCursor=append?next:null;
    const request=Object.freeze({scope:selected,cursor:requestedCursor,limit});
    const controller=new AbortController();
    flight=controller;mode=append?'appending':'loading';
    const current=()=>scope===selected&&turn===generation&&online&&flight===controller&&!controller.signal.aborted;
    function fail(){invalidate();mode='error';return true;}
    try{
      const wire=await transport(request,controller.signal);
      if(!current())return false;
      const page=readPage(wire,limit,append?rows.at(-1)?.child:undefined);
      if(!page||page.next!==null&&(page.next===requestedCursor||seenCursors.has(page.next)))return fail();
      if(append&&page.rows.some(row=>rows.some(old=>old.child===row.child)))return fail();
      const combined=[...rows,...page.rows];
      if(combined.length>maxRows)return fail();
      rows=Object.freeze(combined);next=page.next;
      if(next!==null)seenCursors.add(next);
      if(next!==null&&rows.length+limit>maxRows){mode='bounded';next=null;seenCursors.clear();}
      else mode='loaded';
      return true;
    }catch{if(!current())return false;return fail();}
    finally{if(flight===controller)flight=undefined;}
  }
  return {select,setOnline,refresh:()=>load(false),loadMore:()=>load(true),
    read:()=>Object.freeze({scope,online,mode,rows,hasMore:mode==='loaded'&&next!==null})};
}
