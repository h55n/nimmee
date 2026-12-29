import {once} from "node:events";
import assert from "node:assert/strict";
import {test} from "node:test";
import {exportTranscript} from "./export.ts";
import {brokerFixture,record,request} from "./fixture.ts";

const readerUrl = new URL("../../web/reader-model.mjs", import.meta.url);
const {decodeTranscript, indexMessages, createReader, maxBytes} = await import(readerUrl.href);
const encode = (s:string) => new TextEncoder().encode(s);
const output = async (count:number) => (await exportTranscript(request,
  brokerFixture(Array.from({length:count},(_,i)=>record(i+1))).broker)).bytes;

test("real exporter round trip preserves literal Unicode, ordinal gaps and metadata policy", async () => {
  const source = [record(1,{author:"ΝΙΚΟΣ",text:"[.*] <img> 😀\nनमस्ते",attachments:[{name:"report.txt",mediaType:"text/plain",size:0}]}),
    record(5,{text:"ＡＢＣ"}),record(8)];
  for (const attachments of ["omit","metadata"] as const) {
    const {bytes} = await exportTranscript({...request,attachments},brokerFixture(source,1).broker);
    const rows = decodeTranscript(bytes);
    assert.deepEqual(rows.map((row:{text:string})=>row.text),source.map(row=>row.text));
    assert.equal(rows[1].ordinal,"15");
    const find = indexMessages(rows);
    assert.deepEqual(find("νικοσ","member",false),[0]);
    assert.deepEqual(find("[.*]","member",false,"νικοσ"),[0]);
    assert.deepEqual(find("νικοσ","member",false,"νικοσ"),[]);
    assert.deepEqual(find("abc","all",false,"νικοσ"),[]);
    assert.throws(()=>find("","all",false,"x".repeat(121)));
    assert.deepEqual(find("abc","all",false),[1]);
    assert.deepEqual(find("[.*]","all",false),[0]);
    assert.deepEqual(find("","assistant",false),[2]);
    assert.deepEqual(find("","all",true),attachments==="omit"?[]:[0]);
    assert.throws(()=>find("x".repeat(121),"all",false));
  }
});

test("empty and full-size exporter snapshots remain searchable",async()=>{
  assert.deepEqual(decodeTranscript(await output(0)),[]);
  const rows=decodeTranscript(await output(5000));
  assert.equal(rows.length,5000);
  assert.deepEqual(indexMessages(rows)("line 5000","all",false),[4999]);
});

test("invalid file is rejected as a whole before disclosure",async()=>{
  const bytes=await output(2);
  const original=new TextDecoder().decode(bytes);
  const bad=[
    original.replace('"version":1','"version":2,"version":1'),
    original.replace('"version":1','"version":2'),
    original.replace('"id":"m2"','"id":"m1"'),
    original.replace('"ordinal":"6"','"ordinal":"2"'),
    original.replace('"revision":"1"','"revision":"9223372036854775808"'),
    original.replace("2026-12-27","2026-02-30"),
    original.replace('"member"','"system"'),
    original.replace('"attachments":[]','"attachments":[{"name":"../x","mediaType":"text/plain","size":1}]'),
    original.replace('"attachments":[]','"secret":"hidden"'),
    original.replace("Synthetic line 2","x".repeat(65537)),
    original.replace("Synthetic line 2","\\ud800"),
    original.replace('"metadata"','"omit"')
  ];
  for(const input of bad) {
    assert.notEqual(input,original);
    assert.throws(()=>decodeTranscript(encode(input)));
  }
  assert.throws(()=>decodeTranscript(Uint8Array.of(255)));
  assert.throws(()=>decodeTranscript(new Uint8Array(maxBytes+1)));
});

test("close and replacement invalidate outstanding reads including late errors",async()=>{
  const reader=createReader(),bytes=await output(2);
  let read=false;
  await assert.rejects(reader.open({size:maxBytes+1,arrayBuffer(){read=true;}}));
  assert.equal(read,false);
  const good={size:bytes.length,arrayBuffer:async()=>bytes};
  const stale=reader.open(good);
  reader.close();
  assert.equal(await stale,null);
  const failed=reader.open({size:5,arrayBuffer:async()=>{throw Error("private path");}});
  assert.equal((await reader.open(good)).length,2);
  assert.equal(await failed,null);
  await assert.rejects(reader.open({...good,size:1}),/^Error: Choose an original Nimmee/);
});

test("loopback reader serves only static assets and never accepts a file upload",{timeout:15000},async t=>{
  const {spawn}=await import("node:child_process");

  const {fileURLToPath}=await import("node:url");
  const {randomInt}=await import("node:crypto");
  const server=fileURLToPath(new URL("../../web/server.mjs",import.meta.url));
  let base="";
  for(let attempt=0;attempt<4;attempt++){
    const port=String(randomInt(20000,48000));
    const child=spawn(process.execPath,[server],{env:{...process.env,PORT:port},stdio:["ignore","pipe","pipe"]});
    t.after(()=>{if(child.exitCode===null&&!child.killed)child.kill();});
    let collision=false;
    child.stderr.on("data",chunk=>{if(String(chunk).includes("EADDRINUSE"))collision=true;});
    const ready=await Promise.race([once(child.stdout,"data").then(()=>true),once(child,"close").then(()=>false)]);
    if(!ready&&!collision)assert.fail("Loopback server failed before listening");
    if(ready){base="http://127.0.0.1:"+port;break;}
  }
  assert.ok(base);
  for(const path of ["/transcripts/read","/reader.mjs","/reader-model.mjs","/reader.css"]){
    const response=await fetch(base+path);
    assert.equal(response.status,200);
    assert.match(response.headers.get("content-security-policy")??"",/connect-src 'none'/);
    assert.equal(response.headers.get("cache-control"),"no-store");
    assert.ok((await response.text()).length>0);
    const head=await fetch(base+path,{method:"HEAD"});
    assert.equal(head.status,200);
    assert.equal(await head.text(),"");
  }
  assert.equal((await fetch(base+"/transcripts/read",{method:"POST",body:"synthetic"})).status,405);
  assert.equal((await fetch(base+"/transcripts/read/sample.json")).status,404);
  assert.equal((await fetch(base+"/reader.html")).status,404);
});
