import assert from 'node:assert/strict';
import {createReadStream,mkdtempSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BackupPreflight,type Scope,type Ports,type StageIdentity,type Lookup} from '../backup-preflight/index.ts';
import {sha,type Metadata} from '../backup-preflight/manifest.ts';
import {bindStagedBackupReview} from './index.ts';
export const scope:Scope=Object.freeze({workspaceId:'synthetic-destination',subjectId:'synthetic-owner',authorizationRevision:'3',policyRevision:'9'});
const stageId='synthetic-stage',sourceWorkspace='synthetic-source';
const payloads=[Buffer.from('Synthetic profile record.'),Buffer.from('Synthetic note bytes.'),Buffer.from('Synthetic artifact content.')];
const definitions=Object.freeze([{id:'p1',kind:'profile',name:'profiles/a.json'},{id:'n1',kind:'note',name:'notes/b.txt'},{id:'a1',kind:'artifact',name:'artifacts/c.txt'}] as const);
const row=(entry:typeof definitions[number],bytes:Uint8Array):Metadata=>({id:entry.id,kind:entry.kind,name:entry.name,version:1,bytes:bytes.length,sha256:sha(bytes)});
type Hold={entered:Promise<void>;enter:()=>void;used:boolean};
function waitAbort(signal:AbortSignal|undefined):Promise<never>{return new Promise((_,reject)=>{if(!signal){reject(new Error('Fixture abort signal required'));return;}if(signal.aborted){reject(signal.reason);return;}signal.addEventListener('abort',()=>reject(signal.reason),{once:true});});}
export function createBackupReviewFixture(){
 const dir=mkdtempSync(join(tmpdir(),'nimmee-staged-backup-review-'));
 const files=new Map<string,string>(definitions.map((entry,i)=>{const path=join(dir,'stage-object-'+i);writeFileSync(path,payloads[i]);return [entry.id,path] as const;}));
 const targetFiles=[join(dir,'target-profile'),join(dir,'target-note')];writeFileSync(targetFiles[0],payloads[0]);writeFileSync(targetFiles[1],Buffer.from('Existing different synthetic note.'));
 const objects=definitions.map((entry,i)=>row(entry,payloads[i]));
 const initial=Buffer.from(JSON.stringify({version:1,sourceWorkspaceId:sourceWorkspace,objects}));
 const state={manifest:initial,generation:'1',targetRevision:'4',visible:true,authorizedTarget:true,stageOpens:0,snapshots:0,streamsOpened:0,streamsClosed:0,yieldedBytes:0,changeInventoryOnNextPair:false};
 let hold:Hold|null=null,verifies=0,rechecks=0,cancels=0,closed=false;
 const identity=():StageIdentity=>({stageId,generation:state.generation,sourceWorkspaceId:sourceWorkspace,destinationWorkspaceId:scope.workspaceId,subjectId:scope.subjectId,manifestDigest:sha(state.manifest),protection:'authenticated-decryption'});
 async function* stream(objectId:string,signal?:AbortSignal):AsyncIterable<Uint8Array>{
  const path=files.get(objectId);if(!path)throw new Error('Synthetic object unavailable');state.streamsOpened++;
  try{
   for await(const chunk of createReadStream(path,{highWaterMark:7,signal})){
    if(!(chunk instanceof Uint8Array))throw new Error('Invalid fixture stream bytes');
    state.yieldedBytes+=chunk.byteLength;yield chunk;
    const h=hold;if(h&&!h.used){h.used=true;h.enter();await waitAbort(signal);}
   }
  }finally{state.streamsClosed++;}
 }
 const ports:Ports={
  authorize(s,op,key){return key===stageId&&s.workspaceId===scope.workspaceId&&s.subjectId===scope.subjectId&&s.authorizationRevision===scope.authorizationRevision&&s.policyRevision===scope.policyRevision&&state.visible&&(op!=='inspect-target'||state.authorizedTarget);},
  async openVerifiedStage(){state.stageOpens++;return {...identity(),manifest:state.manifest,openObject:stream};},
  async currentStage(){return identity();},
  async targetInventory(_s,keys:readonly Lookup[]){
   state.snapshots++;assert.deepEqual(keys.map(k=>k.id),objects.map(x=>x.id));
   if(state.changeInventoryOnNextPair&&state.snapshots%2===0){state.targetRevision=String(Number(state.targetRevision)+1);state.changeInventoryOnNextPair=false;}
   return {workspaceId:scope.workspaceId,revision:state.targetRevision,objects:[row(definitions[0],readFileSync(targetFiles[0])),row(definitions[1],readFileSync(targetFiles[1]))]};
  },
 };
 const service=new BackupPreflight(ports),port=bindStagedBackupReview(service,scope,stageId);
 function inventoryEvidence(){return [...files.values(),...targetFiles].map(path=>({size:statSync(path).size,mtime:statSync(path).mtimeMs,sha:sha(readFileSync(path))}));}
 return {state,objects,port,verify(key:unknown,signal?:AbortSignal){verifies++;return port.verify(key,signal);},recheck(viewKey:unknown,key:unknown,signal?:AbortSignal){rechecks++;return port.recheck(viewKey,key,signal);},cancel(key:unknown){cancels++;return port.cancel(key);},
  counts:()=>({verifies,rechecks,cancels,stageOpens:state.stageOpens,snapshots:state.snapshots,streamsOpened:state.streamsOpened,streamsClosed:state.streamsClosed,yieldedBytes:state.yieldedBytes}),inventoryEvidence,
  corruptSource(){const original=readFileSync(files.get('p1')!);original[0]^=1;writeFileSync(files.get('p1')!,original);},invalidManifest(){state.manifest=Buffer.from('{"not":"a manifest"}');},
  changeStage(){state.generation=String(Number(state.generation)+1);},changeTarget(){state.targetRevision=String(Number(state.targetRevision)+1);},
  armHold(){let enter!:()=>void;const entered=new Promise<void>(resolve=>{enter=resolve;});hold={entered,enter,used:false};return entered;},
  foreign(owner:Scope,stage=stageId){return bindStagedBackupReview(service,owner,stage);},close(){if(!closed){port.disconnect();closed=true;}},
 };
}
