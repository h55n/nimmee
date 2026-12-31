export type Scope = Readonly<{workspace:string;principal:string;task:string;run:string;routineConversation:string;originConversation:string}>;
export type Mode = 'full'|'silent-success'|'change-only';
export type Outcome = 'waiting'|'reconciling'|'succeeded'|'failed'|'cancelled'|'skipped';
export type Envelope=Readonly<{scope:Scope;messageId:string;outcome:'succeeded'|'failed';summary:string}>;
export type Snapshot=Readonly<{scope:Scope;mode:Mode;outcome:Outcome;summary:string;outbox:Envelope|null}>;
const scopeKeys=['workspace','principal','task','run','routineConversation','originConversation'] as const;
const modes:readonly Mode[]=['full','silent-success','change-only'];
const outcomes:readonly Outcome[]=['waiting','reconciling','succeeded','failed','cancelled','skipped'];
const record=(v:unknown):v is Record<string,unknown>=>typeof v==='object'&&v!==null&&!Array.isArray(v);
const exactKeys=(v:Record<string,unknown>,keys:readonly string[])=>Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(v);
const bounded=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=320&&!/[\u0000-\u001f\u007f]/.test(v);
export function scopeOf(v:unknown):Scope|null{
 if(!record(v)||!exactKeys(v,scopeKeys)||!scopeKeys.every(k=>id(v[k])))return null;
 if(v.routineConversation===v.originConversation)return null;
 return Object.freeze(Object.fromEntries(scopeKeys.map(k=>[k,v[k]])) as Scope);
}
export function sameScope(a:Scope,b:Scope):boolean{return scopeKeys.every(k=>a[k]===b[k]);}
export function parseProjection(v:unknown,expected:Scope):Snapshot|null{
 if(!record(v)||!exactKeys(v,['scope','mode','outcome','summary','outbox']))return null;
 const scope=scopeOf(v.scope);if(!scope||!sameScope(scope,expected)||typeof v.mode!=='string'||!modes.includes(v.mode as Mode)||typeof v.outcome!=='string'||!outcomes.includes(v.outcome as Outcome)||!bounded(v.summary)||!Array.isArray(v.outbox)||v.outbox.length>16)return null;
 const mode=v.mode as Mode,outcome=v.outcome as Outcome,summary=v.summary;
 // Only existing isolated outbox proof supports full and silent-success envelopes.
 const expectsEnvelope=(mode==='full'&&outcome==='succeeded')||(mode!=='change-only'&&outcome==='failed');
 if(expectsEnvelope===false&&v.outbox.length!==0)return null;
 if(expectsEnvelope&&v.outbox.length===0)return null;
 let outbox:Envelope|null=null;
 for(const row of v.outbox){
   if(!record(row)||!exactKeys(row,['scope','messageId','outcome','summary']))return null;
   const rowScope=scopeOf(row.scope);
   if(!rowScope||!sameScope(rowScope,expected)||!id(row.messageId)||row.outcome!==outcome||row.summary!==summary||(row.outcome!=='succeeded'&&row.outcome!=='failed'))return null;
   const candidate:Envelope=Object.freeze({scope:rowScope,messageId:row.messageId,outcome:row.outcome,summary});
   if(outbox&&(outbox.messageId!==candidate.messageId))return null;
   outbox=candidate;
 }
 return Object.freeze({scope,mode,outcome,summary,outbox});
}
export function outcomeLabel(outcome:Outcome):string{
 switch(outcome){case 'waiting':return 'Routine running or waiting';case 'reconciling':return 'Outcome unresolved';case 'succeeded':return 'Success recorded';case 'failed':return 'Failure recorded';case 'cancelled':return 'Cancellation recorded';case 'skipped':return 'Skipped occurrence recorded';}
}
export function deliveryLabel(s:Snapshot):string{
 if(s.outbox)return 'Origin envelope recorded · not delivered';
 if(s.outcome==='waiting')return 'No terminal result recorded';
 if(s.outcome==='reconciling')return 'Reconciliation required · no automatic retry';
 if(s.mode==='change-only')return 'Change comparison not available · no delivery claim';
 if(s.mode==='silent-success'&&s.outcome==='succeeded')return 'Quiet success · log only';
 return 'No origin envelope recorded';
}
export type ReviewState=Readonly<{scope:Scope;online:boolean;status:'idle'|'loading'|'ready'|'offline'|'unavailable';snapshot:Snapshot|null}>;
export type ReadProjection=(scope:Scope)=>Promise<unknown>;
export function createReview(initial:Scope,read:ReadProjection,notify:(state:ReviewState)=>void){
 let scope=scopeOf(initial);if(!scope)throw Error('Invalid synthetic scope');
 let generation=0,validSelection=true;
 const witness=new Map<string,Snapshot>();
 const terminal=(s:Snapshot)=>s.outcome!=='waiting'&&s.outcome!=='reconciling';
 function consistent(snapshot:Snapshot):boolean{
   const key=JSON.stringify(scopeKeys.map(k=>snapshot.scope[k])),prior=witness.get(key);
   if(prior)return prior.mode===snapshot.mode&&prior.outcome===snapshot.outcome&&prior.summary===snapshot.summary&&(prior.outbox?.messageId??null)===(snapshot.outbox?.messageId??null);
   if(!terminal(snapshot))return true;
   if(witness.size>=64)return false;
   witness.set(key,snapshot);return true;
 }
 let state:ReviewState=Object.freeze({scope,online:true,status:'idle',snapshot:null});
 function emit(next:ReviewState){state=Object.freeze(next);notify(state);}
 function select(candidate:unknown){generation++;const next=scopeOf(candidate);validSelection=next!==null;if(!next){emit({scope:state.scope,online:state.online,status:state.online?'unavailable':'offline',snapshot:null});throw Error('Invalid synthetic scope');}emit({scope:next,online:state.online,status:state.online?'idle':'offline',snapshot:null});}
 function connect(online:boolean){if(state.online===online)return;generation++;emit({scope:state.scope,online,status:online?(validSelection?'idle':'unavailable'):'offline',snapshot:null});}
 async function refresh(){
   if(!validSelection||!state.online||state.status==='loading')return;
   const attempt=++generation,selected=state.scope;
   emit({scope:selected,online:true,status:'loading',snapshot:null});
   let snapshot:Snapshot|null;
   try{snapshot=parseProjection(await read(selected),selected);}catch{snapshot=null;}
   if(attempt!==generation||!state.online||!validSelection||!sameScope(state.scope,selected))return;
   if(snapshot&&!consistent(snapshot))snapshot=null;
   emit({scope:selected,online:true,status:snapshot?'ready':'unavailable',snapshot});
 }
 return {current:()=>state,select,connect,refresh};
}
