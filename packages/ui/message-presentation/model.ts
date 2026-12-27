export const LIMITS=Object.freeze({rows:128,text:16_000,visibleUnits:256_000,label:120,attempts:64});
export type Scope=Readonly<{viewer:string;workspace:string;thread:string;revision:string;snapshot:string}>;
export type Envelope=Readonly<{id:string;recoverable:boolean;message:unknown}>;
export type VisibleSnapshot=Readonly<{scope:Scope;rows:readonly Envelope[]}>;
export type Delivery="queued"|"sending"|"sent"|"delivered"|"received"|"failed";
export type Message=Readonly<{kind:"message";key:string;id:string;author:string;timestamp:string;edited:boolean;delivery:Delivery;text:string}>;
export type Broken=Readonly<{kind:"broken";key:string;id:string|null;recoverable:boolean;reason:"malformed"|"limit"}>;
type Row=Message|Broken;
type Normalized=Readonly<{scope:Scope;rows:readonly Row[]}>;
export type Receipt=Readonly<{scope:Scope;outcome:"refused"}|{scope:Scope;outcome:"accepted";snapshot:string}>;
export type Host={current():VisibleSnapshot|null;recover(request:Readonly<{scope:Scope;messageId:string}>,signal:AbortSignal):Promise<Receipt>};
export type DisplayRow=Readonly<(Message&{localTime:string})|(Broken&{canRetry:boolean;pending:boolean})>;
export type Group=Readonly<{day:string|null;rows:readonly DisplayRow[]}>;
export type View=Readonly<{scope:Scope|null;enteredZone:string;zone:string|null;groups:readonly Group[];status:string;zoneError:boolean}>;
const id=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
const visibleText=(v:unknown,max:number):v is string=>typeof v==="string"&&v.length<=max&&!/[\u0000-\u0008\u000b\u000c\u000d-\u001f\u007f-\u009f]/u.test(v);
const author=(v:unknown):v is string=>visibleText(v,LIMITS.label)&&!!v.trim()&&!/[\n\t\u202a-\u202e\u2066-\u2069]/u.test(v);
const delivery=(v:unknown):v is Delivery=>typeof v==="string"&&["queued","sending","sent","delivered","received","failed"].includes(v);
function timestamp(v:unknown):v is string{
  if(typeof v!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(v))return false;
  const t=Date.parse(v);return Number.isFinite(t)&&t>=0&&new Date(t).toISOString()===v;
}
function scopeOf(raw:Scope|null|undefined):Scope|null{
  if(!raw||![raw.viewer,raw.workspace,raw.thread,raw.revision,raw.snapshot].every(id))return null;
  return Object.freeze({viewer:raw.viewer,workspace:raw.workspace,thread:raw.thread,revision:raw.revision,snapshot:raw.snapshot});
}
const sameAuthority=(a:Scope,b:Scope)=>a.viewer===b.viewer&&a.workspace===b.workspace&&a.thread===b.thread&&a.revision===b.revision;
const sameScope=(a:Scope,b:Scope)=>sameAuthority(a,b)&&a.snapshot===b.snapshot;
const same=(a:Normalized,b:Normalized)=>JSON.stringify(a)===JSON.stringify(b);
const targetKey=(scope:Scope,messageId:string)=>JSON.stringify([scope.viewer,scope.workspace,scope.thread,scope.revision,scope.snapshot,messageId]);
function safeId(row:Envelope){try{return row&&id(row.id)?row.id:null;}catch{return null;}}
function decode(row:Envelope,key:string,messageId:string):Message|null{
  try{
    const value=row.message;
    if(!value||typeof value!=="object")return null;
    const m=value as Record<string,unknown>;
    if(!author(m.author)||!timestamp(m.timestamp)||typeof m.edited!=="boolean"||!delivery(m.delivery)||!visibleText(m.text,LIMITS.text))return null;
    return Object.freeze({kind:"message",key,id:messageId,author:m.author,timestamp:m.timestamp,edited:m.edited,delivery:m.delivery,text:m.text});
  }catch{return null;}
}
function canRecover(row:Envelope){try{return row.recoverable===true;}catch{return false;}}
function normalize(raw:VisibleSnapshot|null):Normalized|null{
  if(!raw||!Array.isArray(raw.rows)||raw.rows.length>LIMITS.rows)return null;
  const scope=scopeOf(raw.scope);if(!scope)return null;
  const slots=Array.from(raw.rows,r=>({row:r,id:safeId(r)})),counts=new Map<string,number>();
  for(const slot of slots)if(slot.id)counts.set(slot.id,(counts.get(slot.id)??0)+1);
  let units=0;
  const rows:Row[]=slots.map(({row,id:messageId},index)=>{
    const unique=messageId&&counts.get(messageId)===1?messageId:null;
    const key=unique?"message:"+unique:"broken:"+index;
    const message=unique?decode(row,key,unique):null;
    if(message){
      if(units+message.text.length>LIMITS.visibleUnits)return Object.freeze({kind:"broken",key,id:null,recoverable:false,reason:"limit"});
      units+=message.text.length;return message;
    }
    return Object.freeze({kind:"broken",key,id:unique,recoverable:!!unique&&canRecover(row),reason:"malformed"});
  });
  return Object.freeze({scope,rows:Object.freeze(rows)});
}
function formatter(zone:string){
  if(!visibleText(zone,100)||!zone.trim()||zone.trim()!==zone||/^[+-]/u.test(zone))return null;
  try{return new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23",timeZoneName:"shortOffset"});}
  catch{return null;}
}
function local(fmt:Intl.DateTimeFormat,utc:string){
  const parts=Object.fromEntries(fmt.formatToParts(new Date(utc)).map(p=>[p.type,p.value]));
  return {day:parts.year.padStart(4,"0")+"-"+parts.month+"-"+parts.day,clock:parts.hour+":"+parts.minute+":"+parts.second+" "+parts.timeZoneName};
}
export function createMessagePresentation(host:Host,initialZone:string){
  let snapshot:Normalized|null=null,enteredZone=visibleText(initialZone,100)?initialZone:"",fmt=formatter(enteredZone);
  let disconnected=true,disposed=false,generation=0,active:AbortController|null=null,pendingId:string|null=null,status="";
  const blocked=new Set<string>(),listeners=new Set<(v:View)=>void>();
  let cached:Readonly<{snapshot:Normalized;fmt:Intl.DateTimeFormat;groups:readonly {day:string|null;rows:readonly (Message&{localTime:string}|Broken)[]}[]}>|null=null;
  function read(){try{return normalize(host.current());}catch{return null;}}
  function formatted(){
    if(!snapshot||!fmt)return [];
    if(cached?.snapshot===snapshot&&cached.fmt===fmt)return cached.groups;
    const groups:{day:string|null;rows:(Message&{localTime:string}|Broken)[]}[]=[];
    for(const row of snapshot.rows){
      if(row.kind==="broken"){groups.push({day:null,rows:[row]});continue;}
      const time=local(fmt,row.timestamp),value=Object.freeze({...row,localTime:time.clock});
      const last=groups.at(-1);
      if(last?.day===time.day)last.rows.push(value);else groups.push({day:time.day,rows:[value]});
    }
    cached=Object.freeze({snapshot,fmt,groups:Object.freeze(groups.map(group=>Object.freeze({day:group.day,rows:Object.freeze(group.rows)})))});
    return cached.groups;
  }
  function view():View{
    const scope=snapshot?.scope??null;
    const groups=formatted().map(group=>Object.freeze({day:group.day,rows:Object.freeze(group.rows.map(row=>row.kind==="message"?row:Object.freeze({...row,
      canRetry:!!scope&&!!row.id&&row.recoverable&&!active&&!blocked.has(targetKey(scope,row.id))&&blocked.size<LIMITS.attempts,
      pending:row.id===pendingId&&active!==null})))}));
    const message=!snapshot?"Connect to view the conversation.":!fmt?"Choose a valid named time zone.":status||
      (blocked.size>=LIMITS.attempts?"Recovery limit reached. Ask the host to reconcile before opening another session.":"");
    return Object.freeze({scope,enteredZone,zone:fmt?.resolvedOptions().timeZone??null,groups:Object.freeze(groups),status:message,zoneError:!fmt});
  }
  function notify(){const v=view();for(const l of listeners)l(v);}
  function abort(){generation++;const old=active;active=null;pendingId=null;old?.abort();}
  function replace(next:Normalized|null,message=""){snapshot=next;cached=null;status=message;abort();notify();}
  function sync(){if(disposed||disconnected)return false;const next=read();if(!snapshot||!next||!same(snapshot,next))replace(next);return !!snapshot;}
  function refresh(){if(disposed)return false;disconnected=false;return sync();}
  function disconnect(){disconnected=true;replace(null);}
  function setZone(value:string){
    if(disposed||!visibleText(value,100))return false;
    if(value===enteredZone)return true;
    enteredZone=value;fmt=formatter(value);cached=null;status="";abort();notify();return !!fmt;
  }
  async function recover(expected:Scope,messageId:string):Promise<boolean>{
    const expect=scopeOf(expected);
    if(disposed||disconnected||!snapshot||!fmt||active||!expect||!sameScope(expect,snapshot.scope)||blocked.size>=LIMITS.attempts||!id(messageId))return false;
    const row=snapshot.rows.find(r=>r.kind==="broken"&&r.id===messageId&&r.recoverable);
    const key=targetKey(snapshot.scope,messageId);
    if(!row||blocked.has(key))return false;
    const original=snapshot,fresh=read();
    if(!fresh||!same(original,fresh)){replace(fresh);return false;}
    const controller=new AbortController(),sequence=++generation;active=controller;pendingId=messageId;status="Recovering message.";notify();
    const live=()=>!disposed&&!disconnected&&generation===sequence&&active===controller&&snapshot===original&&!controller.signal.aborted;
    if(!live())return false;
    const final=read();
    if(!final||!same(original,final)){replace(final);return false;}
    blocked.add(key);let receipt:Receipt|undefined;
    try{receipt=await host.recover(Object.freeze({scope:original.scope,messageId}),controller.signal);}catch{receipt=undefined;}
    if(!live())return false;
    const latest=read();active=null;pendingId=null;
    let accepted=false,refused=false;
    try{
      const returned=scopeOf(receipt?.scope);
      if(returned&&sameScope(original.scope,returned)){
        refused=receipt?.outcome==="refused"&&!!latest&&same(original,latest);
        accepted=receipt?.outcome==="accepted"&&id(receipt.snapshot)&&receipt.snapshot!==original.scope.snapshot&&!!latest&&
          sameAuthority(original.scope,latest.scope)&&latest.scope.snapshot===receipt.snapshot&&latest.rows.some(r=>r.kind==="message"&&r.id===messageId);
      }
    }catch{accepted=false;refused=false;}
    if(accepted&&latest){replace(latest,"Message restored.");return true;}
    if(refused){blocked.delete(key);status="Message recovery was refused.";notify();return false;}
    if(!latest||!same(original,latest)){replace(latest,latest&&sameAuthority(original.scope,latest.scope)?"Recovery could not be confirmed. Current visible snapshot shown.":"");return false;}
    status="Recovery is uncertain. Wait for a refreshed conversation.";notify();return false;
  }
  return {view,refresh,disconnect,setZone,recover,subscribe(listener:(v:View)=>void){if(disposed)return()=>{};listeners.add(listener);listener(view());return()=>{listeners.delete(listener);};},
    dispose(){if(disposed)return;disposed=true;disconnected=true;snapshot=null;cached=null;blocked.clear();status="";abort();listeners.clear();}};
}
