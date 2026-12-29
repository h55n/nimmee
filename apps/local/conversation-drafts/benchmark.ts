import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {authorityFixture,connect,scope} from "./fixture.ts";
const dir=mkdtempSync(join(tmpdir(),"nimmee-draft-bench-")),a=authorityFixture(),{db,cache}=connect(join(dir,"draft.sqlite"),a.broker);
try{
  const samples:number[]=[];let prior:number|null=null;
  for(let i=0;i<55;i++){
    const text=("synthetic draft "+i+"\n").repeat(900),start=performance.now();
    const result=cache.save(scope,prior,text,"sample-"+i);prior=result.revision;
    if(cache.read(scope)?.text!==text)throw Error("fixture failure");
    if(i>=5)samples.push(performance.now()-start);
  }
  samples.sort((a,b)=>a-b);
  console.log(JSON.stringify({samples:samples.length,p50Ms:(samples[24]+samples[25])/2,p95Ms:samples[47],maxMs:samples[49]}));
}finally{db.close();a.raw.fill(0);rmSync(dir,{recursive:true,force:true});}
