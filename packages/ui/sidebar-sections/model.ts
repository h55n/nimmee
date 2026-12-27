export const LIMITS=Object.freeze({sections:16,items:128,unread:9999,label:120,revisions:64});
export type Scope=Readonly<{viewer:string;workspace:string;revision:string}>;
export type Item=Readonly<{id:string;label:string;kind:"contact"|"room";unread:number}>;
export type Section=Readonly<{id:string;name:string;items:readonly Item[]}>;
export type Snapshot=Readonly<{scope:Scope;available:boolean;reason:string;sections:readonly Section[]}>;
export type Move=Readonly<{kind:"section";sectionId:string;beforeSectionId:string|null}|
  {kind:"item";itemId:string;fromSectionId:string;toSectionId:string;beforeItemId:string|null}>;
export type Receipt=Readonly<{scope:Scope;outcome:"refused"}|{scope:Scope;outcome:"accepted";revision:string}>;
export type Host={current():Snapshot|null;move(request:Readonly<{scope:Scope;move:Move}>,signal:AbortSignal):Promise<Receipt>};
export type Group=Readonly<Section&{collapsed:boolean;hiddenUnread:number}>;
export type View=Readonly<{scope:Scope|null;groups:readonly Group[];available:boolean;state:"idle"|"pending"|"refused"|"uncertain";message:string}>;

const id=(value:unknown):value is string=>typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const label=(value:unknown):value is string=>typeof value==="string"&&value.length<=LIMITS.label&&!!value.trim()&&!/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value);
const scopeOf=(raw:Scope|null|undefined):Scope|null=>raw&&id(raw.viewer)&&id(raw.workspace)&&id(raw.revision)
  ?Object.freeze({viewer:raw.viewer,workspace:raw.workspace,revision:raw.revision}):null;
const sameWorkspace=(a:Scope,b:Scope)=>a.viewer===b.viewer&&a.workspace===b.workspace;
const sameScope=(a:Scope,b:Scope)=>sameWorkspace(a,b)&&a.revision===b.revision;
const revisionKey=(s:Scope)=>JSON.stringify([s.viewer,s.workspace,s.revision]);
const same=(a:Snapshot,b:Snapshot)=>JSON.stringify(a)===JSON.stringify(b);
function parse(raw:Snapshot|null):Snapshot|null{
  if(!raw||typeof raw!=="object"||typeof raw.available!=="boolean"||(raw.available?raw.reason!=="":!label(raw.reason))||
    !Array.isArray(raw.sections)||raw.sections.length>LIMITS.sections)return null;
  const scope=scopeOf(raw.scope);if(!scope)return null;
  const sections:Section[]=[],sectionIds=new Set<string>(),itemIds=new Set<string>();
  for(const section of raw.sections){
    if(!section||!id(section.id)||sectionIds.has(section.id)||!label(section.name)||!Array.isArray(section.items))return null;
    sectionIds.add(section.id);const items:Item[]=[];
    for(const item of section.items){
      if(itemIds.size>=LIMITS.items||!item||!id(item.id)||itemIds.has(item.id)||!label(item.label)||
        (item.kind!=="contact"&&item.kind!=="room")||!Number.isSafeInteger(item.unread)||item.unread<0||item.unread>LIMITS.unread)return null;
      itemIds.add(item.id);items.push(Object.freeze({id:item.id,label:item.label,kind:item.kind,unread:item.unread}));
    }
    sections.push(Object.freeze({id:section.id,name:section.name,items:Object.freeze(items)}));
  }
  return Object.freeze({scope,available:raw.available,reason:raw.reason,sections:Object.freeze(sections)});
}
function order(groups:readonly Section[]){return JSON.stringify(groups.map(section=>[section.id,section.items.map(item=>item.id)]));}
export function applyMove(snapshot:Snapshot,move:Move):readonly Section[]|null{
  if(!move||typeof move!=="object")return null;
  const original=snapshot.sections;
  const sections=original.map(s=>({id:s.id,name:s.name,items:[...s.items]}));
  if(move.kind==="section"){
    if(!id(move.sectionId)||(move.beforeSectionId!==null&&!id(move.beforeSectionId))||move.beforeSectionId===move.sectionId)return null;
    const index=sections.findIndex(s=>s.id===move.sectionId);if(index<0)return null;
    const [section]=sections.splice(index,1);
    const before=move.beforeSectionId===null?sections.length:sections.findIndex(s=>s.id===move.beforeSectionId);
    if(before<0)return null;sections.splice(before,0,section);
  }else if(move.kind==="item"){
    if(!id(move.itemId)||!id(move.fromSectionId)||!id(move.toSectionId)||(move.beforeItemId!==null&&!id(move.beforeItemId))||move.itemId===move.beforeItemId)return null;
    const from=sections.find(s=>s.id===move.fromSectionId),to=sections.find(s=>s.id===move.toSectionId);
    if(!from||!to)return null;const index=from.items.findIndex(i=>i.id===move.itemId);if(index<0)return null;
    const [item]=from.items.splice(index,1);
    const before=move.beforeItemId===null?to.items.length:to.items.findIndex(i=>i.id===move.beforeItemId);
    if(before<0)return null;to.items.splice(before,0,item);
  }else return null;
  if(order(sections)===order(original))return null;
  return Object.freeze(sections.map(s=>Object.freeze({...s,items:Object.freeze(s.items)})));
}
export function relativeItem(snapshot:Snapshot,sectionId:string,itemId:string,step:-1|1):Move|null{
  const section=snapshot.sections.find(s=>s.id===sectionId);
  if(!section||(step!==-1&&step!==1))return null;
  const index=section.items.findIndex(i=>i.id===itemId),target=index+step;
  if(index<0||target<0||target>=section.items.length)return null;
  const before=step===-1?section.items[target].id:section.items[target+1]?.id??null;
  return {kind:"item",itemId,fromSectionId:sectionId,toSectionId:sectionId,beforeItemId:before};
}
export function relativeSection(snapshot:Snapshot,sectionId:string,step:-1|1):Move|null{
  if(step!==-1&&step!==1)return null;
  const index=snapshot.sections.findIndex(s=>s.id===sectionId),target=index+step;
  if(index<0||target<0||target>=snapshot.sections.length)return null;
  return {kind:"section",sectionId,beforeSectionId:step===-1?snapshot.sections[target].id:snapshot.sections[target+1]?.id??null};
}
export function createSidebarSections(host:Host){
  let snapshot:Snapshot|null=null,disconnected=true,disposed=false,generation=0,active:AbortController|null=null,state:View["state"]="idle";
  const collapsed=new Set<string>(),blocked=new Set<string>(),listeners=new Set<(v:View)=>void>();
  let notice="";
  function read(){try{return parse(host.current());}catch{return null;}}
  function view():View{
    const groups=snapshot?.sections.map(s=>Object.freeze({id:s.id,name:s.name,items:collapsed.has(s.id)?Object.freeze([]):s.items,
      collapsed:collapsed.has(s.id),hiddenUnread:collapsed.has(s.id)?s.items.reduce((n,i)=>n+i.unread,0):0}))??[];
    const available=!!snapshot?.available&&(state==="idle"||state==="refused")&&!blocked.has(revisionKey(snapshot.scope))&&blocked.size<LIMITS.revisions;
    return Object.freeze({scope:snapshot?.scope??null,groups:Object.freeze(groups),available,state,
      message:!snapshot?"Connect to view your sections.":state==="pending"?"Updating order.":state==="uncertain"?"Order update is uncertain. Wait for the host to reconcile.":state==="refused"?"Order update was refused. No change is confirmed.":!snapshot.available?snapshot.reason:blocked.size>=LIMITS.revisions?"This session reached its update limit. Ask the host to reconcile before opening a new session.":notice});
  }
  function notify(){const v=view();for(const l of listeners)l(v);}
  function abort(){generation++;const old=active;active=null;old?.abort();}
  function replace(next:Snapshot|null,feedback=""){
    if(!snapshot||!next||!sameWorkspace(snapshot.scope,next.scope))collapsed.clear();
    else for(const key of collapsed)if(!next.sections.some(s=>s.id===key))collapsed.delete(key);
    notice=feedback;snapshot=next;state=next&&blocked.has(revisionKey(next.scope))?"uncertain":"idle";abort();notify();
  }
  function sync(){if(disposed||disconnected)return false;const fresh=read();if(!snapshot||!fresh||!same(snapshot,fresh))replace(fresh);return !!snapshot;}
  function refresh(){if(disposed)return false;disconnected=false;return sync();}
  function disconnect(){disconnected=true;replace(null);}
  function toggle(expected:Scope,sectionId:string){
    if(disposed||disconnected||!expected||!snapSame(expected)||!sync()||!snapSame(expected)||!snapshot?.sections.some(s=>s.id===sectionId))return false;
    if(collapsed.has(sectionId))collapsed.delete(sectionId);else collapsed.add(sectionId);notice="";notify();return true;
  }
  function snapSame(expected:Scope){const scope=scopeOf(expected);return !!scope&&!!snapshot&&sameScope(scope,snapshot.scope);}
  function candidate(expected:Scope,move:Move){
    if(disposed||disconnected||!snapshot||!view().available||!snapSame(expected)||!move||typeof move!=="object")return null;
    if(move.kind==="item"&&(collapsed.has(move.fromSectionId)||(collapsed.has(move.toSectionId)&&move.beforeItemId!==null)))return null;
    if(move.kind!=="item"&&move.kind!=="section")return null;
    const stableMove=move.kind==="section"?Object.freeze({kind:"section" as const,sectionId:move.sectionId,beforeSectionId:move.beforeSectionId}):
      Object.freeze({kind:"item" as const,itemId:move.itemId,fromSectionId:move.fromSectionId,toSectionId:move.toSectionId,beforeItemId:move.beforeItemId});
    const target=applyMove(snapshot,stableMove);if(!target)return null;
    return {original:snapshot,target,stableMove};
  }
  async function request(expected:Scope,move:Move):Promise<boolean>{
    const initial=candidate(expected,move);if(!initial)return false;
    const {original,target,stableMove}=initial;
    const fresh=read();
    if(!fresh||!same(original,fresh)){replace(fresh);return false;}
    const controller=new AbortController(),sequence=++generation;
    active=controller;state="pending";notify();
    const live=()=>!disposed&&!disconnected&&sequence===generation&&active===controller&&snapshot===original&&!controller.signal.aborted;
    if(!live())return false;
    const final=read();
    if(!final||!same(original,final)){replace(final);return false;}
    const key=revisionKey(original.scope);blocked.add(key);
    let receipt:Receipt|undefined;
    try{receipt=await host.move(Object.freeze({scope:original.scope,move:stableMove}),controller.signal);}catch{receipt=undefined;}
    if(!live())return false;
    const latest=read();active=null;
    let accepted=false,refused=false;
    try{
      const returned=scopeOf(receipt?.scope);
      if(returned&&sameScope(returned,original.scope)){
        refused=receipt?.outcome==="refused"&&!!latest&&same(original,latest);
        accepted=receipt?.outcome==="accepted"&&id(receipt.revision)&&receipt.revision!==original.scope.revision&&
          !!latest&&sameWorkspace(latest.scope,original.scope)&&latest.scope.revision===receipt.revision&&order(latest.sections)===order(target);
      }
    }catch{accepted=false;refused=false;}
    if(refused){blocked.delete(key);state="refused";notify();return false;}
    if(accepted&&latest){replace(latest,"Order updated.");return true;}
    if(!latest||!same(original,latest)){replace(latest,latest&&sameWorkspace(original.scope,latest.scope)?"Order update could not be confirmed. Current host order shown.":"");return false;}
    state="uncertain";notify();return false;
  }
  function moveItem(expected:Scope,sectionId:string,itemId:string,step:-1|1){
    const m=snapshot?relativeItem(snapshot,sectionId,itemId,step):null;return m?request(expected,m):Promise.resolve(false);
  }
  function moveSection(expected:Scope,sectionId:string,step:-1|1){
    const m=snapshot?relativeSection(snapshot,sectionId,step):null;return m?request(expected,m):Promise.resolve(false);
  }
  return {view,refresh,disconnect,toggle,request,moveItem,moveSection,
    subscribe(listener:(v:View)=>void){if(disposed)return()=>{};listeners.add(listener);listener(view());return()=>{listeners.delete(listener);};},
    dispose(){if(disposed)return;disposed=true;disconnected=true;snapshot=null;collapsed.clear();blocked.clear();state="idle";abort();listeners.clear();}
  };
}
