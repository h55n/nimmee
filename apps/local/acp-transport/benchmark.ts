import {PassThrough} from "node:stream";
import {AcpTextClient} from "./client.ts";

const samples:number[]=[];
for(let i=0;i<55;i++){
  const input=new PassThrough(),output=new PassThrough();
  const c=new AcpTextClient(input,output,{cwd:process.cwd(),requestTimeoutMs:5000,cancelTimeoutMs:100});
  const reply=(value:unknown)=>input.write(JSON.stringify(value)+"\n");
  output.on("data",bytes=>{
    const request=JSON.parse(bytes.toString());
    const response=(result:unknown)=>reply({jsonrpc:"2.0",id:request.id,result});
    if(request.method==="initialize")response({protocolVersion:1,agentCapabilities:{},authMethods:[]});
    if(request.method==="session/new")response({sessionId:"synthetic-session"});
    if(request.method==="session/prompt"){
      for(let n=0;n<100;n++)reply({jsonrpc:"2.0",method:"session/update",params:{sessionId:"synthetic-session",
        update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"x".repeat(128)}}}});
      response({stopReason:"end_turn"});
    }
  });
  try{
    await c.initialize();await c.openSession();
    const start=performance.now();const result=await c.prompt("synthetic prompt",()=>{});
    if(result.visibleBytes!==12_800)throw Error("incorrect benchmark");
    if(i>=5)samples.push(performance.now()-start);
  }finally{c.close();}
}
samples.sort((a,b)=>a-b);
console.log(JSON.stringify({turns:samples.length,framesPerTurn:100,visibleBytesPerTurn:12800,p50Ms:(samples[24]+samples[25])/2,p95Ms:samples[47],maxMs:samples[49]}));
