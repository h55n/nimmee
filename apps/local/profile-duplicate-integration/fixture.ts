import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {AgentProfiles,type Authority,type Confirmation,type Permission,type Preview} from '../agent-profiles/index.ts';
import type {Profile,Request} from '../agent-profiles/spec.ts';
import {parsePrepare,parseReview,parseState,parseResult,type Prepare} from './shape.ts';
export const source:Authority=Object.freeze({workspaceId:'fixture-source',subjectId:'fixture-owner',authorizationRevision:1,policyRevision:1});
export const destination:Authority=Object.freeze({...source,workspaceId:'fixture-destination'});
const foreign:Authority=Object.freeze({...source,subjectId:'fixture-foreign'});
export const original:Profile=Object.freeze({name:'Research helper',job:'Review synthetic documents <literal>',instructions:'Private fictional instructions <img src=x>\r\nKeep evidence clear.',avatar:'leaf',color:'#12675e',backdrop:'linen',notifications:'all'});
type Duplicate=Extract<Request,{kind:'duplicate'}>;
type Proof=Readonly<{key:string;digest:string;reviewId:string}>;
type Plan=Readonly<{handle:string;observation:string;request:Duplicate;preview:Preview;proof:Proof}>;
export class Refused extends Error { readonly status:number;readonly code:string;constructor(status:number,code:string){super(code);this.status=status;this.code=code;} }
const unavailable=():never=>{throw new Refused(403,'unavailable');};
const changed=():never=>{throw new Refused(409,'changed');};
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
export function createFixture(){
  const directory=mkdtempSync(join(tmpdir(),'nimmee-profile-duplicate-')),path=join(directory,'profiles.sqlite');
  const cleanup=()=>rmSync(directory,{recursive:true,force:true});
  let sourceRead=true,sourceCopy=true,destinationRead=true,destinationCreate=true,closed=false;
  let plan:Plan|null=null,approved:Plan|null=null,last:{id:string;name:string;observation:string}|null=null,lastProof:Plan|null=null;
  const seeds=new Map<string,{digest:string;scope:Authority}>();
  function authorize(s:Authority,p:Permission){
    if(same(s,source))return p==='read'?sourceRead:p==='duplicate-source'?sourceCopy:p==='edit'||p==='create';
    if(same(s,destination))return p==='read'?destinationRead:p==='create'?destinationCreate:false;
    return same(s,foreign)&&p==='create';
  }
  function confirm(p:Confirmation){
    const seed=seeds.get(p.reviewId);
    if(seed)return p.source===null&&same(seed.scope,p.destination)&&seed.digest===p.reviewDigest;
    return !!approved&&approved.proof.reviewId===p.reviewId&&approved.proof.digest===p.reviewDigest&&same(p.source,source)&&same(p.destination,destination)&&authorize(source,'duplicate-source')&&authorize(destination,'create');
  }
  const open=()=>new AgentProfiles(path,{authorize,confirmReview:confirm,clock:()=>Date.parse('2026-12-28T10:00:00.000Z')});
  let service:AgentProfiles;try{service=open();}catch(error){cleanup();throw error;}
  function seed(scope:Authority,request:Request){const preview=service.preview(scope,request),key=randomUUID(),proof={key,digest:preview.digest,reviewId:'seed-'+key};seeds.set(proof.reviewId,{digest:proof.digest,scope});try{return service.apply(scope,request,proof);}finally{seeds.delete(proof.reviewId);}}
  let sourceId:string;try{sourceId=seed(source,{kind:'create',profile:original}).id;seed(foreign,{kind:'create',profile:{...original,name:'Foreign private canary'}});}catch(error){try{service.close();}finally{cleanup();}throw error;}
  function admitted(){if(closed||!authorize(source,'read')||!authorize(source,'duplicate-source')||!authorize(destination,'read')||!authorize(destination,'create')){plan=null;approved=null;return unavailable();}}
  function invalidate(){plan=null;approved=null;}
  function read(){
    invalidate();admitted();const current=service.get(source,sourceId);
    let lastCopy=null;
    if(last){const copy=service.history(destination,last.id,0,1)[0];if(!copy||copy.revision!==1||copy.profile.name!==last.name)throw new Error('Unavailable');lastCopy={name:last.name,revision:1,observation:last.observation};}
    admitted();return parseState({sourceName:current.profile.name,sourceRevision:current.revision,lastCopy});
  }
  function exactPreview(p:Prepare){
    admitted();const current=service.get(source,sourceId);
    if(current.revision!==p.revision)return changed();
    const request:Duplicate=Object.freeze({kind:'duplicate',sourceId,expected:p.revision,name:p.name,copyInstructions:p.copyInstructions});
    const preview=service.preview(destination,request,source);
    if(preview.kind!=='duplicate'||preview.expected!==p.revision||preview.destinationWorkspace!==destination.workspaceId||preview.sourceWorkspace!==source.workspaceId||
      !same(preview.profile,{...current.profile,name:p.name,instructions:p.copyInstructions?current.profile.instructions:'',notifications:'off'}))throw new Error('Unavailable');
    admitted();return {request,preview};
  }
  function prepare(raw:unknown){
    invalidate();const p=parsePrepare(raw),observed=exactPreview(p),handle=randomUUID(),observation=randomUUID();
    plan=Object.freeze({handle,observation,...observed,proof:Object.freeze({key:randomUUID(),digest:observed.preview.digest,reviewId:randomUUID()})});
    return parseReview({plan:handle,observation,sourceRevision:p.revision,copyInstructions:p.copyInstructions,profile:observed.preview.profile});
  }
  function cancel(handle:string){admitted();if(plan?.handle!==handle)return changed();invalidate();return {cancelled:true};}
  function approveSeparateReview(){admitted();if(!plan)throw new Error('No synthetic review');approved=plan;}
  function apply(handle:string){
    admitted();const pending=plan;plan=null;
    if(!pending||pending.handle!==handle){approved=null;return changed();}
    try{
      const p={revision:pending.request.expected,name:pending.request.name,copyInstructions:pending.request.copyInstructions},observed=exactPreview(p);
      if(observed.preview.digest!==pending.preview.digest)return changed();
      if(approved!==pending)throw new Refused(409,'not-approved');
      const saved=service.apply(destination,pending.request,pending.proof,source);
      if(saved.revision!==1||saved.replay)throw new Error('Unavailable');
      last={id:saved.id,name:pending.preview.profile.name,observation:pending.observation};lastProof=pending;
      admitted();const copy=service.get(destination,saved.id);
      if(copy.revision!==1||!same(copy.profile,pending.preview.profile))throw new Error('Unavailable');
      return parseResult({name:copy.profile.name,revision:1,observation:pending.observation});
    }finally{approved=null;}
  }
  function evidence(){const db=new DatabaseSync(path,{readOnly:true});try{return {agents:db.prepare('SELECT * FROM agent ORDER BY workspace,id').all(),versions:db.prepare('SELECT * FROM version ORDER BY workspace,id,revision').all(),receipts:db.prepare('SELECT * FROM receipt ORDER BY workspace,owner,route,key').all()};}finally{db.close();}}
  return {directory,read,prepare,cancel,apply,approveSeparateReview,evidence,
    setSourceCopy(v:boolean){sourceCopy=v;},setDestinationCreate(v:boolean){destinationCreate=v;},setSourceRead(v:boolean){sourceRead=v;},setDestinationRead(v:boolean){destinationRead=v;},
    competingEdit(){const current=service.get(source,sourceId);return seed(source,{kind:'edit',id:sourceId,expected:current.revision,profile:{...current.profile,name:'Changed source'}});},
    nativeReplay(){if(!lastProof)throw new Error('No committed receipt');return service.apply(destination,lastProof.request,lastProof.proof,source);},
    reopen(){if(closed)throw new Error('Unavailable');invalidate();service.close();try{service=open();}catch(error){closed=true;cleanup();throw error;}},close(){if(!closed){invalidate();closed=true;try{service.close();}finally{cleanup();}}}};
}
export type Fixture=ReturnType<typeof createFixture>;
