import {randomUUID} from 'node:crypto';
import type {HistoryAgent,HistoryCursor,HistoryRow,JournalHistoryPage} from '../src/journal.ts';

export const historyPageLimit=20,historyWindowMs=30_000;
const maxPages=Math.ceil(4096/historyPageLimit);
export type FixtureHistoryScope=Readonly<{viewerId:string;workspaceId:string;threadId:string;agentId:string;
  authorizationRevision:number;challenge:string}>;
export type FixtureHistoryPage=Readonly<{scope:FixtureHistoryScope;anchorSeq:string;revision:string;anchorObservedAt:string;
  observedAt:string;expiresAt:string;agent:HistoryAgent;rows:readonly HistoryRow[];
  page:Readonly<{id:string;previous:string|null;next:string|null;limit:20}>}>;
type PageRecord={id:string;cursor:HistoryCursor;previous:string|null;next:string|null;rows?:readonly HistoryRow[]};
export type HistoryWindow={scope:FixtureHistoryScope;anchorSeq:string;revision:string;anchorObservedAt:string;expiresAt:string;
  issuedMono:number;agent:HistoryAgent;pages:Map<string,PageRecord>;currentPageId:string};
export class HistoryWindowError extends Error{
  constructor(){super('version_conflict');}
}
const stale=():never=>{throw new HistoryWindowError();};
export function validPageId(v:unknown):v is string{
  return typeof v==='string'&&v.length===36&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
}
function sameCursor(a:HistoryCursor,b:HistoryCursor):boolean{
  return a.anchorSeq===b.anchorSeq&&a.revision===b.revision&&a.beforeSeq===b.beforeSeq;
}
function sameRows(a:readonly HistoryRow[],b:readonly HistoryRow[]):boolean{
  return a.length===b.length&&a.every((row,i)=>{
    const other=b[i];
    return row.runId===other.runId&&row.createdSeq===other.createdSeq&&row.createdAt===other.createdAt&&
      row.state===other.state&&row.stateChangedAt===other.stateChangedAt&&row.version===other.version;
  });
}
function newRecord(window:HistoryWindow,cursor:HistoryCursor,previous:string|null):PageRecord{
  if(window.pages.size>=maxPages)return stale();
  const id=randomUUID();
  if(window.pages.has(id))return stale();
  const record={id,cursor,previous,next:null};
  window.pages.set(id,record);return record;
}
export function beginHistory(scope:FixtureHistoryScope,projection:JournalHistoryPage,issuedMono:number):HistoryWindow{
  if(!Number.isFinite(issuedMono)||issuedMono<0)return stale();
  const expiryMs=Math.min(253402300799999,Date.parse(projection.observedAt)+historyWindowMs);
  if(!Number.isSafeInteger(expiryMs)||expiryMs<=Date.parse(projection.observedAt))return stale();
  const window:HistoryWindow={scope:Object.freeze({...scope}),anchorSeq:projection.anchorSeq,revision:projection.revision,
    anchorObservedAt:projection.observedAt,expiresAt:new Date(expiryMs).toISOString(),issuedMono,agent:projection.agent,
    pages:new Map(),currentPageId:''};
  const first=newRecord(window,Object.freeze({anchorSeq:projection.anchorSeq,revision:projection.revision,beforeSeq:null}),null);
  window.currentPageId=first.id;return window;
}
export function assertHistoryFresh(window:HistoryWindow,nowUtc:number,nowMono:number):void{
  if(!Number.isSafeInteger(nowUtc)||!Number.isFinite(nowMono)||nowMono<window.issuedMono||
    nowMono-window.issuedMono>=historyWindowMs||nowUtc<Date.parse(window.anchorObservedAt)||nowUtc>=Date.parse(window.expiresAt))return stale();
}
function recordOf(window:HistoryWindow,id:string):PageRecord{
  return window.pages.get(id)??stale();
}
export function historyCursorFor(window:HistoryWindow,pageId:string,navigation:boolean):HistoryCursor{
  const current=recordOf(window,window.currentPageId);
  if(navigation&&pageId!==current.id&&pageId!==current.previous&&pageId!==current.next)return stale();
  if(!navigation&&pageId!==current.id)return stale();
  return recordOf(window,pageId).cursor;
}
function validate(window:HistoryWindow,record:PageRecord,p:JournalHistoryPage):void{
  const s=window.scope;
  if(p.scope.workspace!==s.workspaceId||p.scope.owner!==s.viewerId||p.scope.thread!==s.threadId||p.scope.agent!==s.agentId||
    p.anchorSeq!==window.anchorSeq||p.revision!==window.revision||p.observedAt<window.anchorObservedAt||p.observedAt>=window.expiresAt||
    p.agent.agentId!==s.agentId||JSON.stringify(p.agent)!==JSON.stringify(window.agent)||p.rows.length>historyPageLimit||
    (record.cursor.beforeSeq!==null&&p.rows.some(row=>Number(row.createdSeq)>=Number(record.cursor.beforeSeq))))
    return stale();
  if(record.rows&&!sameRows(record.rows,p.rows))return stale();
  if(record.rows){
    if((record.next===null)!==(p.nextCursor===null))return stale();
    if(record.next&&p.nextCursor&&!sameCursor(recordOf(window,record.next).cursor,p.nextCursor))return stale();
  }
}
export function issueHistoryPage(window:HistoryWindow,pageId:string,projection:JournalHistoryPage):FixtureHistoryPage{
  const record=recordOf(window,pageId);validate(window,record,projection);
  if(!record.rows){
    record.rows=projection.rows;
    if(projection.nextCursor)record.next=newRecord(window,projection.nextCursor,record.id).id;
  }
  window.currentPageId=record.id;
  return Object.freeze({scope:window.scope,anchorSeq:window.anchorSeq,revision:window.revision,anchorObservedAt:window.anchorObservedAt,
    observedAt:projection.observedAt,expiresAt:window.expiresAt,agent:window.agent,rows:record.rows,
    page:Object.freeze({id:record.id,previous:record.previous,next:record.next,limit:historyPageLimit as 20})});
}
export function exactHistoryRow(window:HistoryWindow,pageId:string,projection:JournalHistoryPage,runId:string,version:string):HistoryRow{
  if(pageId!==window.currentPageId)return stale();
  const record=recordOf(window,pageId);validate(window,record,projection);
  const row=record.rows?.find(value=>value.runId===runId&&value.version===version);
  return row??stale();
}
