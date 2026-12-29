import {test, type TestContext} from "node:test";
import assert from "node:assert/strict";
import {PassThrough} from "node:stream";
import {join} from "node:path";
import {AcpError, AcpTextClient} from "./client.ts";

type Options = ConstructorParameters<typeof AcpTextClient>[2];
const lexicalCwd = join(process.cwd(), "synthetic-options-no-path-open");
const valid = () => ({cwd: lexicalCwd, requestTimeoutMs: 1000, cancelTimeoutMs: 100});
const events = ["data","end","close","error","readable","resume","finish"] as const;
function state(stream: PassThrough) {
  return {listeners: events.map(e => stream.listenerCount(e)), flowing: stream.readableFlowing,
    readBytes: stream.readableLength, writeBytes: stream.writableLength, destroyed: stream.destroyed};
}
function attempt(raw: unknown) {
  const input = new PassThrough(), output = new PassThrough();
  let added = 0, traffic = 0, errors = 0;
  input.on("newListener", () => added++);
  output.on("newListener", () => added++);
  output.on("data", b => traffic += b.length);
  input.on("error", () => errors++); output.on("error", () => errors++);
  added = 0;
  const before = [state(input), state(output)];
  let client: AcpTextClient | undefined, error: unknown;
  try { client = new AcpTextClient(input, output, raw as Options); } catch (e) { error = e; }
  const after = [state(input), state(output)], registered = added, bytes = traffic, emittedErrors = errors;
  if (client) client.close();
  else { input.destroy(); output.destroy(); }
  return {error, before, after, registered, bytes, emittedErrors};
}
function rejected(raw: unknown, label: string) {
  const result = attempt(raw);
  assert.ok(result.error instanceof AcpError, label + ": typed failure");
  assert.equal(result.error.code, "invalid_input", label);
  assert.equal(result.error.uncertain, false, label);
  assert.equal(result.error.message, "ACP invalid_input", label);
  assert.equal(result.registered, 0, label + ": no stream listeners added");
  assert.equal(result.bytes, 0, label + ": no outbound bytes");
  assert.equal(result.emittedErrors, 0, label + ": no stream error");
  assert.deepEqual(result.after, result.before, label + ": no stream state change");
}
test("trusted host getters are rejected without invocation or stream attachment", () => {
  for (const field of ["cwd","requestTimeoutMs","cancelTimeoutMs"] as const) {
    let reads = 0;
    const obj = valid(), next = obj[field];
    Object.defineProperty(obj, field, {enumerable:true, get() { reads++; return next; }});
    rejected(obj, field);
    assert.equal(reads, 0, field + ": getter invoked");
  }
  let reads = 0;
  const throws = Object.defineProperty(valid(), "cwd", {enumerable:true, get() { reads++; throw Error("synthetic private getter error"); }});
  rejected(throws, "throwing getter");
  assert.equal(reads, 0);
});
test("a changing getter cannot replace a validated host value during an options copy", () => {
  let reads = 0;
  const obj = valid();
  Object.defineProperty(obj, "requestTimeoutMs", {enumerable:true, get() {
    reads++;
    return reads <= 3 ? 1000 : 120001;
  }});
  rejected(obj, "drifting timeout");
  assert.equal(reads, 0);
});
test("proxies including revoked proxies are rejected before any trap, listener or stream I/O", () => {
  let traps = 0;
  const proxy = new Proxy(valid(), {
    get(target, key, receiver) { traps++; return Reflect.get(target, key, receiver); },
    ownKeys(target) { traps++; return Reflect.ownKeys(target); },
    getOwnPropertyDescriptor(target, key) { traps++; return Reflect.getOwnPropertyDescriptor(target, key); },
    getPrototypeOf(target) { traps++; return Reflect.getPrototypeOf(target); },
    has(target, key) { traps++; return Reflect.has(target, key); },
    isExtensible(target) { traps++; return Reflect.isExtensible(target); },
  });
  rejected(proxy, "forwarding proxy"); assert.equal(traps, 0);
  const revoked = Proxy.revocable(valid(), {}); revoked.revoke();
  rejected(revoked.proxy, "revoked proxy");
  const throwing = new Proxy(valid(), {get() { traps++; throw Error("untrusted trap"); }, getPrototypeOf() { traps++; throw Error("untrusted trap"); }, ownKeys() { traps++; throw Error("untrusted trap"); }});
  rejected(throwing, "throwing proxy"); assert.equal(traps, 0);
});
test("only exact own enumerable data fields on plain host records are accepted", () => {
  let inheritedReads = 0, extraReads = 0;
  const inherited = Object.create(Object.defineProperty({requestTimeoutMs:1000,cancelTimeoutMs:100}, "cwd",
    {enumerable:true,get(){inheritedReads++;return lexicalCwd}}));
  const extraGetter = Object.defineProperty(valid(), "surplus", {enumerable:true,get(){extraReads++;return "not part of options"}});
  const nonEnumerable = Object.defineProperty(valid(),"cwd",{enumerable:false,value:lexicalCwd});
  const customPrototype = Object.assign(Object.create({marker:"not plain"}),valid());
  const symbol = Symbol("extra");
  const extraSymbol = Object.assign(valid(),{[symbol]:true});
  const extraProto = Object.defineProperty(valid(),"__proto__",{enumerable:true,value:{extra:true}});
  for (const [label,raw] of [
    ["inherited",inherited],["custom prototype",customPrototype],["extra getter",extraGetter],
    ["non-enumerable",nonEnumerable],["extra string",{...valid(),surplus:true}],
    ["extra symbol",extraSymbol],["extra proto",extraProto],
    ["missing cwd",{requestTimeoutMs:1000,cancelTimeoutMs:100}],
    ["array",Object.assign([],valid())],["function",Object.assign(()=>{},valid())],
    ["date",Object.assign(new Date(0),valid())],
  ] as const) rejected(raw,label);
  assert.equal(inheritedReads,0); assert.equal(extraReads,0);
});
test("invalid copied values preserve the existing lexical and integer bounds without coercion", () => {
  let coerced = 0;
  const coercion = {[Symbol.toPrimitive](){coerced++;return 100}};
  const cases: [string,unknown][]=[
    ["null",null],["undefined",undefined],["primitive",42],["missing",{}],
    ["relative cwd",{...valid(),cwd:"relative-fixture"}],
    ["empty cwd",{...valid(),cwd:""}],
    ["oversized cwd",{...valid(),cwd:lexicalCwd+"x".repeat(4097)}],
    ["control cwd",{...valid(),cwd:lexicalCwd+"\u0000"}],
    ["invalid Unicode cwd",{...valid(),cwd:lexicalCwd+"\ud800"}],
    ["cwd object",{...valid(),cwd:coercion}],
  ];
  for (const field of ["requestTimeoutMs","cancelTimeoutMs"] as const) {
    const cap=field==="requestTimeoutMs"?120000:5000;
    for (const value of [0,-1,cap+1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER,1n,"100",coercion])
      cases.push([field + " invalid", {...valid(),[field]:value}]);
  }
  for (const [label,raw] of cases) rejected(raw,label);
  assert.equal(coerced,0);
});
function attach(t:TestContext, options:Options) {
  const input=new PassThrough(),output=new PassThrough();
  const c=new AcpTextClient(input,output,options);t.after(()=>c.close());
  return {c,input,output};
}
type Request={jsonrpc:"2.0";id?:number;method:string;params:Record<string,unknown>};
function synthetic(t:TestContext, options:Options, now:{value:number}, cancel=false) {
  const {c,input,output}=attach(t,options),requests:Request[]=[];
  let promptId:number|undefined;
  const send=(value:unknown)=>input.write(Buffer.from(JSON.stringify(value)+"\n"));
  output.on("data",raw=>{
    const req=JSON.parse(raw.toString()) as Request;requests.push(req);
    if(req.method==="initialize")send({jsonrpc:"2.0",id:req.id,result:{protocolVersion:1,agentCapabilities:{},authMethods:[]}});
    else if(req.method==="session/new")send({jsonrpc:"2.0",id:req.id,result:{sessionId:"fixture-session"}});
    else if(req.method==="session/prompt"){
      promptId=req.id;
      if(!cancel)now.value=50;
      send({jsonrpc:"2.0",method:"session/update",params:{sessionId:"fixture-session",update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"fixture"}}}});
      if(!cancel)send({jsonrpc:"2.0",id:req.id,result:{stopReason:"end_turn"}});
    }else if(req.method==="session/cancel"){
      now.value=50;send({jsonrpc:"2.0",id:promptId,result:{stopReason:"cancelled"}});
    }
  });
  return {c,requests};
}
test("valid host options allow exact inclusive bounds and own frozen or null-prototype data", t => {
  for(const options of [
    Object.freeze({cwd:lexicalCwd,requestTimeoutMs:1,cancelTimeoutMs:1}),
    Object.freeze({cwd:lexicalCwd,requestTimeoutMs:120000,cancelTimeoutMs:5000}),
    Object.assign(Object.create(null),valid()) as Options,
    Object.freeze(valid()),
  ]){
    const {c,input}=attach(t,options);
    assert.equal(input.listenerCount("data"),1); c.close();
  }
});
test("actual synthetic pipes use the one validated path and request deadline after caller mutation", async t => {
  const clock={value:0};t.mock.method(performance,"now",()=>clock.value);
  const original=valid(),{c,requests}=synthetic(t,original,clock);
  original.cwd="mutated-relative";original.requestTimeoutMs=1;original.cancelTimeoutMs=1;
  await c.initialize();assert.equal(await c.openSession(),"fixture-session");
  const fragments:string[]=[];const result=await c.prompt("local fixture",s=>fragments.push(s));
  assert.deepEqual(fragments,["fixture"]);assert.equal(result.stopReason,"end_turn");
  assert.deepEqual(requests.map(r=>r.method),["initialize","session/new","session/prompt"]);
  assert.deepEqual(requests[1].params,{cwd:lexicalCwd,mcpServers:[]});
});
test("actual synthetic cancellation pipe retains copied grace after caller mutates the host record", async t => {
  const clock={value:0};t.mock.method(performance,"now",()=>clock.value);
  const original=valid(),{c,requests}=synthetic(t,original,clock,true);
  original.cwd="mutated-relative";original.requestTimeoutMs=1;original.cancelTimeoutMs=1;
  await c.initialize();await c.openSession();
  const fragments:string[]=[];const result=await c.prompt("local fixture",s=>{fragments.push(s);assert.equal(c.cancel(),true)});
  assert.deepEqual(fragments,["fixture"]);assert.deepEqual(result,{stopReason:"cancelled",cancelRequested:true,visibleBytes:7,deniedRequests:0});
  assert.deepEqual(requests.map(r=>r.method),["initialize","session/new","session/prompt","session/cancel"]);
  assert.deepEqual(requests[1].params,{cwd:lexicalCwd,mcpServers:[]});
});
test("ordinary host data descriptors are inspected once each, without freezing the caller record", t => {
  const source=valid(), reads=new Map<PropertyKey,number>();
  const descriptor=Object.getOwnPropertyDescriptor;
  t.mock.method(Object,"getOwnPropertyDescriptor",(target:object,key:PropertyKey)=>{
    if(target===source)reads.set(key,(reads.get(key)??0)+1);
    return descriptor(target,key);
  });
  const {c}=attach(t,source);
  assert.deepEqual([...reads.entries()],[["cwd",1],["requestTimeoutMs",1],["cancelTimeoutMs",1]]);
  assert.equal(Object.isFrozen(source),false);
  source.cwd="caller-may-edit-own-record";
  c.close();
});
