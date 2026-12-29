import {readFileSync} from "node:fs";
import {open,scope} from "./fixture.ts";
import type {SkillIntent} from "./registry.ts";
const [path,mode]=process.argv.slice(2);
if(!path||!["apply","lost-response"].includes(mode))throw Error("invalid fixture mode");
const input=JSON.parse(readFileSync(0,"utf8")) as {intent:SkillIntent;reviewId:string;digest:string;receiptKey:string};
const {db,registry}=open(path,{
  current:s=>s.workspace===scope.workspace&&s.member===scope.member&&s.authorityRevision===scope.authorityRevision,
  approved:(s,id,digest)=>s.authorityRevision===scope.authorityRevision&&id===input.reviewId&&digest===input.digest,
});
try{
  const result=registry.apply(scope,input.intent,input.reviewId,input.digest,input.receiptKey);
  if(mode==="lost-response")process.exit(37);
  process.stdout.write(JSON.stringify({ok:true,result})+"\n");
}catch(e){process.stdout.write(JSON.stringify({ok:false,error:(e as Error).message})+"\n");}finally{db.close();}
