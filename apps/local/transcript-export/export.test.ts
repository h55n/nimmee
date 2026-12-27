import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {exportTranscript,ExportError,type ExportRequest,type TranscriptBroker,type ExportMessage,type ExportPage,type ExportQuery} from "./export.ts";
import {scope,request,record,page,brokerFixture} from "./fixture.ts";
const fail=(code:string)=>(e:unknown)=>e instanceof ExportError&&e.code===code&&e.message==="Transcript export "+code;
function custom(fn:TranscriptBroker["page"],current:TranscriptBroker["current"]=()=>true):TranscriptBroker{return {page:fn,current};}
test("selected IDs only, consistent authorized pages and chronological exact JSON artifact, actual disposable file bytes/hash",async t=>{
  const first=record(1,{text:"नमस्ते\r\nemoji 🧱 e\u0301",attachments:[{name:"notes.txt",mediaType:"text/plain",size:36}]});
  const b=brokerFixture([first,record(2,{text:"Not selected"}),record(3)],1);
  const a=await exportTranscript({...request,selection:{kind:"ids",ids:["m3","m1"]}},b.broker);
  assert.equal(b.calls(),2);assert.deepEqual(b.seen[0].request.selection,{kind:"ids",ids:["m1","m3"]});
  assert.ok(b.seen.every(q=>q.digest===b.seen[0].digest));
  assert.equal(a.messageCount,2);assert.equal(a.attachmentCount,1);assert.equal(a.filename,"transcript.json");
  const parsed=JSON.parse(a.bytes.toString("utf8"));
  assert.deepEqual(parsed.messages.map((m:{id:string})=>m.id),["m1","m3"]);
  assert.equal(parsed.messages[0].text,first.text);assert.deepEqual(parsed.messages[0].attachments,first.attachments);
  assert.equal(a.bytes.includes("Not selected"),false);assert.equal(a.bytes.includes(scope.snapshotId),false);
  const dir=mkdtempSync(join(tmpdir(),"nimmee-transcript-export-"));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,a.filename);writeFileSync(path,a.bytes);
  assert.deepEqual(readFileSync(path),a.bytes);assert.equal(a.sha256,createHash("sha256").update(readFileSync(path)).digest("hex"));
});
test("plain text and Markdown literal formatting never place user-controlled content outside indented block",async()=>{
  const unsafe="[link](https://example.invalid/)\r\n![image](https://example.invalid/track)\n<script>synthetic text</script>\n```\n# spoof\u2028- list\u2029end";
  const m=record(1,{author:"**Label**",text:unsafe,attachments:[{name:"[file].txt",mediaType:"text/plain",size:12}]});
  for(const format of ["text","markdown"] as const){
    const a=await exportTranscript({...request,format},brokerFixture([m]).broker);
    assert.equal(a.filename,format==="text"?"transcript.txt":"transcript.md");
    const lines=a.bytes.toString("utf8").split("\n"),indent=format==="markdown"?"    ":"  ";
    assert.ok(lines.includes(indent+"[link](https://example.invalid/)"));
    assert.ok(lines.includes(indent+"<script>synthetic text</script>"));
    assert.ok(lines.includes(indent+"# spoof"));assert.ok(lines.includes(indent+"- list"));
    for(const line of lines)assert.ok(line===""||line.startsWith(indent)||line===(format==="markdown"?"# Transcript":"Transcript")||line===(format==="markdown"?"## Message 1":"Message 1"));
  }
});
test("attachment omit requires source omit and export has no attachment fields; metadata-only cannot include source URLs or paths",async()=>{
  const m=record(1,{attachments:[{name:"ok.pdf",mediaType:"application/pdf",size:99}]});
  const a=await exportTranscript({...request,attachments:"omit"},brokerFixture([m]).broker);
  assert.equal(a.attachmentCount,0);assert.equal("attachments" in JSON.parse(a.bytes.toString()).messages[0],false);
  await assert.rejects(exportTranscript({...request,attachments:"omit"},custom(async(q,c)=>page(q,c,null,1,[m]))),fail("inconsistent"));
  for(const bad of [{name:"../private.pdf",mediaType:"application/pdf",size:1},{name:"C:\\file.pdf",mediaType:"application/pdf",size:1},
    {name:"file",mediaType:"text/plain\n",size:1},{name:"file",mediaType:"text/plain",size:1,url:"https://example.invalid/"}]){
    await assert.rejects(exportTranscript(request,brokerFixture([record(1,{attachments:[bad]})]).broker),fail("inconsistent"));
  }
});
test("empty explicit whole snapshot exports valid zero-message artifact, selected omissions/extras fail without any artifact",async()=>{
  const empty=await exportTranscript(request,brokerFixture([]).broker);
  assert.equal(empty.messageCount,0);assert.deepEqual(JSON.parse(empty.bytes.toString()).messages,[]);
  const selected={...request,selection:{kind:"ids",ids:["m1","not-visible"]}} as const;
  await assert.rejects(exportTranscript(selected,brokerFixture([record(1)]).broker),fail("unavailable"));
  await assert.rejects(exportTranscript({...request,selection:{kind:"ids",ids:["m1"]}},custom(async(q,c)=>page(q,c,null,1,[record(2)]))),fail("unavailable"));
});
test("hidden, partial, system/tool-author and unexpected provider fields rejected, never serialized",async()=>{
  for(const changed of [{visibility:"hidden"},{state:"partial"},{role:"tool"},{role:"system"},{hiddenReasoning:"fixture internal provider text"},
    {rawArguments:"fixture internal arguments"},{text:"unpaired \uD800"},{author:"name\nspoof"},{ordinal:"01"},{revision:"0"},
    {ordinal:"9223372036854775808"},{at:"2026-02-30T10:15:00Z"}]){
    const m={...record(1),...changed} as ExportMessage;
    await assert.rejects(exportTranscript(request,brokerFixture([m]).broker),fail("inconsistent"));
  }
});
test("cross-scope, different snapshot/query/cursor, count change or too-large page rejected",async()=>{
  for(const change of [{scope:{...scope,workspace:"other"}},{scope:{...scope,authorityRevision:"3"}},{scope:{...scope,snapshotRevision:"8"}},
    {queryDigest:"0".repeat(64)},{cursor:"wrong"},{records:Array.from({length:65},(_,i)=>record(i+1))}]){
    await assert.rejects(exportTranscript(request,custom(async(q,c)=>({...page(q,c,null,1,[record(1)]),...change} as ExportPage))),fail("inconsistent"));
  }
  await assert.rejects(exportTranscript(request,custom(async(q,c)=>c===null?page(q,c,"next",2,[record(1)]):page(q,c,null,3,[record(2)]))),fail("inconsistent"));
});
test("duplicate IDs/ordinals, decreasing order, repeated cursor and incomplete totals fail",async()=>{
  const pairs=[[record(1),record(1,{ordinal:"6"})],[record(1),record(2,{ordinal:"3"})],[record(2),record(1)]] as const;
  for(const pair of pairs)await assert.rejects(exportTranscript(request,custom(async(q,c)=>c===null?page(q,c,"next",2,[pair[0]]):page(q,c,null,2,[pair[1]]))),fail("inconsistent"));
  await assert.rejects(exportTranscript(request,custom(async(q,c)=>page(q,c,"repeat",1,[]))),fail("inconsistent"));
  await assert.rejects(exportTranscript(request,custom(async(q,c)=>page(q,c,null,2,[record(1)]))),fail("unavailable"));
});
test("visible ordinal gaps and legitimate empty scanned pages advance opaque cursor correctly",async()=>{
  const seen:(string|null)[]=[];
  const b=custom(async(q,c)=>{seen.push(c);return c===null?page(q,c,"empty",2,[record(1)]):c==="empty"?page(q,c,"next",2,[]):page(q,c,null,2,[record(500)])});
  const a=await exportTranscript(request,b);
  assert.deepEqual(seen,[null,"empty","next"]);assert.deepEqual(JSON.parse(a.bytes.toString()).messages.map((m:{ordinal:string})=>m.ordinal),["3","1500"]);
});
test("no page read on denied export authority; revocation after first page denies before another read",async()=>{
  const fixture=brokerFixture([record(1)]);fixture.setAllowed(false);await assert.rejects(exportTranscript(request,fixture.broker),fail("unavailable"));assert.equal(fixture.calls(),0);
  let active=true,reads=0;
  const b=custom(async(q,c)=>{reads++;active=false;return page(q,c,"next",2,[record(1)]);},()=>active);
  await assert.rejects(exportTranscript(request,b),fail("unavailable"));assert.equal(reads,1);
});
test("final current authority check before artifact release fails closed; no intermediate output",async()=>{
  let checks=0;
  const b=custom(async(q,c)=>page(q,c,null,1,[record(1)]),()=>++checks<5);
  await assert.rejects(exportTranscript(request,b),fail("unavailable"));assert.equal(checks,5);
  let release:((p:ExportPage)=>void)|undefined;let last:ExportQuery|undefined;
  const pending=exportTranscript(request,custom(async(q,c)=>{
    if(c===null)return page(q,c,"second",2,[record(1)]);
    last=q;return new Promise(resolve=>release=resolve);
  }));
  let done=false;void pending.then(()=>done=true,()=>done=true);
  await delay(5);assert.equal(done,false);assert.ok(last&&release);
  release(page(last,"second",null,2,[record(2)]));const a=await pending;assert.equal(a.messageCount,2);
});
test("caller abort and deadline stop pagination and ignore late broker result without exposing any data",async()=>{
  const controller=new AbortController();let received:AbortSignal|undefined,reads=0;
  const b=custom(async(q,c,_limit,signal)=>{reads++;received=signal;await delay(50);return page(q,c,null,1,[record(1)])});
  const pending=exportTranscript(request,b,{signal:controller.signal});await delay(1);controller.abort();
  await assert.rejects(pending,fail("cancelled"));assert.ok(received?.aborted);await delay(55);assert.equal(reads,1);
  received=undefined;
  const slow=custom(async(q,c,_limit,signal)=>{received=signal;await delay(150);return page(q,c,null,1,[record(1)])});
  await assert.rejects(exportTranscript(request,slow,{timeoutMs:60}),fail("timeout"));assert.ok((received as AbortSignal|undefined)?.aborted);
  await delay(155);
  let called=false;await assert.rejects(exportTranscript(request,custom(async(q,c)=>{called=true;return page(q,c,null,0,[])}),{signal:controller.signal}),fail("cancelled"));assert.equal(called,false);
});
test("actual page/record/output/attachment limits stop allocation and fail without partial artifact",async()=>{
  await assert.rejects(exportTranscript(request,custom(async(q,c)=>page(q,c,null,5001,[]))),fail("capacity"));
  const hugeIds=Array.from({length:2500},(_,i)=>"x".repeat(250)+String(i));
  await assert.rejects(exportTranscript({...request,selection:{kind:"ids",ids:hugeIds}},brokerFixture([]).broker),fail("capacity"));
  let pages=0;await assert.rejects(exportTranscript(request,custom(async(q,c)=>page(q,c,"cursor-"+(++pages),1,[]))),fail("capacity"));assert.equal(pages,128);
  const repeated="x".repeat(65_536),records=Array.from({length:129},(_,i)=>record(i+1,{text:repeated}));
  await assert.rejects(exportTranscript(request,brokerFixture(records).broker),fail("capacity"));
  await assert.rejects(exportTranscript(request,brokerFixture([record(1,{text:"🧱".repeat(16_385)})]).broker),fail("inconsistent"));
  await assert.rejects(exportTranscript(request,brokerFixture([record(1,{attachments:Array.from({length:17},(_,i)=>({name:"attachment"+i,mediaType:"text/plain",size:1}))})]).broker),fail("inconsistent"));
});
test("request shapes/duplicates/bounds fail before broker reads; provider errors are generic, query is frozen",async()=>{
  let calls=0;
  const broker=custom(async(q,c)=>{calls++;return page(q,c,null,0,[])});
  for(const invalid of [{...request,selection:{kind:"ids",ids:[]}},{...request,selection:{kind:"ids",ids:["a","a"]}},
    {...request,scope:{...scope,epoch:"0"}},{...request,format:"html"},{...request,extra:"unknown"}]){
    await assert.rejects(exportTranscript(invalid as ExportRequest,broker),fail("invalid"));
  }
  await assert.rejects(exportTranscript(request,broker,{timeoutMs:1}),fail("invalid"));assert.equal(calls,0);
  await assert.rejects(exportTranscript(request,custom(async()=>{throw Error("fixture hidden provider payload");})),fail("unavailable"));
  await exportTranscript({...request,selection:{kind:"ids",ids:["m1"]}},custom(async(q,c)=>{
    assert.ok(Object.isFrozen(q)&&Object.isFrozen(q.request)&&Object.isFrozen(q.request.scope)&&Object.isFrozen(q.request.selection));
    assert.ok(q.request.selection.kind==="ids"&&Object.isFrozen(q.request.selection.ids));return page(q,c,null,1,[record(1)]);
  }));
});
