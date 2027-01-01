import {types} from "node:util";
import {SkillError,type Pin,SkillRegistry,type SkillReviewBroker,type SkillScope,type SkillIntent} from "../skill-registry/registry.ts";

export type DistributionTarget=Readonly<{
  agent:string;expected:Pin|null;reviewId:string;reviewDigest:string;receiptKey:string;
}>;
export type DistributionRequest=Readonly<{
  skill:string;digest:string;enabled:boolean;targets:readonly DistributionTarget[];
}>;
type PinReceipt=Readonly<{kind:"pin";skill:string;agent:string;revision:number;digest:string;enabled:boolean}>;
export type DistributionOutcome=
  | Readonly<{agent:string;status:"receipt";receipt:PinReceipt}>
  | Readonly<{agent:string;status:"conflict"|"capacity"|"unavailable"|"not_attempted"}>;

const limit=16;
const scalar=(v:unknown):v is string=>typeof v==="string"&&v.length<=512&&Array.from(v).length>0&&Array.from(v).length<=256&&!/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(v);
const hash=(v:unknown):v is string=>typeof v==="string"&&v.length===64&&!/[^0-9a-f]/.test(v);
const revision=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>0&&v<Number.MAX_SAFE_INTEGER;
function check(ok:unknown):asserts ok{if(!ok)throw new SkillError("invalid")}
function record(value:unknown,keys:readonly string[]):Record<string,unknown>{
  check(value!==null&&typeof value==="object"&&!types.isProxy(value)&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null));
  const descriptors=Object.getOwnPropertyDescriptors(value);
  check(Reflect.ownKeys(descriptors).length===keys.length);
  const copy:Record<string,unknown>=Object.create(null);
  for(const key of keys){
    check(Object.hasOwn(descriptors,key)&&Object.hasOwn(descriptors[key],"value"));
    copy[key]=descriptors[key].value;
  }
  return copy;
}
function expectedPin(value:unknown):Pin|null{
  if(value===null)return null;
  const p=record(value,["revision","digest","enabled"]);
  check(revision(p.revision)&&hash(p.digest)&&typeof p.enabled==="boolean");
  return Object.freeze({revision:p.revision,digest:p.digest,enabled:p.enabled});
}
function targetList(value:unknown):readonly DistributionTarget[]{
  check(!types.isProxy(value)&&Array.isArray(value)&&Object.getPrototypeOf(value)===Array.prototype);
  const length=Object.getOwnPropertyDescriptor(value,"length")?.value;
  check(typeof length==="number"&&Number.isInteger(length)&&length>=1&&length<=limit);
  const descriptors=Object.getOwnPropertyDescriptors(value as object);
  check(Reflect.ownKeys(descriptors).length===length+1&&Object.hasOwn(descriptors,"length")&&descriptors.length.value===length);
  const targets:DistributionTarget[]=[];
  const agents=new Set<string>(),reviews=new Set<string>(),reviewDigests=new Set<string>(),receipts=new Set<string>();
  for(let i=0;i<length;i++){
    check(Object.hasOwn(descriptors,String(i))&&Object.hasOwn(descriptors[i],"value"));
    const t=record(descriptors[i].value,["agent","expected","reviewId","reviewDigest","receiptKey"]);
    check(scalar(t.agent)&&scalar(t.reviewId)&&hash(t.reviewDigest)&&scalar(t.receiptKey));
    check(!agents.has(t.agent)&&!reviews.has(t.reviewId)&&!reviewDigests.has(t.reviewDigest)&&!receipts.has(t.receiptKey));
    agents.add(t.agent);reviews.add(t.reviewId);reviewDigests.add(t.reviewDigest);receipts.add(t.receiptKey);
    targets.push(Object.freeze({agent:t.agent,expected:expectedPin(t.expected),reviewId:t.reviewId,reviewDigest:t.reviewDigest,receiptKey:t.receiptKey}));
  }
  return Object.freeze(targets);
}
function requestOf(scope:SkillScope,value:unknown):{scope:SkillScope;request:DistributionRequest}{
  try{
    const s=record(scope,["workspace","member","authorityRevision"]);
    check(scalar(s.workspace)&&scalar(s.member)&&revision(s.authorityRevision));
    const r=record(value,["skill","digest","enabled","targets"]);
    check(scalar(r.skill)&&hash(r.digest)&&typeof r.enabled==="boolean");
    return {
      scope:Object.freeze({workspace:s.workspace,member:s.member,authorityRevision:s.authorityRevision}),
      request:Object.freeze({skill:r.skill,digest:r.digest,enabled:r.enabled,targets:targetList(r.targets)}),
    };
  }catch{throw new SkillError("invalid")}
}
function receiptOf(value:unknown,r:DistributionRequest,t:DistributionTarget):PinReceipt{
  const p=record(value,["kind","skill","agent","revision","digest","enabled"]);
  check(p.kind==="pin"&&p.skill===r.skill&&p.agent===t.agent&&p.digest===r.digest&&p.enabled===r.enabled&&
    revision(p.revision)&&p.revision===(t.expected?.revision??0)+1);
  return Object.freeze({kind:"pin",skill:r.skill,agent:t.agent,revision:p.revision,digest:r.digest,enabled:r.enabled});
}
function failure(agent:string,status:"conflict"|"capacity"|"unavailable"|"not_attempted"):DistributionOutcome{
  return Object.freeze({agent,status});
}

export interface DistributionBroker extends SkillReviewBroker {
  disclose(scope:SkillScope,skill:string,digest:string,agents:readonly string[]):boolean;
}

export class DistributionRegistry extends SkillRegistry {
  readonly #disclose:DistributionBroker["disclose"];
  constructor(db:ConstructorParameters<typeof SkillRegistry>[0],broker:DistributionBroker){
    if(typeof broker.disclose!=="function")throw new SkillError("unavailable");
    super(db,broker);
    this.#disclose=broker.disclose.bind(broker);
  }
  static supports(registry:SkillRegistry){return #disclose in registry;}
  release(scope:SkillScope,request:DistributionRequest,results:readonly DistributionOutcome[]){
    const agents=Object.freeze(results.filter(r=>r.status!=="unavailable"&&r.status!=="not_attempted").map(r=>r.agent));
    const frozen=Object.freeze(results);
    if(!agents.length)return frozen;
    try{
      if(this.#disclose(scope,request.skill,request.digest,agents)===true)return frozen;
    }catch{}
    return Object.freeze(results.map(r=>failure(r.agent,"unavailable")));
  }
}

export function distributeReviewedSkill(registry:DistributionRegistry,currentScope:SkillScope,value:unknown):readonly DistributionOutcome[]{
  const {scope,request:r}=requestOf(currentScope,value);
  if(!DistributionRegistry.supports(registry))throw new SkillError("unavailable");
  try{
    if(registry.readVersion(scope,r.skill,r.digest)===null)throw new SkillError("unavailable");
  }catch{return Object.freeze(r.targets.map(t=>failure(t.agent,"unavailable")))}
  for(const t of r.targets){
    try{registry.readPin(scope,r.skill,t.agent)}
    catch{return Object.freeze(r.targets.map(other=>failure(other.agent,other===t?"unavailable":"not_attempted")))}
  }
  let stopped=false;
  const results:DistributionOutcome[]=[];
  for(const t of r.targets){
    if(stopped){results.push(failure(t.agent,"not_attempted"));continue;}
    const intent:SkillIntent=Object.freeze({kind:"pin",skill:r.skill,agent:t.agent,expected:t.expected,digest:r.digest,enabled:r.enabled});
    try{
      const receipt=receiptOf(registry.apply(scope,intent,t.reviewId,t.reviewDigest,t.receiptKey),r,t);
      results.push(Object.freeze({agent:t.agent,status:"receipt",receipt}));
    }catch(error){
      if(error instanceof SkillError&&(error.code==="conflict"||error.code==="capacity"))results.push(failure(t.agent,error.code));
      else{stopped=true;results.push(failure(t.agent,"unavailable"))}
    }
  }
  return DistributionRegistry.prototype.release.call(registry,scope,r,results);
}
