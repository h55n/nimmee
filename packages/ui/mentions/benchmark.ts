import {createMentionPicker,LIMITS} from "./model.ts";
const scope={viewer:"viewer",workspace:"workspace",thread:"thread",authorizationRevision:"1"};
const members=Array.from({length:LIMITS.roster},(_,i)=>({id:"person-"+i,name:"Person "+i,detail:"Team "+i,mentionable:true}));
const model=createMentionPicker({current:()=>({scope,rosterRevision:"1",members})});
const samples:number[]=[];
for(let i=0;i<120;i++){
  const start=performance.now();
  if(!model.setQuery(model.view().version,String(i%10)))throw Error("Query failed");
  if(!model.view().connected)throw Error("Snapshot rejected");
  if(i>=20)samples.push(performance.now()-start);
}
samples.sort((a,b)=>a-b);
process.stdout.write(JSON.stringify({roster:members.length,samples:samples.length,p50Ms:(samples[49]+samples[50])/2,p95Ms:samples[94],maxMs:samples[99]})+"\n");
