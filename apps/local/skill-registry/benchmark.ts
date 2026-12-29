import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {scope,document,open,brokerFixture} from "./fixture.ts";
const dir=mkdtempSync(join(tmpdir(),"nimmee-skill-bench-")),authority=brokerFixture(),{db,registry}=open(join(dir,"db"),authority.broker);
try{
  const samples:number[]=[];
  for(let i=0;i<55;i++){
    const start=performance.now(),edit=authority.edit(registry,{kind:"version",skill:"guide",expected:registry.readHead(scope,"guide"),document:{...document,markdown:("Synthetic "+i+"\n").repeat(1000)}});
    authority.edit(registry,{kind:"pin",skill:"guide",agent:"agent",expected:registry.readPin(scope,"guide","agent"),digest:edit.result.digest,enabled:true});
    if(registry.readVersion(scope,"guide",edit.result.digest)?.markdown!==("Synthetic "+i+"\n").repeat(1000))throw Error("fixture failure");
    if(i>=5)samples.push(performance.now()-start);
  }
  samples.sort((a,b)=>a-b);console.log(JSON.stringify({samples:samples.length,p50Ms:(samples[24]+samples[25])/2,p95Ms:samples[47],maxMs:samples[49]}));
}finally{db.close();rmSync(dir,{recursive:true,force:true});}
