import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {candidate,connect,scope} from "./fixture.ts";
const directory=mkdtempSync(join(tmpdir(),"nimmee-pair-bench-"));
const {db,store}=connect(join(directory,"pair.sqlite"),()=>100);
try{
  store.installScope(scope,true);const samples:number[]=[];
  for(let i=0;i<55;i++){
    const clock=performance.now(),k=candidate(),c=store.begin(scope,"candidate-"+i,k.key);
    store.confirm(scope,c.challengeId,c.reviewDigest);
    const r=store.consume(scope,c.challengeId,c.token,k.proof(c));
    if(store.inspectReceipt(scope,c.challengeId).receiptDigest!==r.receiptDigest)throw Error("incorrect fixture");
    if(i>=5)samples.push(performance.now()-clock);
  }
  samples.sort((a,b)=>a-b);
  console.log(JSON.stringify({iterations:samples.length,p50Ms:(samples[24]+samples[25])/2,p95Ms:samples[47],maxMs:samples[49]}));
}finally{db.close();rmSync(directory,{recursive:true,force:true});}
