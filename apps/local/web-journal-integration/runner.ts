import {fork} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createFixtureDiagnostics} from './phase-diagnostics.ts';
import {privateFixtureDirectory,fixtureTokens,type Tenant,type FixtureEvidence,type FixtureRun} from './host.ts';
export type FixtureConfig=Readonly<{directory:string;tokens:readonly [string,string];roomSwitching?:true}>;
export function createFixture():FixtureConfig{
  const directory=realpathSync(mkdtempSync(join(realpathSync(tmpdir()),'nimmee-web-journal-')));
  privateFixtureDirectory(directory);return Object.freeze({directory,tokens:Object.freeze([randomBytes(32).toString('hex'),randomBytes(32).toString('hex')] as const)});
}
type Exit=Readonly<{code:number|null;signal:NodeJS.Signals|null}>;
type Pending={resolve:(value:unknown)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>;diagnostic:ReturnType<ReturnType<typeof createFixtureDiagnostics>['begin']>};
export interface FixtureProcess{
  readonly pid:number;readonly port:number;readonly url:string;readonly exited:Promise<Exit>;
  request(tenant:Tenant,path:string,init?:RequestInit):Promise<Response>;
  advance(tenant:Tenant,runId:string,crash?:boolean):Promise<FixtureRun>;
  evidence(tenant:Tenant,runId:string):Promise<FixtureEvidence>;
  close():Promise<void>;
}
const isRecord=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
export async function launchFixture(config:FixtureConfig,port=0):Promise<FixtureProcess>{
  privateFixtureDirectory(config.directory);if(!fixtureTokens(config.tokens))throw new Error('Invalid synthetic fixture');
  const diagnostics=createFixtureDiagnostics();
  const worker=fork(new URL('./process.ts',import.meta.url),[],{execArgv:[],stdio:['ignore','ignore','pipe','ipc']});
  worker.once('spawn',()=>diagnostics.markProcess('spawn'));
  worker.once('close',()=>diagnostics.markProcess('close'));
  let stopped=false,current=0,closed=false;const pending=new Map<number,Pending>();worker.stderr?.resume();
  const stopPending=(error:Error)=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(error);}pending.clear();};
  const exited=new Promise<Exit>(resolve=>{worker.once('exit',(code,signal)=>{diagnostics.markProcess('exit');stopped=true;stopPending(new Error(`Fixture process exited (${code??signal??'unknown'})`));resolve({code,signal});});worker.once('error',error=>{diagnostics.markProcess('error');stopped=true;stopPending(new Error(`Fixture process unavailable (${(error as NodeJS.ErrnoException).code??'error'})`));resolve({code:null,signal:null});});});
  worker.on('message',message=>{
    if(!isRecord(message)||typeof message.id!=='number')return;
    const item=pending.get(message.id);if(!item)return;item.diagnostic.mark('response');pending.delete(message.id);clearTimeout(item.timer);
    if(message.ok===true)item.resolve(message.value);else item.reject(new Error(`Fixture command unavailable (${typeof message.code==='string'&&/^[A-Za-z_]+$/.test(message.code)?message.code:'unknown'})`));
  });
  function control<T>(command:Record<string,unknown>):Promise<T>{
    if(stopped||!worker.connected)return Promise.reject(new Error('Fixture process stopped'));
    const sequence=++current;const diagnostic=diagnostics.begin(command.kind);
    return new Promise<T>((resolve,reject)=>{
      const timer=setTimeout(()=>{diagnostic.mark('deadline');pending.delete(sequence);worker.kill();const details=diagnostic.deadlineDetails();reject(new Error(details?`Fixture command deadline ${details}`:'Fixture command deadline'));},7000);
      pending.set(sequence,{resolve:value=>resolve(value as T),reject,timer,diagnostic});
      diagnostic.mark('send');
      worker.send({...command,id:sequence},error=>{pending.get(sequence)?.diagnostic.mark(error?'send-error':'send-callback');if(error){const p=pending.get(sequence);if(p){pending.delete(sequence);clearTimeout(p.timer);p.reject(new Error('Fixture control unavailable'));}}});
    });
  }
  try{
    const ready=await control<{port:number}>({kind:'start',roomSwitching:config.roomSwitching===true,directory:config.directory,tokens:config.tokens,port});
    if(!worker.pid||!ready||!Number.isInteger(ready.port)||ready.port<1||ready.port>65535)throw new Error('Invalid fixture port');
    diagnostics.markProcess('start-ready');
    const url=`http://127.0.0.1:${ready.port}`,pid=worker.pid;
    return {
      pid,port:ready.port,url,exited,
      request(tenant,path,init={}){
        if((tenant!=='a'&&tenant!=='b')||!path.startsWith('/')||path.startsWith('//')||new URL(path,url).origin!==url)throw new Error('Invalid fixture request');
        const headers=new Headers({'x-nimmee-fixture-session':config.tokens[tenant==='a'?0:1],origin:url,'content-type':'application/json'});
        new Headers(init.headers).forEach((value,key)=>headers.set(key,value));
        return fetch(url+path,{...init,headers,redirect:'error',signal:AbortSignal.timeout(6000)});
      },
      advance(tenant,runId,crash=false){return control({kind:'advance',tenant,runId,crash});},
      evidence(tenant,runId){return control({kind:'evidence',tenant,runId});},
      async close(){if(closed||stopped)return;closed=true;try{await control({kind:'close'});}catch(error){if(!stopped)worker.kill();throw error;}finally{await exited;}},
    };
  }catch(error){if(!stopped)worker.kill();await exited;throw error;}
}
