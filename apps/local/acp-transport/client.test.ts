import {test,type TestContext} from "node:test";
import assert from "node:assert/strict";
import {PassThrough} from "node:stream";
import {spawn} from "node:child_process";
import {mkdtempSync,mkdirSync,symlinkSync,realpathSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {AcpTextClient,AcpError} from "./client.ts";
const peer=fileURLToPath(new URL("./fixture-peer.ts",import.meta.url));
function setup(t:TestContext,mode:string,options={requestTimeoutMs:5000,cancelTimeoutMs:500},useAlias=false){
  const home=mkdtempSync(join(tmpdir(),"nimmee-acp-"));
  let approvedPath=home;
  if(useAlias){
    const physical=join(home,"physical");mkdirSync(physical);
    approvedPath=join(home,"alias");symlinkSync(physical,approvedPath,process.platform==="win32"?"junction":"dir");
  }
  // The fixture broker resolves its own authorized disposable directory before launching the peer. https://nodejs.org/api/child_process.html#child_processspawncommand-args-options
  // macOS temp paths may have a different lexical alias than child getcwd(). https://nodejs.org/api/fs.html#fsrealpathsyncpath-options
  const cwd=realpathSync(approvedPath);
  const child=spawn(process.execPath,[peer,mode],{cwd,stdio:["pipe","pipe","pipe"],env:{PATH:process.env.PATH??"",...(process.platform==="win32"?{SystemRoot:process.env.SystemRoot??"C:\\Windows"}:{})}});
  let fixtureCwdMismatch=false;
  child.stderr.on("data",bytes=>{if(bytes.toString().includes("fixture_cwd_mismatch"))fixtureCwdMismatch=true;});
  const closed=new Promise<void>(resolve=>child.once("close",()=>resolve()));
  const client=new AcpTextClient(child.stdout,child.stdin,{cwd,...options});
  t.after(async()=>{
    client.close();if(child.exitCode===null&&child.signalCode===null)child.kill();
    await closed;if(fixtureCwdMismatch)t.diagnostic("synthetic peer rejected a lexical cwd mismatch");rmSync(home,{recursive:true,force:true});
  });
  return client;
}
const fail=(code:string,uncertain:boolean)=>(error:unknown)=>{
  assert.ok(error instanceof AcpError);assert.equal(error.code,code);assert.equal(error.uncertain,uncertain);
  assert.equal(error.message,"ACP "+code);return true;
};
async function ready(t:TestContext,mode:string,options?:{requestTimeoutMs:number;cancelTimeoutMs:number}){
  const c=setup(t,mode,options);await c.initialize();assert.equal(await c.openSession(),"fixture-session");return c;
}

test("actual stdio v1 negotiation, new session and fragmented UTF-8 stream, no private thought/echo",async t=>{
  const c=setup(t,"normal");await assert.rejects(c.openSession(),fail("invalid_state",false));
  await c.initialize();await assert.rejects(c.initialize(),fail("invalid_state",false));
  assert.equal(await c.openSession(),"fixture-session");
  const fragments:string[]=[];
  const out=await c.prompt("synthetic text",s=>fragments.push(s));
  assert.equal(fragments.join(""),"Namaste 🧱\nWelcome.");
  assert.deepEqual(out,{stopReason:"end_turn",cancelRequested:false,visibleBytes:Buffer.byteLength(fragments.join("")),deniedRequests:0});
  await assert.rejects(c.prompt("no second turn",()=>{}),fail("invalid_state",false));
});
test("exact protocol version required; unsupported authentication never launches another login",async t=>{
  const c=setup(t,"unsupported");await assert.rejects(c.initialize(),fail("unsupported_protocol",false));
  const a=setup(t,"auth");await assert.rejects(a.initialize(),fail("auth_required",false));
  await assert.rejects(a.openSession(),fail("invalid_state",false));
});
test("prompt data and serialized frame limits fail before send, then authorized text can run",async t=>{
  const c=await ready(t,"normal");
  for(const input of ["","\ud800","🧱".repeat(16_385),"\u0000".repeat(65_536)])
    await assert.rejects(c.prompt(input,()=>{}),fail("invalid_input",false));
  const out=await c.prompt("valid",()=>{});assert.equal(out.stopReason,"end_turn");
});
test("concurrent prompt is refused; cancellation acknowledged, later text not forwarded",async t=>{
  const c=await ready(t,"cancel");const out:string[]=[];
  const turn=c.prompt("first",s=>{out.push(s);assert.equal(c.cancel(),true);assert.equal(c.cancel(),false);});
  await assert.rejects(c.prompt("second",()=>{}),fail("invalid_state",false));
  const finished=await turn;
  assert.deepEqual(out,["before"]);assert.deepEqual(finished,{stopReason:"cancelled",cancelRequested:true,visibleBytes:6,deniedRequests:0});
});
test("protocol cancellation error -32800 acknowledged only for requested cancellation",async t=>{
  const c=await ready(t,"cancel-error");const out=await c.prompt("first",()=>c.cancel());
  assert.equal(out.stopReason,"cancelled");assert.equal(out.cancelRequested,true);
});
test("an unacknowledged cancel does not claim cancellation; timeout reports unknown prompt outcome",async t=>{
  const c=await ready(t,"ignore-cancel",{requestTimeoutMs:5000,cancelTimeoutMs:100});
  await assert.rejects(c.prompt("first",()=>c.cancel()),fail("timeout",true));
  assert.equal(c.cancel(),false);
});
test("agent permission request always cancelled and file request denied; no local callbacks/effect",async t=>{
  for(const mode of ["permission","file"]){
    const c=await ready(t,mode);let visible=false;
    const out=await c.prompt("first",()=>visible=true);
    assert.equal(out.deniedRequests,1);assert.equal(out.stopReason,"cancelled");assert.equal(out.cancelRequested,true);assert.equal(visible,false);
  }
});
test("wrong response ID, wrong session, late data and unsupported content fail closed",async t=>{
  for(const mode of ["wrong-session","wrong-id","bad-content","late","unknown-stop"]){
    const c=await ready(t,mode);let called=false;
    await assert.rejects(c.prompt("first",()=>called=true),fail("protocol_error",true));assert.equal(called,false);
  }
});
test("malformed JSON/UTF-8 and an overlong unterminated frame cannot produce output",async t=>{
  for(const [mode,code] of [["malformed","protocol_error"],["utf8","protocol_error"],["overframe","limit"]]){
    const c=await ready(t,mode);let called=false;
    await assert.rejects(c.prompt("first",()=>called=true),fail(code,true));assert.equal(called,false);
  }
});
test("cumulative visible text is bounded across individually valid frames",async t=>{
  const c=await ready(t,"total-text");let count=0;
  await assert.rejects(c.prompt("first",s=>count+=Buffer.byteLength(s)),fail("limit",true));
  assert.equal(count,880_000);
});
test("process exit after first delta is an unknown outcome, not an automatically replayed request",async t=>{
  const c=await ready(t,"exit");const out:string[]=[];
  await assert.rejects(c.prompt("first",s=>out.push(s)),fail("connection_closed",true));
  assert.deepEqual(out,["before failure"]);
  await assert.rejects(c.prompt("retry",()=>{}),fail("invalid_state",false));
});
test("provider error does not leak raw credential/path-like text and callbacks fail safely",async t=>{
  const c=await ready(t,"provider-error");await assert.rejects(c.prompt("first",()=>{}),fail("provider_error",true));
  const v=await ready(t,"normal");await assert.rejects(v.prompt("first",()=>{throw new Error("private callback canary");}),fail("consumer_error",true));
});
test("unresponsive prompt times out without replay or claimed cancellation",async t=>{
  const c=await ready(t,"no-reply",{requestTimeoutMs:2000,cancelTimeoutMs:100});
  await assert.rejects(c.prompt("first",()=>{}),fail("timeout",true));
  await assert.rejects(c.prompt("second",()=>{}),fail("invalid_state",false));
});

test("total frame count includes private or discarded messages, so hidden output cannot flood the client",async t=>{
  const c=await ready(t,"flood");let called=false;
  await assert.rejects(c.prompt("first",()=>called=true),fail("limit",true));assert.equal(called,false);
});
test("deterministic byte-at-a-time transport segmentation preserves exact multibyte text",async ()=>{
  const inbound=new PassThrough(),outbound=new PassThrough();
  const c=new AcpTextClient(inbound,outbound,{cwd:process.cwd(),requestTimeoutMs:5000,cancelTimeoutMs:100});
  const send=(v:unknown)=>{const bytes=Buffer.from(JSON.stringify(v)+"\n");for(const byte of bytes)inbound.write(Buffer.from([byte]));};
  outbound.on("data",raw=>{
    const msg=JSON.parse(raw.toString());
    if(msg.method==="initialize")send({jsonrpc:"2.0",id:msg.id,result:{protocolVersion:1,agentCapabilities:{},authMethods:[]}});
    if(msg.method==="session/new")send({jsonrpc:"2.0",id:msg.id,result:{sessionId:"fixture-session"}});
    if(msg.method==="session/prompt"){
      send({jsonrpc:"2.0",method:"session/update",params:{sessionId:"fixture-session",update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"हिन्दी 🧱\n"}}}});
      send({jsonrpc:"2.0",id:msg.id,result:{stopReason:"end_turn"}});
    }
  });
  try{
    await c.initialize();await c.openSession();const result:string[]=[];
    const done=await c.prompt("synthetic",x=>result.push(x));
    assert.deepEqual(result,["हिन्दी 🧱\n"]);assert.equal(done.visibleBytes,Buffer.byteLength(result[0]));
  }finally{c.close();}
});

test("oversize cumulative hidden input hits wire-byte cap, not just visible text or frame count",async t=>{
  const c=await ready(t,"wire-bytes");let visible=false;
  await assert.rejects(c.prompt("first",()=>visible=true),fail("limit",true));assert.equal(visible,false);
});
test("invalid native session identity stops the connection; explicit refusal is returned, never retried",async t=>{
  const bad=setup(t,"bad-session");await bad.initialize();await assert.rejects(bad.openSession(),fail("protocol_error",false));
  const c=await ready(t,"refusal");assert.equal((await c.prompt("first",()=>{})).stopReason,"refusal");
  await assert.rejects(c.prompt("retry",()=>{}),fail("invalid_state",false));
});

test("trusted fixture broker resolves a disposable cwd alias before opening stdio session",async t=>{
  const c=setup(t,"normal",undefined,true);await c.initialize();await c.openSession();const text:string[]=[];
  const result=await c.prompt("synthetic",s=>text.push(s));
  assert.equal(result.stopReason,"end_turn");assert.equal(text.join(""),"Namaste 🧱\nWelcome.");
});

for(const variant of ["end_turn","later delta and end_turn","end_turn after a real synchronous wait"] as const){
  test("an over-deadline callback rejects same-chunk "+variant,async t=>{
    let now=0;
    const useRealTime=variant==="end_turn after a real synchronous wait";
    if(!useRealTime)t.mock.method(performance,"now",()=>now);
    const input=new PassThrough(),output=new PassThrough();
    const budget=useRealTime?250:5000;
    const c=new AcpTextClient(input,output,{cwd:process.cwd(),requestTimeoutMs:budget,cancelTimeoutMs:500});
    t.after(()=>c.close());
    const delta=(text:string)=>({jsonrpc:"2.0",method:"session/update",params:{sessionId:"fixture-session",
      update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text}}}});
    const line=(value:unknown)=>JSON.stringify(value)+"\n";
    const requests:string[]=[];
    output.on("data",raw=>{
      const {method,id}=JSON.parse(raw.toString());
      requests.push(method);
      if(method==="initialize")input.write(line({jsonrpc:"2.0",id,result:{protocolVersion:1,authMethods:[],agentCapabilities:{}}}));
      if(method==="session/new")input.write(line({jsonrpc:"2.0",id,result:{sessionId:"fixture-session"}}));
      if(method==="session/prompt")input.write(line(delta("before"))+(variant==="later delta and end_turn"?line(delta("late")):"")+line({jsonrpc:"2.0",id,result:{stopReason:"end_turn"}}));
    });
    await c.initialize();await c.openSession();
    const seen:string[]=[];
    const turn=c.prompt("synthetic",text=>{
      seen.push(text);
      if(useRealTime)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,budget+10);
      else now=budget+1;
    });
    await assert.rejects(turn,fail("timeout",true));
    assert.deepEqual(seen,["before"]);
    await assert.rejects(c.prompt("no retry",()=>{}),fail("invalid_state",false));
    assert.deepEqual(requests,["initialize","session/new","session/prompt"]);
  });
}

for(const scenario of [
  {name:"late cancel call",cancelAt:20000,afterCall:20000,sent:false,timely:false},
  {name:"ack at grace deadline",cancelAt:100,afterCall:5100,sent:true,timely:false},
  {name:"ack at original deadline",cancelAt:18000,afterCall:20000,sent:true,timely:false},
  {name:"ack just before grace deadline",cancelAt:100,afterCall:5099,sent:true,timely:true},
]){
  test("actual stdio cancellation deadline: "+scenario.name,async t=>{
    const c=await ready(t,"cancel-error",{requestTimeoutMs:20000,cancelTimeoutMs:5000});
    let now=0;
    t.mock.method(performance,"now",()=>now);
    const seen:string[]=[];
    let sent:boolean|undefined;
    const turn=c.prompt("synthetic",text=>{
      seen.push(text);now=scenario.cancelAt;sent=c.cancel();now=scenario.afterCall;
    });
    if(scenario.timely){
      const result=await turn;
      assert.equal(result.stopReason,"cancelled");assert.equal(result.cancelRequested,true);
    }else{
      await assert.rejects(turn,fail("timeout",true));
    }
    assert.deepEqual(seen,["before"]);assert.equal(sent,scenario.sent);assert.equal(c.cancel(),false);
  });
}
