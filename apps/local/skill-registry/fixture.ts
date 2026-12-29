import {DatabaseSync} from "node:sqlite";
import {SkillRegistry,type SkillScope,type SkillReviewBroker,type SkillIntent,type SkillDocument} from "./registry.ts";
export const scope:SkillScope={workspace:"synthetic-workspace",member:"member",authorityRevision:1};
export const document:SkillDocument={title:"Synthetic notes",markdown:"Review a fictional document.\nDo not run declared tools.",declaredTools:["notes.read","draft.preview"]};
export function open(path:string,broker:SkillReviewBroker){
  const db=new DatabaseSync(path,{timeout:3000,enableDoubleQuotedStringLiterals:false,enableForeignKeyConstraints:true});
  return {db,registry:new SkillRegistry(db,broker)};
}
export function brokerFixture(){
  const reviews=new Map<string,string>();let seq=0;let allowed=true;let revision=1;
  const blocked=new Set<string>();
  const broker:SkillReviewBroker={
    current:(s,t)=>allowed&&s.workspace===scope.workspace&&s.member===scope.member&&s.authorityRevision===revision&&!blocked.has(t.agent??""),
    approved:(s,id,digest)=>s.authorityRevision===revision&&reviews.get(id)===digest,
  };
  return {broker,setAllowed:(x:boolean)=>allowed=x,setRevision:(r:number)=>revision=r,blocked,reviews,
    edit:(registry:SkillRegistry,intent:SkillIntent,s:SkillScope=scope)=>{
      const p=registry.preview(s,intent),reviewId="review-"+(++seq),receiptKey="result-"+seq;reviews.set(reviewId,p.digest);
      const result=registry.apply(s,intent,reviewId,p.digest,receiptKey);
      return {p,result,reviewId,receiptKey};
    },
  };
}
