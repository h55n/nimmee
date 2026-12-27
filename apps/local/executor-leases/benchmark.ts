import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {connect,e1,step,scope} from "./fixture.ts";

const dir=mkdtempSync(join(tmpdir(),"nimmee-lease-bench-"));
const {db,authority:a}=connect(join(dir,"bench.sqlite"),()=>100);
try {
  a.registerWorkspace(scope);a.registerExecutor(e1);
  const samples:number[]=[];
  for(let i=0;i<105;i++){
    const t=performance.now(),spec={...step,run:"bench-"+i,dispatch:"wake-"+i};
    a.queue(spec);
    const l=a.claim(e1,spec.run,spec.step,spec.dispatch);
    a.complete(l,"checkpoint");a.acknowledgeCheckpoint(scope,spec.dispatch,l.generation);
    if(i>=5) samples.push(performance.now()-t);
  }
  samples.sort((a,b)=>a-b);
  console.log(JSON.stringify({iterations:samples.length,p50Ms:samples[49],p95Ms:samples[94],maxMs:samples[99]}));
} finally {db.close();rmSync(dir,{recursive:true,force:true});}
