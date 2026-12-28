import {randomUUID} from 'node:crypto';
import {types} from 'node:util';
import {BackupPreflight,type Scope,type Preview,type Diff} from '../backup-preflight/index.ts';
import {id,hash,ordinal,limits,validatedObjects} from '../backup-preflight/manifest.ts';
export type ReviewRow=Readonly<Pick<Diff,'kind'|'name'|'bytes'|'status'>>;
export type BackupReview=Readonly<{status:'verified';viewKey:string;objects:readonly ReviewRow[];counts:Readonly<{add:number;identical:number;conflict:number}>;totalBytes:number}>;
export type ReviewFailure=Readonly<{status:'unavailable'|'changed'|'cancelled'}>;
export type CancelResult=Readonly<{status:'cancellation-requested'|'not-active'}>;
const UNAVAILABLE=Object.freeze({status:'unavailable'} as const),CHANGED=Object.freeze({status:'changed'} as const),CANCELLED=Object.freeze({status:'cancelled'} as const);
function fields(raw:unknown,keys:readonly string[]):Record<string,unknown>{
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||types.isProxy(raw))throw new Error('Invalid backup review data');
 const p=Object.getPrototypeOf(raw),d=Object.getOwnPropertyDescriptors(raw);
 if((p!==Object.prototype&&p!==null)||Reflect.ownKeys(d).length!==keys.length||keys.some(k=>!Object.hasOwn(d,k)||!Object.hasOwn(d[k],'value')||!d[k].enumerable))throw new Error('Invalid backup review data');return Object.fromEntries(keys.map(k=>[k,d[k].value]));
}
function scopeOf(raw:Scope):Scope{const o=fields(raw,['workspaceId','subjectId','authorizationRevision','policyRevision']);return Object.freeze({workspaceId:id(o.workspaceId),subjectId:id(o.subjectId),authorizationRevision:ordinal(o.authorizationRevision),policyRevision:ordinal(o.policyRevision)});}
function uuid(raw:unknown):raw is string{return typeof raw==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![\s\S])/.test(raw);}
function project(p:Preview,owner:Scope,stageId:string):{view:BackupReview;digest:string}{
 const o=fields(p,['version','stageId','generation','sourceWorkspaceId','workspaceId','targetRevision','objects','counts','reviewDigest']);
 if(o.version!==1||o.stageId!==stageId||o.workspaceId!==owner.workspaceId||!Array.isArray(o.objects)||o.objects.length>limits.entries||Reflect.ownKeys(o.objects).length!==o.objects.length+1)throw new Error('Invalid backup review');
 ordinal(o.generation);ordinal(o.targetRevision);id(o.sourceWorkspaceId);const digest=hash(o.reviewDigest),counts={add:0,identical:0,conflict:0};
 const input:unknown[]=[],classifications:Diff['status'][]=[];
 for(let i=0;i<o.objects.length;i++){
  const d=Object.getOwnPropertyDescriptor(o.objects,String(i));if(!d||!Object.hasOwn(d,'value')||!d.enumerable)throw new Error('Invalid backup review');
  const row=fields(d.value,['id','kind','name','version','bytes','sha256','status']);
  if(row.status!=='add'&&row.status!=='identical'&&row.status!=='conflict')throw new Error('Invalid backup conflict status');
  input.push({id:row.id,kind:row.kind,name:row.name,version:row.version,bytes:row.bytes,sha256:row.sha256});classifications.push(row.status);counts[row.status]++;
 }
 const metadata=validatedObjects(input,limits.entries,limits.objectBytes),totalBytes=metadata.reduce((sum,x)=>sum+x.bytes,0),reported=fields(o.counts,['add','identical','conflict']);
 if(totalBytes>limits.totalBytes||metadata.some((x,i)=>i>0&&x.name<=metadata[i-1].name)||reported.add!==counts.add||reported.identical!==counts.identical||reported.conflict!==counts.conflict)throw new Error('Invalid backup review totals');
 const objects=Object.freeze(metadata.map((row,i)=>Object.freeze({name:row.name,kind:row.kind,bytes:row.bytes,status:classifications[i]})));
 return {view:Object.freeze({status:'verified',viewKey:randomUUID(),objects,counts:Object.freeze(counts),totalBytes}),digest};
}
export function bindStagedBackupReview(service:BackupPreflight,verifiedScope:Scope,selectedStageId:string){
 if(!service||types.isProxy(service)||Object.getPrototypeOf(service)!==BackupPreflight.prototype)throw new Error('Invalid trusted backup host');
 const owner=scopeOf(verifiedScope),stageId=id(selectedStageId);let connected=true,active:Readonly<{key:string;controller:AbortController}>|null=null,reviewed:Readonly<{viewKey:string;digest:string}>|null=null;
 const usedKeys=new Set<string>();
 function admitKey(key:unknown):key is string{
  if(!connected||!uuid(key)||usedKeys.has(key)||usedKeys.size>=256)return false;
  usedKeys.add(key);return true;
 }
 async function run(key:string,priorDigest?:string,requestSignal?:AbortSignal):Promise<BackupReview|ReviewFailure>{
  if(!connected||active)return UNAVAILABLE;
  if(requestSignal?.aborted)return CANCELLED;
  const operation=Object.freeze({key,controller:new AbortController()});active=operation;
  const transportClosed=()=>operation.controller.abort();
  try{
   requestSignal?.addEventListener('abort',transportClosed,{once:true});
   if(requestSignal?.aborted)transportClosed();
   const signal=operation.controller.signal,native=priorDigest===undefined?await service.inspect(owner,stageId,signal):await service.recheck(owner,stageId,priorDigest,signal);
   if(!connected)return UNAVAILABLE;if(signal.aborted)return CANCELLED;
   const result=project(native,owner,stageId);if(priorDigest!==undefined&&result.digest!==priorDigest)return CHANGED;
   reviewed=Object.freeze({viewKey:result.view.viewKey,digest:result.digest});return result.view;
  }catch{return !connected?UNAVAILABLE:operation.controller.signal.aborted?CANCELLED:UNAVAILABLE;}
  finally{requestSignal?.removeEventListener('abort',transportClosed);if(active===operation)active=null;}
 }
 return Object.freeze({
  verify(operationKey:unknown,requestSignal?:AbortSignal):Promise<BackupReview|ReviewFailure>{if(!admitKey(operationKey)||active)return Promise.resolve(UNAVAILABLE);reviewed=null;return run(operationKey,undefined,requestSignal);},
  recheck(viewKey:unknown,operationKey:unknown,requestSignal?:AbortSignal):Promise<BackupReview|ReviewFailure>{
   if(!admitKey(operationKey)||active)return Promise.resolve(UNAVAILABLE);const previous=reviewed;reviewed=null;
   if(!connected)return Promise.resolve(UNAVAILABLE);if(!previous||!uuid(viewKey)||viewKey!==previous.viewKey)return Promise.resolve(CHANGED);
   return run(operationKey,previous.digest,requestSignal);
  },
  cancel(operationKey:unknown):CancelResult{const operation=active;if(!connected||!operation||!uuid(operationKey)||operationKey!==operation.key)return Object.freeze({status:'not-active'});operation.controller.abort();return Object.freeze({status:'cancellation-requested'});},
  disconnect(){connected=false;reviewed=null;active?.controller.abort();},
 });
}
