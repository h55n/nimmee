import {readFileSync} from "node:fs";
import {authority,open,scope} from "./fixture.ts";
import {distributeReviewedSkill,type DistributionRequest} from "./distribution.ts";
const [path,mode]=process.argv.slice(2);
if(!path||!["apply","lost-response"].includes(mode))throw Error("invalid synthetic fixture");
const input=JSON.parse(readFileSync(0,"utf8")) as {request:DistributionRequest;approvals:[string,string][]};
const {broker}=authority(undefined,new Map(input.approvals));
const {db,registry}=open(path,broker);
try{
  const result=distributeReviewedSkill(registry,scope,input.request);
  if(mode==="lost-response")process.exit(37);
  process.stdout.write(JSON.stringify(result)+"\n");
}finally{db.close();}
