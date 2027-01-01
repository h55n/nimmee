import {DatabaseSync} from "node:sqlite";
import {SkillRegistry,type SkillScope,type SkillIntent,type Pin,type SkillDocument} from "../skill-registry/registry.ts";
import {DistributionRegistry,type DistributionBroker,type DistributionRequest} from "./distribution.ts";

export const scope:SkillScope={workspace:"distribution-fixture",member:"fixture-member",authorityRevision:1};
export const agents=["agent-a","agent-b","agent-c","agent-d"] as const;
const document:SkillDocument={title:"Fixture playbook",markdown:"Inert local fixture.",declaredTools:["fixture.read"]};
export const skill="fixture-guide";
export function authority(known:readonly string[]=agents,approvals=new Map<string,string>()){
  const blocked=new Set<string>();
  const broker:DistributionBroker={
    current:(s,t)=>s.workspace===scope.workspace&&s.member===scope.member&&s.authorityRevision===scope.authorityRevision&&
      (t.agent===undefined||known.includes(t.agent)&&!blocked.has(t.agent)),
    disclose:(s,selectedSkill,_digest,selected)=>selectedSkill===skill&&s.workspace===scope.workspace&&s.member===scope.member&&
      s.authorityRevision===scope.authorityRevision&&selected.every(agent=>known.includes(agent)&&!blocked.has(agent)),
    approved:(s,id,d)=>s.authorityRevision===scope.authorityRevision&&approvals.get(id)===d,
  };
  return {broker,approvals,blocked};
}
export function open(path:string,broker:DistributionBroker){
  const db=new DatabaseSync(path,{timeout:3000,enableDoubleQuotedStringLiterals:false,enableForeignKeyConstraints:true});
  return {db,registry:new DistributionRegistry(db,broker)};
}
export function review(registry:SkillRegistry,approvals:Map<string,string>,intent:SkillIntent,id:string){
  const preview=registry.preview(scope,intent);
  const reviewId="review-"+id,receiptKey="receipt-"+id;
  approvals.set(reviewId,preview.digest);
  return {reviewId,reviewDigest:preview.digest,receiptKey};
}
export function edit(registry:SkillRegistry,approvals:Map<string,string>,intent:SkillIntent,id:string){
  const r=review(registry,approvals,intent,id);
  return registry.apply(scope,intent,r.reviewId,r.reviewDigest,r.receiptKey);
}
export function pin(agent:string,expected:Pin|null,digest:string,enabled=true):SkillIntent{
  return {kind:"pin",skill,agent,expected,digest,enabled};
}
export function seed(registry:SkillRegistry,approvals:Map<string,string>,initial:readonly string[]=agents){
  const x=edit(registry,approvals,{kind:"version",skill,expected:null,document},"version-x").digest;
  for(const agent of initial)edit(registry,approvals,pin(agent,null,x),"initial-"+agent);
  const y=edit(registry,approvals,{kind:"version",skill,expected:registry.readHead(scope,skill),document:{...document,markdown:"Revised inert fixture."}},"version-y").digest;
  return {x,y};
}
export function select(registry:SkillRegistry,approvals:Map<string,string>,digest:string,selected:readonly string[],id:string,enabled=true):DistributionRequest{
  const targets=selected.map(agent=>{
    const expected=registry.readPin(scope,skill,agent);
    return {agent,expected,...review(registry,approvals,pin(agent,expected,digest,enabled),id+"-"+agent)};
  });
  return {skill,digest,enabled,targets};
}
export function snapshot(db:DatabaseSync){
  return {
    pins:db.prepare("SELECT * FROM pin ORDER BY workspace,agent,skill").all(),
    receipts:db.prepare("SELECT * FROM receipt ORDER BY workspace,member,receipt_key").all(),
    versions:db.prepare("SELECT * FROM version ORDER BY workspace,skill,digest").all(),
    heads:db.prepare("SELECT * FROM head ORDER BY workspace,skill").all(),
  };
}
