import {types} from "node:util";
import {AgentProfiles} from "../agent-profiles/index.ts";
import {digest,id,integer,profile} from "../agent-profiles/spec.ts";
import type {Authority,Preview,Snapshot} from "../agent-profiles/index.ts";
import type {Profile,Request} from "../agent-profiles/spec.ts";

const fields=["name","job","instructions","avatar","color","backdrop","notifications"] as const;
export type ProfileField=typeof fields[number];
export type ConflictDisposition="preserve-current"|"use-proposed"|"agree"|"conflict";
export type ConflictField=Readonly<{field:ProfileField;base:string;current:string;proposed:string;disposition:ConflictDisposition}>;
export type ProfileConflictBinding=Readonly<{
  workspaceId:string;subjectId:string;agentId:string;storeRef:string;editRef:string;
  authorizationRevision:number;policyRevision:number;baseRevision:number;baseDigest:string;proposedDigest:string;
}>;
type Phase="current-read"|"base-read"|"before-conflict-disclosure"|"after-conflict-read"|
  "before-preview"|"after-preview-check"|"before-preview-disclosure"|"after-preview-read";
export type ConflictAuthorityRequest=Readonly<{binding:ProfileConflictBinding;store:AgentProfiles;phase:Phase;operation:"inspect"|"prepare"}>;
export type CurrentConflictAuthority=Readonly<{binding:ProfileConflictBinding;store:AgentProfiles;inspect:boolean;prepare:boolean}>;
export type ConflictAuthorityResolver=(request:ConflictAuthorityRequest)=>CurrentConflictAuthority|null;
export type ConflictReview=Readonly<{baseRevision:number;currentRevision:number;reviewDigest:string;fields:readonly ConflictField[]}>;
export type ConflictChoices=Readonly<Partial<Record<ProfileField,"current"|"proposed">>>;
type EditRequest=Extract<Request,{kind:"edit"}>;
type EditPreview=Preview&Readonly<{kind:"edit";expected:number;sourceWorkspace:null}>;
export type ResolvedEditPreview=Readonly<{request:EditRequest;preview:EditPreview}>;

export class ProfileConflictUnavailable extends Error{
  readonly code="unavailable" as const;
  constructor(){super("Profile conflict review unavailable");this.name="ProfileConflictUnavailable";}
}
function need(ok:unknown):asserts ok{if(!ok)throw new ProfileConflictUnavailable();}
function exact(raw:unknown,keys:readonly string[]):Record<string,unknown>{
  need(raw!==null&&typeof raw==="object"&&!types.isProxy(raw)&&!Array.isArray(raw));
  const prototype=Object.getPrototypeOf(raw);need(prototype===Object.prototype||prototype===null);
  const provided=Reflect.ownKeys(raw);need(provided.length===keys.length&&keys.every(k=>provided.includes(k)));
  const values:Record<string,unknown>=Object.create(null);
  for(const key of keys){
    const descriptor=Object.getOwnPropertyDescriptor(raw,key);
    need(descriptor&&descriptor.enumerable===true&&Object.hasOwn(descriptor,"value"));values[key]=descriptor.value;
  }
  return values;
}
function sha(raw:unknown):string{
  need(typeof raw==="string"&&raw.length===64&&!/[^0-9a-f]/.test(raw));return raw;
}
function snapshotProfile(raw:unknown):Profile{return profile(exact(raw,fields));}
function profileEqual(a:Profile,b:Profile):boolean{return fields.every(k=>a[k]===b[k]);}
export function profileConflictFingerprint(raw:unknown):string{
  return digest(["nimmee-profile-conflict-profile-v1",snapshotProfile(raw)]);
}
const bindingKeys=["workspaceId","subjectId","agentId","storeRef","editRef","authorizationRevision","policyRevision","baseRevision","baseDigest","proposedDigest"] as const;
function bindingOf(raw:unknown):ProfileConflictBinding{
  const v=exact(raw,bindingKeys);
  return Object.freeze({workspaceId:id(v.workspaceId),subjectId:id(v.subjectId),agentId:id(v.agentId),
    storeRef:id(v.storeRef),editRef:id(v.editRef),authorizationRevision:integer(v.authorizationRevision,0),
    policyRevision:integer(v.policyRevision,0),baseRevision:integer(v.baseRevision,1),
    baseDigest:sha(v.baseDigest),proposedDigest:sha(v.proposedDigest)});
}
function bindingEqual(a:ProfileConflictBinding,b:ProfileConflictBinding):boolean{return bindingKeys.every(k=>a[k]===b[k]);}
function snapshot(raw:unknown):Snapshot{
  const v=exact(raw,["id","revision","profile","savedAt"]),at=v.savedAt;
  need(typeof at==="string"&&at.length===24&&Number.isFinite(Date.parse(at))&&new Date(Date.parse(at)).toISOString()===at);
  return Object.freeze({id:id(v.id),revision:integer(v.revision,1),profile:snapshotProfile(v.profile),savedAt:at});
}
function onlyBase(raw:unknown):Snapshot{
  need(!types.isProxy(raw)&&Array.isArray(raw)&&Object.getPrototypeOf(raw)===Array.prototype&&raw.length===1&&Reflect.ownKeys(raw).length===2);
  const descriptor=Object.getOwnPropertyDescriptor(raw,"0");need(descriptor&&descriptor.enumerable===true&&Object.hasOwn(descriptor,"value"));
  return snapshot(descriptor.value);
}
function disposition(base:string,current:string,proposed:string):ConflictDisposition{
  if(proposed===base)return "preserve-current";
  if(current===base)return "use-proposed";
  if(current===proposed)return "agree";
  return "conflict";
}
function context(store:AgentProfiles,rawBinding:ProfileConflictBinding,rawProposed:Profile,authorize:ConflictAuthorityResolver,operation:"inspect"|"prepare"){
  need(store!==null&&typeof store==="object"&&!types.isProxy(store)&&Object.getPrototypeOf(store)===AgentProfiles.prototype&&typeof authorize==="function"&&!types.isProxy(authorize));
  const binding=bindingOf(rawBinding),proposed=snapshotProfile(rawProposed);
  need(profileConflictFingerprint(proposed)===binding.proposedDigest);
  const scope:Authority=Object.freeze({workspaceId:binding.workspaceId,subjectId:binding.subjectId,
    authorizationRevision:binding.authorizationRevision,policyRevision:binding.policyRevision});
  function fence(phase:Phase):void{
    const proof=exact(authorize(Object.freeze({binding,store,phase,operation})),["binding","store","inspect","prepare"]);
    need(proof.store===store&&proof.inspect===true&&(proof.prepare===true||proof.prepare===false)&&
      (operation==="inspect"||proof.prepare===true)&&bindingEqual(binding,bindingOf(proof.binding)));
  }
  function current():Snapshot{
    const value=snapshot(AgentProfiles.prototype.get.call(store,scope,binding.agentId));
    need(value.id===binding.agentId&&value.revision>binding.baseRevision);return value;
  }
  function collect():Readonly<{review:ConflictReview;current:Snapshot}>{
    fence("current-read");const latest=current();
    fence("base-read");
    const base=onlyBase(AgentProfiles.prototype.history.call(store,scope,binding.agentId,binding.baseRevision-1,1));
    need(base.id===binding.agentId&&base.revision===binding.baseRevision&&profileConflictFingerprint(base.profile)===binding.baseDigest);
    const rows:readonly ConflictField[]=Object.freeze(fields.map(field=>Object.freeze({
      field,base:base.profile[field],current:latest.profile[field],proposed:proposed[field],
      disposition:disposition(base.profile[field],latest.profile[field],proposed[field]),
    })));
    const review:ConflictReview=Object.freeze({baseRevision:base.revision,currentRevision:latest.revision,
      reviewDigest:digest(["nimmee-profile-conflict-review-v1",binding,latest.revision,rows]),fields:rows});
    return {review,current:latest};
  }
  function sameCurrent(previous:Snapshot,before:Phase,after:Phase):void{
    fence(before);const latest=current();
    need(latest.revision===previous.revision&&latest.savedAt===previous.savedAt&&profileEqual(latest.profile,previous.profile));
    fence(after);
  }
  return {binding,scope,collect,sameCurrent};
}

export function inspectProfileConflict(store:AgentProfiles,binding:ProfileConflictBinding,proposed:Profile,authorize:ConflictAuthorityResolver):ConflictReview{
  try{
    const c=context(store,binding,proposed,authorize,"inspect"),{review,current}=c.collect();
    c.sameCurrent(current,"before-conflict-disclosure","after-conflict-read");
    return review;
  }catch{throw new ProfileConflictUnavailable();}
}

export function prepareResolvedProfileEdit(store:AgentProfiles,binding:ProfileConflictBinding,proposed:Profile,shownReviewDigest:string,
  choices:ConflictChoices,authorize:ConflictAuthorityResolver):ResolvedEditPreview{
  try{
    const c=context(store,binding,proposed,authorize,"prepare"),expectedDigest=sha(shownReviewDigest),{review,current}=c.collect();
    need(review.reviewDigest===expectedDigest);
    const required=review.fields.filter(f=>f.disposition==="conflict").map(f=>f.field);
    const picked=exact(choices,required);
    const resolved=snapshotProfile(Object.fromEntries(review.fields.map(row=>{
      if(row.disposition==="conflict"){
        const choice=picked[row.field];need(choice==="current"||choice==="proposed");
        return [row.field,choice==="current"?row.current:row.proposed];
      }
      return [row.field,row.disposition==="preserve-current"?row.current:row.proposed];
    })));
    const request:EditRequest=Object.freeze({kind:"edit",id:c.binding.agentId,expected:review.currentRevision,profile:resolved});
    c.sameCurrent(current,"before-preview","after-preview-check");
    const raw=AgentProfiles.prototype.preview.call(store,c.scope,request),v=exact(raw,["kind","digest","profile","expected","destinationWorkspace","sourceWorkspace"]);
    const prepared=snapshotProfile(v.profile);
    need(v.kind==="edit"&&v.expected===request.expected&&v.destinationWorkspace===c.binding.workspaceId&&v.sourceWorkspace===null&&profileEqual(prepared,resolved));
    const preview:EditPreview=Object.freeze({kind:"edit",digest:sha(v.digest),profile:prepared,expected:request.expected,
      destinationWorkspace:c.binding.workspaceId,sourceWorkspace:null});
    c.sameCurrent(current,"before-preview-disclosure","after-preview-read");
    return Object.freeze({request,preview});
  }catch{throw new ProfileConflictUnavailable();}
}
