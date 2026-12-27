import {exportTranscript} from "./export.ts";
import {brokerFixture,record,request} from "./fixture.ts";
const messages=Array.from({length:256},(_,i)=>record(i+1,{text:("Synthetic transcript text "+i+"\n").repeat(40)}));
const samples:number[]=[];
for(let i=0;i<55;i++){
  const start=performance.now(),a=await exportTranscript(request,brokerFixture(messages).broker);
  if(a.messageCount!==256||JSON.parse(a.bytes.toString("utf8")).messages.length!==256)throw Error("fixture failure");
  if(i>=5)samples.push(performance.now()-start);
}
samples.sort((a,b)=>a-b);
console.log(JSON.stringify({samples:samples.length,p50Ms:(samples[24]+samples[25])/2,p95Ms:samples[47],maxMs:samples[49]}));
