import {types} from 'node:util';
import type {LocalHistoryCache,HistoryScope,PageResult,Cursor,PageRequest} from '../telegram-history/index.ts';
import {id,parseScope,parsePage,revision,time} from '../telegram-history/validation.ts';
export const PAGE_SIZE=10;
export type CachedSearchPage=Readonly<{status:'page';query:string;pageRevision:number;items:readonly Readonly<{sentAtMs:number;body:string}>[];hasNext:boolean}>;
export type CachedSearchResult=CachedSearchPage|Readonly<{status:'unavailable'|'invalid-query'|'changed'}>;
const UNAVAILABLE=Object.freeze({status:'unavailable'} as const),INVALID=Object.freeze({status:'invalid-query'} as const),CHANGED=Object.freeze({status:'changed'} as const);
type NativePage=Extract<PageResult,{status:'page'}>;
function text(raw:unknown,max:number):raw is string{return typeof raw==='string'&&raw.length<=max&&Buffer.byteLength(raw,'utf8')<=max&&Buffer.from(raw,'utf8').toString('utf8')===raw&&!raw.includes('\u0000');}
function copyPage(raw:PageResult,scope:HistoryScope,query:string):NativePage|undefined{
  if(raw.status!=='page'||!Array.isArray(raw.items)||raw.items.length>PAGE_SIZE||!Number.isSafeInteger(raw.retentionCutoffMs))return;
  const items=[],seen=new Set<string>();let previous:Readonly<{messageId:string;sentAtMs:number}>|undefined;
  for(const a of raw.items){
    if(!a||!id(a.messageId)||seen.has(a.messageId)||a.senderId!==scope.senderId||!time(a.sentAtMs)||a.sentAtMs<=raw.retentionCutoffMs||!revision(a.sourceRevision)||!text(a.body,4096)||!a.body.includes(query))return;
    if(previous&&(a.sentAtMs>previous.sentAtMs||a.sentAtMs===previous.sentAtMs&&a.messageId>=previous.messageId))return;
    seen.add(a.messageId);previous=a;items.push(Object.freeze({messageId:a.messageId,senderId:a.senderId,sentAtMs:a.sentAtMs,sourceRevision:a.sourceRevision,body:a.body}));
  }
  if(raw.nextCursor!==null){
    const checked=parsePage({query,limit:PAGE_SIZE,cursor:raw.nextCursor}),last=items.at(-1);
    if(!checked?.cursor||items.length!==PAGE_SIZE||!last||checked.cursor.messageId!==last.messageId||checked.cursor.sentAtMs!==last.sentAtMs)return;
    return {status:'page',items:Object.freeze(items),nextCursor:Object.freeze({...checked.cursor}),retentionCutoffMs:raw.retentionCutoffMs};
  }
  return {status:'page',items:Object.freeze(items),nextCursor:null,retentionCutoffMs:raw.retentionCutoffMs};
}
export function bindCachedHistorySearch(cache:LocalHistoryCache,verifiedScope:HistoryScope){
  if(types.isProxy(verifiedScope))throw new Error('Cached search unavailable');const parsedScope=parseScope(verifiedScope);if(!parsedScope)throw new Error('Cached search unavailable');const scope:HistoryScope=parsedScope;
  let connected=true,sequence=0,current:Readonly<{query:string;pageRevision:number;cursor:Cursor}>|null=null;
  function stable(request:PageRequest):CachedSearchResult{
    if(!connected)return UNAVAILABLE;
    try{
      const initial=cache.search(scope,request);
      if(initial.status==='stale-cursor')return CHANGED;
      const first=copyPage(initial,scope,request.query);if(!first)return UNAVAILABLE;
      const reobserved=cache.search(scope,request);
      if(reobserved.status==='stale-cursor')return CHANGED;
      const fresh=copyPage(reobserved,scope,request.query);if(!fresh||!connected)return UNAVAILABLE;
      if(fresh.retentionCutoffMs<first.retentionCutoffMs||JSON.stringify(first.items)!==JSON.stringify(fresh.items)||JSON.stringify(first.nextCursor)!==JSON.stringify(fresh.nextCursor))return CHANGED;
      if(sequence>=Number.MAX_SAFE_INTEGER)return UNAVAILABLE;
      const pageRevision=++sequence;
      const result=Object.freeze({status:'page' as const,query:request.query,pageRevision,items:Object.freeze(fresh.items.map(a=>Object.freeze({sentAtMs:a.sentAtMs,body:a.body}))),hasNext:fresh.nextCursor!==null});
      current=fresh.nextCursor?Object.freeze({query:request.query,pageRevision,cursor:fresh.nextCursor}):null;
      return result;
    }catch{current=null;return UNAVAILABLE;}
  }
  return Object.freeze({
    search(raw:unknown):CachedSearchResult{current=null;if(!connected)return UNAVAILABLE;if(!text(raw,256))return INVALID;return stable({query:raw,limit:PAGE_SIZE});},
    next(expectedPageRevision:unknown):CachedSearchResult{
      const previous=current;current=null;if(!connected)return UNAVAILABLE;
      if(!previous||!revision(expectedPageRevision)||previous.pageRevision!==expectedPageRevision)return CHANGED;
      return stable({query:previous.query,limit:PAGE_SIZE,cursor:previous.cursor});
    },
    disconnect(){connected=false;current=null;},
  });
}
