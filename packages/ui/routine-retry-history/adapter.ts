import {readPage,readScope,retryHistory,type Scope,type Request} from './model.ts';

export type HostScope = Readonly<{workspace:string;owner:string;routine:string;worker:string;epoch:string;revision:string;grantRevision:string;generation:string}>;
export type HostGrant = Readonly<HostScope & {expiresAtMs:number;canRead:boolean;canWake:boolean;canAdmit:boolean;canReconcile:boolean}>;
export type Enrollment = Readonly<{device:number;memberRevision:number;deviceRevision:number;active:boolean}>;
export type ReadBody = Readonly<{cursor:string|null;limit:number}>;
export type FixtureReader = (body:ReadBody,signal:AbortSignal)=>Promise<unknown>;
export type ReaderBinding = Readonly<{
  scope:HostScope;
  grant:HostGrant;
  enrollment:Enrollment;
  readRetryHistory:FixtureReader;
}>;
export type TrustedFixtureSource = Readonly<{
  current:()=>ReaderBinding|undefined;
  now:()=>number;
  subscribe:(invalidate:()=>void)=>()=>void;
}>;
type Snapshot = Readonly<{
  binding:ReaderBinding;
  fingerprint:string;
  scope:Scope;
  reader:FixtureReader;
  expires:number;
}>;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?![\s\S])/u;
const cursor=/^[a-f0-9]{64}(?![\s\S])/u;
const identifier=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}(?![\s\S])/u;
const hostFields=['workspace','owner','routine','worker','epoch','revision','grantRevision','generation'] as const;
const exact=(value:unknown,keys:readonly string[]):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const validTime=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=253402300799999&&!Object.is(v,-0);
const positive=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0;
const unavailable=()=>new Error('Scoped retry history unavailable. Select current authority again.');
const sameScope=(a:Scope,b:Scope)=>a.actor===b.actor&&a.workspace===b.workspace&&a.task===b.task&&a.authorityEpoch===b.authorityEpoch&&a.revision===b.revision&&a.grantRevision===b.grantRevision;

function snapshot(raw:unknown):Snapshot|undefined{
  if(!exact(raw,['scope','grant','enrollment','readRetryHistory']))return;
  const {scope,grant,enrollment,readRetryHistory}=raw;
  if(!exact(scope,hostFields)||!exact(grant,[...hostFields,'expiresAtMs','canRead','canWake','canAdmit','canReconcile'])||
      typeof scope.worker!=='string'||!uuid.test(scope.worker)||typeof scope.generation!=='string'||!identifier.test(scope.generation)||
      !hostFields.every(key=>scope[key]===grant[key])||grant.canRead!==true||grant.canWake!==false||grant.canAdmit!==false||grant.canReconcile!==false||
      !validTime(grant.expiresAtMs)||!exact(enrollment,['device','memberRevision','deviceRevision','active'])||
      enrollment.active!==true||!positive(enrollment.device)||enrollment.device>2147483647||!positive(enrollment.memberRevision)||!positive(enrollment.deviceRevision)||typeof readRetryHistory!=='function')return;
  const mapped=readScope({actor:scope.owner,workspace:scope.workspace,task:scope.routine,authorityEpoch:scope.epoch,revision:scope.revision,grantRevision:scope.grantRevision});
  if(!mapped)return;
  const fingerprint=JSON.stringify([hostFields.map(key=>scope[key]),enrollment.device,enrollment.memberRevision,enrollment.deviceRevision,grant.expiresAtMs]);
  return Object.freeze({binding:raw as unknown as ReaderBinding,fingerprint,scope:mapped,reader:readRetryHistory as FixtureReader,expires:grant.expiresAtMs});
}

export function scopedRetryHistoryProposal(source:TrustedFixtureSource,onInvalidated:()=>void=()=>{},limit=20,maxRows=500){
  let selected:Snapshot|undefined,closed=false,online=true,lastClock=-1,authorityVersion=0;
  let transition=0,clearing=false;
  const emptyRows=Object.freeze([]);
  const empty=()=>Object.freeze({scope:undefined,online,mode:online?'unselected' as const:'offline' as const,rows:emptyRows,hasMore:false});
  const vm=retryHistory(async(request:Request,signal:AbortSignal)=>{
    const start=requireCurrent();
    if(!start||!sameScope(start.scope,request.scope)||signal.aborted||
       !Number.isSafeInteger(request.limit)||request.limit<1||request.limit>50||
       request.cursor!==null&&!cursor.test(request.cursor))throw unavailable();
    const body=Object.freeze({cursor:request.cursor,limit:request.limit});
    try{
      const value=await start.reader(body,signal);
      if(signal.aborted||requireCurrent()!==start)throw unavailable();
      const page=readPage(value,request.limit);
      if(!page)throw unavailable();
      return page;
    }catch{if(!signal.aborted)requireCurrent();throw unavailable();}
  },limit,maxRows);

  function invalidate(notify=true){
    authorityVersion++;selected=undefined;
    if(transition>0 && clearing)return;
    transition++;clearing=true;
    try{vm.select();if(notify){try{onInvalidated();}catch{}}}
    finally{clearing=false;transition--;}
  }
  function fresh():Snapshot|undefined{
    if(closed||!online)return;
    try{
      const t=source.now();
      if(!validTime(t)||t<lastClock)return;
      lastClock=t;
      const current=snapshot(source.current());
      return current&&t<current.expires?current:undefined;
    }catch{return;}
  }
  function requireCurrent(){
    const expected=selected;
    if(!expected)return;
    const version=authorityVersion,current=fresh();
    if(selected!==expected||authorityVersion!==version)return;
    if(!current||expected.binding!==current.binding||expected.fingerprint!==current.fingerprint||
      expected.reader!==current.reader||!sameScope(expected.scope,current.scope)){
      invalidate();return;
    }
    return expected;
  }
  const detach=(()=>{try{const unsubscribe=source.subscribe(()=>invalidate());if(typeof unsubscribe!=='function')throw unavailable();return unsubscribe;}catch{closed=true;throw unavailable();}})();
  function select(raw?:unknown){
    if(transition||closed)return false;
    transition++;
    try{
    const version=authorityVersion+1;
    invalidate(false);
    const requested=readScope(raw),authorized=fresh();
    if(authorityVersion!==version||!requested||!authorized||!sameScope(requested,authorized.scope))return false;
    selected=authorized;
    return vm.select(requested);
    }finally{transition--;}
  }
  async function read(which:'refresh'|'more'){
    if(transition)return false;
    transition++;
    let request:Promise<boolean>,start:Snapshot|undefined;
    try{start=requireCurrent();if(!start)return false;
      request=which==='refresh'?vm.refresh():vm.loadMore();
    }finally{transition--;}
    const result=await request;
    return requireCurrent()===start&&result;
  }
  function setOnline(value:boolean){
    if(value===online)return;
    online=value;transition++;
    try{invalidate();vm.setOnline(online);}finally{transition--;}
  }
  return Object.freeze({
    select,setOnline,refresh:()=>read('refresh'),loadMore:()=>read('more'),
    read(){return !transition&&requireCurrent()?vm.read():empty();},
    close(){if(!closed){closed=true;invalidate();try{detach();}catch{}}}
  });
}
