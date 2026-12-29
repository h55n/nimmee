export const HISTORY_LIFETIME_MS=30_000;
const PAGE_SIZE=20,MAX_RUNS=4096;
export const runStates=['queued','running','waiting','cancelled','succeeded','failed'] as const;
export type RunState=typeof runStates[number];
export type HistoryScope=Readonly<{viewerId:string;workspaceId:string;threadId:string;agentId:string;authorizationRevision:number;challenge:string}>;
export type HistoryRow=Readonly<{runId:string;createdSeq:string;createdAt:string;state:RunState;stateChangedAt:string;version:string}>;
export type HistoryPage=Readonly<{
  scope:HistoryScope;anchorSeq:string;revision:string;anchorObservedAt:string;observedAt:string;expiresAt:string;
  agent:Readonly<{agentId:string;location:'device';total:number;statusCounts:Readonly<Record<RunState,number>>}>;
  rows:readonly HistoryRow[];page:Readonly<{id:string;previous:string|null;next:string|null;limit:number}>;
}>;
export type HistoryUnavailable='offline'|'unknown'|'error';
export type HistoryView=Readonly<{status:HistoryUnavailable|'loading';page:null}>|Readonly<{status:'current';page:HistoryPage}>;
export type HistoryRead=Readonly<{scope:HistoryScope;target:string|null;direction:'next'|'previous'|null;prior:HistoryPage|null}>;
export type HistorySelection=Readonly<{page:HistoryPage;row:HistoryRow}>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function token(value:unknown):value is string{return typeof value==='string'&&value.length===36&&uuid.test(value);}
function identity(value:unknown):value is string{return typeof value==='string'&&value.length>0&&value.length<=128&&!/[^-A-Za-z0-9_:.]/.test(value);}
function decimal(value:unknown,positive=false):value is string{return typeof value==='string'&&/^(0|[1-9][0-9]{0,15})$/.test(value)&&Number.isSafeInteger(Number(value))&&String(Number(value))===value&&(!positive||Number(value)>0);}
function count(value:unknown):value is number{return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=MAX_RUNS&&!Object.is(value,-0);}
function instant(value:unknown):value is string{
  return typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(Date.parse(value)).toISOString()===value;
}
function record(raw:unknown,keys:readonly string[]):Record<string,unknown>|null{
  if(raw===null||typeof raw!=='object'||Array.isArray(raw))return null;
  const proto=Object.getPrototypeOf(raw);if(proto!==null&&proto!==Object.prototype)return null;
  const names=Reflect.ownKeys(raw);if(names.length!==keys.length||names.some(k=>typeof k!=='string'||!keys.includes(k)))return null;
  const result:Record<string,unknown>=Object.create(null);
  for(const k of keys){const d=Object.getOwnPropertyDescriptor(raw,k);if(!d||!d.enumerable||!('value' in d))return null;result[k]=d.value;}
  return result;
}
function arrayElements(raw:unknown):unknown[]|null{
  if(!Array.isArray(raw)||raw.length>PAGE_SIZE||Reflect.ownKeys(raw).length!==raw.length+1)return null;
  const out:unknown[]=[];for(let i=0;i<raw.length;i++){const d=Object.getOwnPropertyDescriptor(raw,String(i));if(!d||!d.enumerable||!('value' in d))return null;out.push(d.value);}return out;
}
function decodeScope(raw:unknown):HistoryScope|null{
  const x=record(raw,['viewerId','workspaceId','threadId','agentId','authorizationRevision','challenge']);
  if(!x||!identity(x.viewerId)||!identity(x.workspaceId)||!identity(x.threadId)||!identity(x.agentId)||
    typeof x.authorizationRevision!=='number'||!Number.isSafeInteger(x.authorizationRevision)||x.authorizationRevision<=0||typeof x.challenge!=='string')return null;
  const parts=x.challenge.split(':');if(parts.length!==2||!token(parts[0])||!decimal(parts[1],true))return null;
  return Object.freeze({viewerId:x.viewerId,workspaceId:x.workspaceId,threadId:x.threadId,agentId:x.agentId,authorizationRevision:x.authorizationRevision,challenge:x.challenge});
}
function sameScope(a:HistoryScope,b:HistoryScope){return a.viewerId===b.viewerId&&a.workspaceId===b.workspaceId&&a.threadId===b.threadId&&a.agentId===b.agentId&&a.authorizationRevision===b.authorizationRevision&&a.challenge===b.challenge;}
function isState(value:unknown):value is RunState{return runStates.some(s=>s===value);}
function decodePage(raw:unknown,req:HistoryRead):HistoryPage|null{
  const x=record(raw,['scope','anchorSeq','revision','anchorObservedAt','observedAt','expiresAt','agent','rows','page']);
  if(!x||!decimal(x.anchorSeq)||!decimal(x.revision)||!instant(x.anchorObservedAt)||!instant(x.observedAt)||!instant(x.expiresAt)||
    x.anchorObservedAt>x.observedAt||x.observedAt>=x.expiresAt||Date.parse(x.expiresAt)-Date.parse(x.anchorObservedAt)>HISTORY_LIFETIME_MS)return null;
  const scope=decodeScope(x.scope);if(!scope||!sameScope(scope,req.scope))return null;
  const a=record(x.agent,['agentId','location','total','statusCounts']),p=record(x.page,['id','previous','next','limit']),items=arrayElements(x.rows);
  if(!a||a.agentId!==scope.agentId||a.location!=='device'||!count(a.total)||!p||!token(p.id)||!(p.previous===null||token(p.previous))||
    !(p.next===null||token(p.next))||p.previous===p.id||p.next===p.id||(p.previous!==null&&p.previous===p.next)||p.limit!==PAGE_SIZE||!items)return null;
  const d=record(a.statusCounts,runStates);if(!d)return null;
  const statusCounts={} as Record<RunState,number>;for(const state of runStates){const n=d[state];if(!count(n))return null;statusCounts[state]=n;}
  if(Object.values(statusCounts).reduce((a,b)=>a+b,0)!==a.total||items.length>a.total||
    (a.total===0)!==(items.length===0)||(a.total===0)!==(x.anchorSeq==='0'&&x.revision==='0')||
    Number(x.revision)<Number(x.anchorSeq)||(x.anchorSeq==='0')!==(x.revision==='0')||
    (a.total<=PAGE_SIZE&&(p.previous!==null||p.next!==null))||(p.next!==null&&items.length!==PAGE_SIZE))return null;
  if(req.target===null){if(p.previous!==null||items.length!==Math.min(PAGE_SIZE,a.total)||(a.total>PAGE_SIZE)!==(p.next!==null))return null;}
  else if(p.id!==req.target||!req.prior||!req.direction)return null;
  const rows:HistoryRow[]=[],seen=new Set<string>(),localCounts:Record<RunState,number>={queued:0,running:0,waiting:0,cancelled:0,succeeded:0,failed:0};
  for(const item of items){
    const r=record(item,['runId','createdSeq','createdAt','state','stateChangedAt','version']);
    if(!r||!identity(r.runId)||seen.has(r.runId)||!decimal(r.createdSeq,true)||Number(r.createdSeq)>Number(x.anchorSeq)||
      (rows.length>0&&Number(r.createdSeq)>=Number(rows[rows.length-1].createdSeq))||!instant(r.createdAt)||!instant(r.stateChangedAt)||
      r.createdAt>r.stateChangedAt||r.stateChangedAt>x.anchorObservedAt||!isState(r.state)||!decimal(r.version,true))return null;
    seen.add(r.runId);if(++localCounts[r.state]>statusCounts[r.state])return null;
    rows.push(Object.freeze({runId:r.runId,createdSeq:r.createdSeq,createdAt:r.createdAt,state:r.state,stateChangedAt:r.stateChangedAt,version:r.version}));
  }
  if(req.prior){
    const prior=req.prior;
    if(x.anchorSeq!==prior.anchorSeq||x.revision!==prior.revision||x.anchorObservedAt!==prior.anchorObservedAt||x.expiresAt!==prior.expiresAt||
      x.observedAt<prior.observedAt||a.total!==prior.agent.total||runStates.some(s=>statusCounts[s]!==prior.agent.statusCounts[s])||
      !rows.length||rows.some(row=>prior.rows.some(previous=>previous.runId===row.runId)))return null;
    if(req.direction==='next'&&(p.previous!==prior.page.id||Number(rows[0].createdSeq)>=Number(prior.rows.at(-1)?.createdSeq)))return null;
    if(req.direction==='previous'&&(p.next!==prior.page.id||Number(rows.at(-1)?.createdSeq)<=Number(prior.rows[0]?.createdSeq)))return null;
  }
  return Object.freeze({scope,anchorSeq:x.anchorSeq,revision:x.revision,anchorObservedAt:x.anchorObservedAt,observedAt:x.observedAt,expiresAt:x.expiresAt,
    agent:Object.freeze({agentId:scope.agentId,location:'device',total:a.total,statusCounts:Object.freeze(statusCounts)}),
    rows:Object.freeze(rows),page:Object.freeze({id:p.id,previous:p.previous,next:p.next,limit:PAGE_SIZE})});
}
const unavailable=(status:HistoryUnavailable|'loading'):HistoryView=>Object.freeze({status,page:null});
export class HistoryModel{
  #state:HistoryView=unavailable('unknown');
  #read:HistoryRead|null=null;
  #started=0;
  #deadline=0;
  #pages=new Map<string,{offset:number;page:HistoryPage}>();
  begin(raw:unknown,now:number):HistoryRead|null{
    this.retire('unknown');const scope=decodeScope(raw);
    if(!scope||!Number.isFinite(now)||now<0)return null;
    this.#started=now;this.#deadline=now+HISTORY_LIFETIME_MS;this.#state=unavailable('loading');
    return this.#read=Object.freeze({scope,target:null,direction:null,prior:null});
  }
  view(now:number):HistoryView{
    if((this.#state.status==='current'||this.#state.status==='loading')&&(!Number.isFinite(now)||now<this.#started||now>=this.#deadline))this.retire('unknown');
    return this.#state;
  }
  remaining(now:number):number|null{const s=this.view(now);return s.status==='current'||s.status==='loading'?this.#deadline-now:null;}
  retire(reason:HistoryUnavailable){this.#read=null;this.#pages.clear();this.#state=unavailable(reason);}
  navigate(direction:'next'|'previous',now:number):HistoryRead|null{
    const s=this.view(now);if(s.status!=='current')return null;const target=s.page.page[direction];if(!target)return null;
    this.#state=unavailable('loading');
    return this.#read=Object.freeze({scope:s.page.scope,target,direction,prior:s.page});
  }
  receive(req:HistoryRead,raw:unknown,now:number):boolean{
    if(this.view(now).status!=='loading'||req!==this.#read)return false;
    let page:HistoryPage|null=null;try{page=decodePage(raw,req);}catch{}
    if(!page){this.retire('error');return false;}
    const prior=req.prior?this.#pages.get(req.prior.page.id):null;
    const offset=req.direction==='next'?(prior?.offset??-PAGE_SIZE)+PAGE_SIZE:req.direction==='previous'?(prior?.offset??0)-PAGE_SIZE:0;
    if((req.direction&&!prior)||offset<0||(page.agent.total>0&&offset>=page.agent.total)||page.rows.length!==Math.min(PAGE_SIZE,page.agent.total-offset)||
      (offset>0)!==(page.page.previous!==null)||(offset+page.rows.length<page.agent.total)!==(page.page.next!==null)){
      this.retire('error');return false;
    }
    const known=this.#pages.get(page.page.id);
    if(known&&(known.offset!==offset||known.page.page.next!==page.page.next||known.page.page.previous!==page.page.previous||
      JSON.stringify(known.page.rows)!==JSON.stringify(page.rows))){this.retire('error');return false;}
    if(!known){
      const ids=new Set(page.rows.map(row=>row.runId)),sequences=new Set(page.rows.map(row=>row.createdSeq));
      for(const seen of this.#pages.values())if(seen.offset===offset||seen.page.rows.some(row=>ids.has(row.runId)||sequences.has(row.createdSeq))){
        this.retire('error');return false;
      }
      if(this.#pages.size>=Math.ceil(MAX_RUNS/PAGE_SIZE)){this.retire('error');return false;}
      this.#pages.set(page.page.id,{offset,page});
    }
    this.#deadline=Math.min(this.#deadline,this.#started+Date.parse(page.expiresAt)-Date.parse(page.anchorObservedAt));
    if(now>=this.#deadline){this.retire('unknown');return false;}
    this.#read=null;this.#state=Object.freeze({status:'current',page});return true;
  }
  choose(page:HistoryPage,row:HistoryRow,now:number):HistorySelection|null{
    const s=this.view(now);if(s.status!=='current'||s.page!==page||!page.rows.includes(row))return null;return Object.freeze({page,row});
  }
  currentSelection(selected:HistorySelection,now:number){return this.choose(selected.page,selected.row,now)!==null;}
  limitApproval(selected:HistorySelection,expiry:unknown,now:number){
    if(!this.currentSelection(selected,now)||!instant(expiry))return false;
    this.#deadline=Math.min(this.#deadline,this.#started+Date.parse(expiry)-Date.parse(selected.page.anchorObservedAt));
    return this.currentSelection(selected,now);
  }
}
