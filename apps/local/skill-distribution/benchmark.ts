import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {authority,open,scope,seed,select} from "./fixture.ts";
import {distributeReviewedSkill} from "./distribution.ts";
const known=Array.from({length:16},(_,n)=>"benchmark-fixture-"+n);
const {broker,approvals}=authority(known);
const {db,registry}=open(join(mkdtempSync(join(tmpdir(),"nimmee-distribution-benchmark-")),"skills.sqlite"),broker);
try{
  const {y}=seed(registry,approvals,[]);
  const samples:number[]=[];
  for(let i=0;i<35;i++){
    const request=select(registry,approvals,y,known,"measure-"+i,i%2===0);
    const started=performance.now();
    const result=distributeReviewedSkill(registry,scope,request);
    const elapsed=performance.now()-started;
    if(result.length!==known.length||result.some(x=>x.status!=="receipt"))throw Error("benchmark fixture failed");
    if(i>=5)samples.push(elapsed);
  }
  samples.sort((a,b)=>a-b);
  const percentile=(p:number)=>Number(samples[Math.ceil(samples.length*p)-1].toFixed(2));
  process.stdout.write(JSON.stringify({node:process.version,platform:process.platform,targets:known.length,samples:samples.length,p50Ms:percentile(0.5),p95Ms:percentile(0.95),maxMs:percentile(1)})+"\n");
}finally{db.close()}
