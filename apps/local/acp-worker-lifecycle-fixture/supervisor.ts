import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {types} from 'node:util';
import {AcpTextClient,AcpError,type TurnResult} from '../acp-transport/client.ts';

export type WorkerIdentity=Readonly<{workspace:string;member:string;agent:string;host:string;workerId:string}>;
export type WorkerScope=WorkerIdentity&Readonly<{generation:number}>;
export type Scenario='normal'|'cancel-ack'|'cancel-end-turn'|'ignore-cancel'|'idle-linger'|'exit'|'startup-fail';
export type Grant=Readonly<{scope:WorkerScope;scenario:Scenario}>;
export type Evidence=Readonly<{pid:number|null;cwd:string|null;phase:'starting'|'ready'|'prompting'|'closing'|'closed'|'blocked';closed:boolean;reaped:boolean;cleaned:boolean;termSent:boolean;killSent:boolean;code:number|null;signal:NodeJS.Signals|null}>;
export type Outcome=Readonly<{kind:'stopped';turn:TurnResult;reaped:true}>|Readonly<{kind:'denied'|'unknown'|'failed'|'unavailable';reaped:boolean}>;
export interface WorkerHandle {
  readonly scope:WorkerScope;
  prompt(text:string,onDelta:(text:string)=>void):Promise<Outcome>;
  cancel():boolean;
  close():Promise<Evidence>;
  waitClosed():Promise<Evidence>;
  evidence():Evidence;
}
type Started=Readonly<{kind:'ready';handle:WorkerHandle}>|Readonly<{kind:'denied'}>|Readonly<{kind:'unavailable';cleanup:Evidence}>;
type Options=Readonly<{requestTimeoutMs:number;cancelTimeoutMs:number;idleMs:number}>;
type Current=(workerId:string)=>Grant|undefined;
const peer=fileURLToPath(new URL('./worker-peer.ts',import.meta.url));
const identities=['workspace','member','agent','host','workerId'] as const;
const scenarios:readonly Scenario[]=['normal','cancel-ack','cancel-end-turn','ignore-cancel','idle-linger','exit','startup-fail'];
const identifier=/^[A-Za-z0-9_-]{1,96}(?![\s\S])/;
const natural=(v:unknown,min:number,max:number):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const scenario=(v:unknown):v is Scenario=>typeof v==='string'&&(scenarios as readonly string[]).includes(v);
function detached(input:unknown,keys:readonly string[]):Record<string,unknown>|null{
  if(!input||typeof input!=='object'||types.isProxy(input)||Array.isArray(input))return null;
  const proto=Object.getPrototypeOf(input);if((proto!==Object.prototype&&proto!==null)||Reflect.ownKeys(input).length!==keys.length)return null;
  const out:Record<string,unknown>=Object.create(null);
  for(const key of keys){const d=Object.getOwnPropertyDescriptor(input,key);if(!d?.enumerable||!Object.hasOwn(d,'value'))return null;out[key]=d.value;}return out;
}
function identity(input:unknown):WorkerIdentity|null{
  const row=detached(input,identities);if(!row||!identities.every(k=>typeof row[k]==='string'&&identifier.test(row[k])))return null;
  return Object.freeze(row as WorkerIdentity);
}
function scopeOf(input:unknown):WorkerScope|null{
  const row=detached(input,[...identities,'generation']);if(!row||!identities.every(k=>typeof row[k]==='string'&&identifier.test(row[k]))||!natural(row.generation,1,2147483647))return null;
  return Object.freeze(row as WorkerScope);
}
const sameIdentity=(a:WorkerIdentity,b:WorkerIdentity)=>identities.every(k=>a[k]===b[k]);
const sameScope=(a:WorkerScope,b:WorkerScope)=>sameIdentity(a,b)&&a.generation===b.generation;
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>{resolve=r;});return {promise,resolve};}
async function bounded(done:Promise<void>,ms:number){let timer:ReturnType<typeof setTimeout>|undefined;try{return await Promise.race([done.then(()=>true),new Promise<false>(r=>{timer=setTimeout(()=>r(false),ms);})]);}finally{if(timer)clearTimeout(timer);}}
type Slot={identity:WorkerIdentity;lastGeneration:number;active:RecordState|null};
type RecordState={
  slot:Slot;scope:WorkerScope;scenario:Scenario;child:ChildProcessWithoutNullStreams|null;client:AcpTextClient|null;cwd:string|null;
  phase:Evidence['phase'];fenced:boolean;closed:boolean;reaped:boolean;cleaned:boolean;termSent:boolean;killSent:boolean;code:number|null;signal:NodeJS.Signals|null;
  exit:ReturnType<typeof deferred<void>>;finished:ReturnType<typeof deferred<Evidence>>;retiring:Promise<Evidence>|null;idle:ReturnType<typeof setTimeout>|null;poll:ReturnType<typeof setInterval>|null;
};
const evidence=(r:RecordState):Evidence=>Object.freeze({pid:r.child?.pid??null,cwd:r.cwd,phase:r.phase,closed:r.closed,reaped:r.reaped,cleaned:r.cleaned,termSent:r.termSent,killSent:r.killSent,code:r.code,signal:r.signal});
const outcome=(kind:'denied'|'unknown'|'failed'|'unavailable',r:RecordState):Outcome=>Object.freeze({kind,reaped:r.reaped});
function optionsOf(input:Options):Options{
  const o=detached(input,['requestTimeoutMs','cancelTimeoutMs','idleMs']);
  if(!o||!natural(o.requestTimeoutMs,1,10000)||!natural(o.cancelTimeoutMs,1,2000)||!natural(o.idleMs,1,10000))throw Error('Invalid fixture deadline');
  return Object.freeze({requestTimeoutMs:o.requestTimeoutMs,cancelTimeoutMs:o.cancelTimeoutMs,idleMs:o.idleMs});
}

export function createAcpWorkerSupervisor(enrolled:readonly WorkerIdentity[],current:Current,options:Options={requestTimeoutMs:4000,cancelTimeoutMs:250,idleMs:4000}){
  const config=optionsOf(options);
  if(!Array.isArray(enrolled)||enrolled.length<1||enrolled.length>2||typeof current!=='function')throw Error('Invalid fixture enrollment');
  const slots=new Map<string,Slot>();
  for(const item of enrolled){const i=identity(item);if(!i||slots.has(i.workerId))throw Error('Invalid fixture enrollment');slots.set(i.workerId,{identity:i,lastGeneration:0,active:null});}
  let closing=false;
  function observed(s:WorkerScope):Scenario|undefined{
    try{
      if(closing)return;
      const grant=detached(current(s.workerId),['scope','scenario']);
      if(closing||!grant||!scenario(grant.scenario))return;
      const g=scopeOf(grant.scope);
      if(!closing&&g&&sameScope(g,s))return grant.scenario;
    }catch{return;}
  }
  function parentFresh(r:RecordState){
    if(closing||r.slot.lastGeneration!==r.scope.generation)return false;
    const mode=observed(r.scope);
    return !closing&&r.slot.lastGeneration===r.scope.generation&&mode===r.scenario;
  }
  function activeFresh(r:RecordState){
    if(r.slot.active!==r||r.retiring)return false;
    return parentFresh(r)&&r.slot.active===r&&!r.retiring;
  }
  function clearClocks(r:RecordState){if(r.idle!==null){clearTimeout(r.idle);r.idle=null;}if(r.poll!==null){clearInterval(r.poll);r.poll=null;}}
  function retire(r:RecordState):Promise<Evidence>{
    if(r.retiring)return r.retiring;
    r.phase='closing';r.fenced=true;clearClocks(r);
    r.retiring=(async()=>{
      r.client?.close();
      const child=r.child;
      if(child){
        child.stdin.destroy();child.stdout.destroy();
        if(!r.closed&&!await bounded(r.exit.promise,100)){
          try{r.termSent=child.kill('SIGTERM');}catch{}
          if(!r.closed&&!await bounded(r.exit.promise,150)){
            try{r.killSent=child.kill('SIGKILL');}catch{}
            if(!r.closed)await bounded(r.exit.promise,2000);
          }
        }
      }
      if(!child||r.closed&&(r.reaped||child.pid===undefined)){
        try{if(r.cwd!==null)rmSync(r.cwd,{recursive:true,force:true});r.cleaned=true;}catch{}
      }
      if(r.cleaned){
        r.phase='closed';
        if(r.slot.active===r)r.slot.active=null;
      }else r.phase='blocked';
      const proof=evidence(r);r.finished.resolve(proof);return proof;
    })();
    return r.retiring;
  }
  function handleFor(r:RecordState):WorkerHandle{
    return Object.freeze({
      scope:r.scope,
      async prompt(text:string,onDelta:(text:string)=>void):Promise<Outcome>{
        if(!activeFresh(r)||r.phase!=='ready'||!r.client){if(r.slot.active===r&&!parentFresh(r))void retire(r);return outcome('denied',r);}
        if(typeof onDelta!=='function')return outcome('denied',r);
        if(r.idle!==null){clearTimeout(r.idle);r.idle=null;}
        r.phase='prompting';
        let turn:TurnResult|null=null,disposition:'unknown'|'failed'='failed';
        try{
          turn=await r.client.prompt(text,fragment=>{
            if(!activeFresh(r)){void retire(r);return;}
            if(!r.fenced)onDelta(fragment);
            if(!activeFresh(r))void retire(r);
          });
        }catch(error){disposition=error instanceof AcpError&&error.uncertain?'unknown':'failed';}
        const proof=await retire(r);
        if(!parentFresh(r)||!proof.cleaned||!proof.reaped)return outcome('unknown',r);
        if(!turn)return outcome(disposition,r);
        return Object.freeze({kind:'stopped',turn,reaped:true});
      },
      cancel(){
        if(!activeFresh(r)||r.phase!=='prompting'||!r.client){if(r.slot.active===r&&!parentFresh(r))void retire(r);return false;}
        r.fenced=true;return r.client.cancel();
      },
      close(){return retire(r);},
      waitClosed(){return r.finished.promise;},
      evidence(){return evidence(r);},
    });
  }
  async function start(input:unknown):Promise<Started>{
    const s=scopeOf(input);if(!s)return {kind:'denied'};
    const slot=slots.get(s.workerId),mode=observed(s);
    if(!slot||!sameIdentity(slot.identity,s)||slot.active||s.generation<=slot.lastGeneration||!mode)return {kind:'denied'};
    slot.lastGeneration=s.generation;
    const r:RecordState={slot,scope:s,scenario:mode,child:null,client:null,cwd:null,phase:'starting',fenced:false,closed:false,reaped:false,cleaned:false,termSent:false,killSent:false,code:null,signal:null,exit:deferred<void>(),finished:deferred<Evidence>(),retiring:null,idle:null,poll:null};
    slot.active=r;
    try{
      const allocated=mkdtempSync(join(tmpdir(),'nimmee-acp-worker-'));r.cwd=allocated;r.cwd=realpathSync(allocated);
      if(!activeFresh(r))throw Error('Fixture authority unavailable');
      const nonce=randomBytes(16).toString('hex');
      const child=spawn(process.execPath,[peer,mode,nonce],{cwd:r.cwd,stdio:'pipe',env:process.platform==='win32'?{SystemRoot:process.env.SystemRoot??'C:\\Windows'}:{},shell:false,windowsHide:true,detached:false});
      r.child=child;
      child.once('error',()=>{void retire(r);});
      child.once('close',(code,signal)=>{
        r.closed=true;r.code=code;r.signal=signal;r.reaped=child.pid!==undefined&&(code!==null||signal!==null);r.exit.resolve();
        if(!r.retiring)void retire(r);
      });
      let stderrBytes=0;child.stderr.on('data',(chunk:Buffer)=>{stderrBytes+=chunk.length;if(stderrBytes>65536)void retire(r);});child.stderr.on('error',()=>{void retire(r);});
      r.client=new AcpTextClient(child.stdout,child.stdin,{cwd:r.cwd,requestTimeoutMs:config.requestTimeoutMs,cancelTimeoutMs:config.cancelTimeoutMs});
      r.poll=setInterval(()=>{if(!activeFresh(r))void retire(r);},20);
      await r.client.initialize();if(!activeFresh(r))throw Error('Fixture authority unavailable');
      await r.client.openSession();if(!activeFresh(r))throw Error('Fixture authority unavailable');
      r.phase='ready';r.idle=setTimeout(()=>{void retire(r);},config.idleMs);
      return Object.freeze({kind:'ready',handle:handleFor(r)});
    }catch{return Object.freeze({kind:'unavailable',cleanup:await retire(r)});}
  }
  return Object.freeze({start,activeCount(){return [...slots.values()].filter(s=>s.active!==null).length;},async close(){closing=true;await Promise.all([...slots.values()].flatMap(s=>s.active?[retire(s.active)]:[]));}});
}
