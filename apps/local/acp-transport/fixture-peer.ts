import {createInterface} from "node:readline";
import assert from "node:assert/strict";
import {MAX_FRAME_BYTES} from "./client.ts";

const mode=process.argv[2],session="fixture-session";
const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
const write=(value:unknown)=>process.stdout.write(JSON.stringify(value)+"\n");
const response=(id:unknown,result:unknown)=>write({jsonrpc:"2.0",id,result});
const message=(text:string,target=session,kind="agent_message_chunk")=>({jsonrpc:"2.0",method:"session/update",params:{sessionId:target,update:{sessionUpdate:kind,content:{type:"text",text}}}});
let promptId:number|undefined,denied=false;
lines.on("line",raw=>{
  const m=JSON.parse(raw);assert.equal(m.jsonrpc,"2.0");
  if(m.method==="initialize"){
    assert.equal(m.params.protocolVersion,1);assert.deepEqual(m.params.clientCapabilities,{fs:{readTextFile:false,writeTextFile:false},terminal:false});
    response(m.id,{protocolVersion:mode==="unsupported"?2:1,agentCapabilities:{},authMethods:mode==="auth"?[{id:"fixture",name:"synthetic"}]:[]});
  }else if(m.method==="session/new"){
    if(m.params.cwd!==process.cwd()){process.stderr.write("fixture_cwd_mismatch\n");process.exit(42);}
    assert.deepEqual(m.params.mcpServers,[]);
    response(m.id,{sessionId:mode==="bad-session"?"bad\n":session});
  }else if(m.method==="session/prompt"){
    assert.equal(m.params.sessionId,session);assert.equal(m.params.prompt.length,1);assert.equal(m.params.prompt[0].type,"text");
    promptId=m.id;
    switch(mode){
      case "normal":{
        write(message("synthetic hidden canary",session,"agent_thought_chunk"));
        write(message("user echo",session,"user_message_chunk"));
        const frame=Buffer.from(JSON.stringify(message("Namaste 🧱\n"))+"\n");
        const marker=frame.indexOf(Buffer.from("🧱"))+2;
        process.stdout.write(frame.subarray(0,marker));
        setTimeout(()=>{
          process.stdout.write(frame.subarray(marker));write(message("Welcome."));response(promptId,{stopReason:"end_turn"});
        },5);
        break;
      }
      case "cancel":case "cancel-error":case "ignore-cancel":
        write(message("before"));break;
      case "permission":
        write({jsonrpc:"2.0",id:"ask-permission",method:"session/request_permission",params:{sessionId:session,toolCall:{toolCallId:"synthetic",title:"Fixture tool"},options:[{optionId:"allow",name:"Allow once",kind:"allow_once"},{optionId:"reject",name:"Reject once",kind:"reject_once"}]}});break;
      case "file":
        write({jsonrpc:"2.0",id:"ask-file",method:"fs/read_text_file",params:{sessionId:session,path:"synthetic-file"}});break;
      case "wrong-session":
        write(message("other user's synthetic text","other-session"));break;
      case "wrong-id":
        response(m.id+1,{stopReason:"end_turn"});break;
      case "malformed":
        process.stdout.write("{invalid\n");break;
      case "utf8":
        process.stdout.write(Buffer.from([0xff,10]));break;
      case "overframe":
        process.stdout.write(Buffer.alloc(MAX_FRAME_BYTES+1,65));break;
      case "total-text":
        for(let i=0;i<6;i++)write(message("x".repeat(220_000)));
        break;
      case "wire-bytes":
        for(let i=0;i<20;i++)write(message("x".repeat(240_000),session,"agent_thought_chunk"));
        break;
      case "refusal":response(m.id,{stopReason:"refusal"});break;
      case "flood":
        for(let i=0;i<4100;i++)write(message("synthetic",session,"agent_thought_chunk"));
        break;
      case "bad-content":
        write({...message(""),params:{sessionId:session,update:{sessionUpdate:"agent_message_chunk",content:{type:"image",data:"synthetic"}}}});break;
      case "exit":
        process.stdout.write(JSON.stringify(message("before failure"))+"\n",()=>process.exit(37));break;
      case "provider-error":
        write({jsonrpc:"2.0",id:m.id,error:{code:-32000,message:"synthetic private token/path never echo"}});break;
      case "late":
        process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result:{stopReason:"end_turn"}})+"\n"+JSON.stringify(message("too late"))+"\n");break;
      case "no-reply":break;
      case "unknown-stop":response(m.id,{stopReason:"made_up"});break;
      default:throw new Error("invalid fixture mode");
    }
  }else if(m.id==="ask-permission"){
    assert.deepEqual(m.result,{outcome:{outcome:"cancelled"}});denied=true;
  }else if(m.id==="ask-file"){
    assert.equal(m.error.code,-32601);denied=true;
  }else if(m.method==="session/cancel"){
    assert.equal(m.params.sessionId,session);assert.notEqual(promptId,undefined);
    if(mode==="ignore-cancel")return;
    if(mode==="permission"||mode==="file")assert.ok(denied);
    write(message("late cancelled text"));
    if(mode==="cancel-error")write({jsonrpc:"2.0",id:promptId,error:{code:-32800,message:"synthetic"}});
    else response(promptId,{stopReason:"cancelled"});
  }else{
    throw new Error("unexpected client entry");
  }
});
