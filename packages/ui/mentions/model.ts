export const LIMITS = Object.freeze({roster:128,results:24,selected:32,query:160,name:120,detail:160,id:256});

type Scope = Readonly<{viewer:string;workspace:string;thread:string;authorizationRevision:string}>;
type Member = Readonly<{id:string;name:string;detail:string;mentionable:boolean}>;
type Snapshot = Readonly<{scope:Scope;rosterRevision:string;members:readonly Member[]}>;
type Display = Readonly<{name:string;detail:string}>;
type Selected = Readonly<({available:true}&Display)|{available:false}>;
export type View = Readonly<{version:number;connected:boolean;query:string;matching:number;rows:readonly Display[];
  selected:readonly Selected[];needsReset:boolean;canProject:boolean;canSelect:boolean}>;
export type Projection = Readonly<{scope:Scope;rosterRevision:string;mentions:readonly string[]}>;

const scopeFields = ["viewer","workspace","thread","authorizationRevision"] as const;
const memberFields = ["id","name","detail","mentionable"] as const;

function exact<K extends string>(value:unknown,keys:readonly K[]):value is Record<K,unknown> {
  if(!value||typeof value!=="object"||Array.isArray(value))return false;
  const proto=Object.getPrototypeOf(value);
  return (proto===Object.prototype||proto===null)&&Reflect.ownKeys(value).length===keys.length&&keys.every(k=>{
    const descriptor=Object.getOwnPropertyDescriptor(value,k);return descriptor&&Object.hasOwn(descriptor,"value");
  });
}
const id=(value:unknown):value is string=>typeof value==="string"&&value.length>0&&value.length<=2*LIMITS.id&&
  !/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(value)&&Array.from(value).length<=LIMITS.id;
const text=(value:unknown,max:number):value is string=>typeof value==="string"&&value.length<=max&&
  !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\uD800-\uDFFF]/u.test(value);
const label=(value:unknown,max:number):value is string=>text(value,max)&&value.trim().length>0;
const normalize=(s:string)=>s.normalize("NFC").toLowerCase().trim().replace(/\s+/gu," ");
const display=(m:Member):Display=>Object.freeze({name:m.name,detail:m.detail});
const sameScope=(a:Scope,b:Scope)=>scopeFields.every(k=>a[k]===b[k]);

function parse(value:unknown):Snapshot|null {
  if(!exact(value,["scope","rosterRevision","members"])||!exact(value.scope,scopeFields)||!id(value.rosterRevision)||
    !Array.isArray(value.members)||value.members.length>LIMITS.roster)return null;
  const {viewer,workspace,thread,authorizationRevision}=value.scope;
  if(!id(viewer)||!id(workspace)||!id(thread)||!id(authorizationRevision))return null;
  const ids=new Set<string>(),labels=new Set<string>(),members:Member[]=[];
  for(const entry of value.members){
    if(!exact(entry,memberFields)||!id(entry.id)||ids.has(entry.id)||!label(entry.name,LIMITS.name)||
      !label(entry.detail,LIMITS.detail)||typeof entry.mentionable!=="boolean")return null;
    ids.add(entry.id);
    if(!entry.mentionable)continue;
    const name=entry.name.trim(),detail=entry.detail.trim(),pair=JSON.stringify([normalize(name),normalize(detail)]);
    if(labels.has(pair))return null;
    labels.add(pair);
    members.push(Object.freeze({id:entry.id,name,detail,mentionable:true}));
  }
  return Object.freeze({scope:Object.freeze({viewer,workspace,thread,authorizationRevision}),
    rosterRevision:value.rosterRevision,members:Object.freeze(members)});
}
function same(a:Snapshot|null,b:Snapshot|null):boolean {
  if(!a||!b)return a===b;
  return sameScope(a.scope,b.scope)&&a.rosterRevision===b.rosterRevision&&a.members.length===b.members.length&&
    a.members.every((m,i)=>m.id===b.members[i].id&&m.name===b.members[i].name&&m.detail===b.members[i].detail);
}

export function createMentionPicker(host:Readonly<{current():unknown}>){
  let snapshot:Snapshot|null=null,selected:string[]=[],query="",version=0,disconnected=false,disposed=false,resetPending=false;
  const unavailable=new Set<string>();
  function sync(){
    let next:Snapshot|null=null;
    if(!disposed&&!disconnected){try{next=parse(host.current());}catch{next=null;}}
    if(same(snapshot,next))return;
    if(!snapshot||!next||!sameScope(snapshot.scope,next.scope)){
      const sameConversation=!snapshot||!next||(snapshot.scope.viewer===next.scope.viewer&&snapshot.scope.workspace===next.scope.workspace&&snapshot.scope.thread===next.scope.thread);
      resetPending=sameConversation&&(resetPending||selected.length>0);
      selected=[];unavailable.clear();query="";
    }else{
      const currentIds=new Set(next.members.map(m=>m.id));
      for(const selectedId of selected)if(!currentIds.has(selectedId))unavailable.add(selectedId);
    }
    snapshot=next;version++;
  }
  function matches(){
    if(!snapshot||resetPending)return [];
    const terms=normalize(query).split(" ").filter(Boolean),already=new Set(selected);
    return snapshot.members.filter(m=>{
      if(already.has(m.id))return false;
      const candidate=normalize(m.name+" "+m.detail);
      return terms.every(term=>candidate.includes(term));
    });
  }
  function available(){
    const members=new Map(snapshot?.members.map(m=>[m.id,m]));
    return selected.map(id=>unavailable.has(id)?undefined:members.get(id));
  }
  function view():View {
    sync();
    const matching=matches(),selection=available();
    return Object.freeze({version,connected:snapshot!==null,query,matching:matching.length,
      rows:Object.freeze(matching.slice(0,LIMITS.results).map(display)),
      selected:Object.freeze(selection.map(m=>Object.freeze(m?{available:true as const,...display(m)}:{available:false as const}))),
      needsReset:snapshot!==null&&resetPending,canProject:snapshot!==null&&!resetPending&&selection.every(Boolean),
      canSelect:snapshot!==null&&!resetPending&&selected.length<LIMITS.selected});
  }
  function current(token:number){sync();return snapshot!==null&&version===token;}
  function setQuery(token:number,value:unknown){
    if(!current(token)||resetPending||!text(value,LIMITS.query))return false;
    if(query!==value){query=value;version++;}
    return true;
  }
  function choose(token:number,index:number){
    if(!current(token)||resetPending||selected.length>=LIMITS.selected||!Number.isSafeInteger(index)||index<0||index>=LIMITS.results)return false;
    const member=matches()[index];
    if(!member)return false;
    selected.push(member.id);query="";version++;return true;
  }
  function remove(token:number,index:number){
    if(!current(token)||!Number.isSafeInteger(index)||index<0||index>=selected.length)return false;
    unavailable.delete(selected[index]);selected.splice(index,1);version++;return true;
  }
  function project(token:number):Projection|null{
    if(!current(token)||!snapshot||resetPending||!available().every(Boolean))return null;
    return Object.freeze({scope:snapshot.scope,rosterRevision:snapshot.rosterRevision,mentions:Object.freeze([...selected])});
  }
  function acknowledgeReset(token:number){
    if(!current(token)||!resetPending)return false;
    resetPending=false;version++;return true;
  }
  function disconnect(){disconnected=true;sync();}
  function resume(){if(!disposed){disconnected=false;sync();}}
  function dispose(){disposed=true;disconnect();}
  return Object.freeze({view,setQuery,choose,remove,project,acknowledgeReset,disconnect,resume,dispose});
}
export type MentionPicker=ReturnType<typeof createMentionPicker>;
