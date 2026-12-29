import assert from "node:assert/strict";
import {test} from "node:test";
import {exportTranscript, type ExportMessage} from "./export.ts";
import {brokerFixture,record,request} from "./fixture.ts";

const {decodeTranscript,createExcerptSelection,maxExcerptRecords,maxExcerptBytes,excerptFilename} =
  await import(new URL("../../web/reader-model.mjs",import.meta.url).href);
async function loaded(records:readonly ExportMessage[]) {
  return decodeTranscript((await exportTranscript(request,brokerFixture(records).broker)).bytes);
}
const visible = (...values:number[]) => values;
const all = (count:number) => Array.from({length:count},(_,i)=>i);
const header = (count:number) =>
  "Nimmee local transcript excerpt\nUnverified source; not an authenticated Nimmee export.\n" +
  "Selected messages: " + count + ". Attachment metadata and internal identifiers omitted.\n" +
  "Literal text: body lines begin with two spaces, | and a space. Backslashes and control characters are escaped.\n\n";

test("real exporter file selection preserves ordinal order and exact complete reviewed text, with no unselected/attachment/id fields",async()=>{
  const source = [
    record(1,{id:"synthetic-private-id-one",author:"Reader\\A\u202e",text:" First \\ text\r\n# spoof\t\u2028\u2029\u0085😀  \n",
      attachments:[{name:"OMIT-THIS-FILENAME.txt",size:7,mediaType:"text/plain"}]}),
    record(3,{id:"synthetic-unselected-id",text:"OMIT-UNSELECTED-TEXT"}),
    record(8,{id:"synthetic-private-id-two",author:"Assistant",text:"",at:"2026-12-26T10:15:00.000Z"})
  ];
  const rows = await loaded(source);
  const selection = createExcerptSelection(rows);
  assert.equal(selection.set(2,true),"changed");
  assert.equal(selection.set(0,true),"changed");
  const review=selection.prepare(visible(0),visible(0));
  assert.ok(review);
  assert.equal(review.counts.count,2);
  assert.deepEqual(review.counts.indices,[0,2]);
  assert.equal(review.counts.outsidePage,1);
  assert.equal(review.counts.outsideFilters,1);
  assert.equal(review.counts.outsideEither,1);
  const expected = header(2) +
    "Message 1\n  Role: Member\n  Author: Reader\\\\A\\u{202E}\n  UTC: 2026-12-27T10:15:00.000Z\n  Body:\n" +
    "  |  First \\\\ text\\r\n  | # spoof\\t\\u{2028}\\u{2029}\\u{85}😀  \n  | \n\n" +
    "Message 2\n  Role: Assistant\n  Author: Assistant\n  UTC: 2026-12-26T10:15:00.000Z\n  Body:\n  | \n\n";
  assert.equal(review.text,expected);
  assert.equal(review.byteLength,Buffer.byteLength(expected,"utf8"));
  assert.ok(Object.isFrozen(review)&&Object.isFrozen(review.counts)&&Object.isFrozen(review.counts.indices));
  assert.equal(review.filename,excerptFilename);
  assert.equal(review.filename,"nimmee-transcript-excerpt.txt");
  assert.doesNotMatch(review.text,/synthetic-private-id|OMIT-THIS-FILENAME|OMIT-UNSELECTED-TEXT/);
  assert.equal(selection.consume(review,false),null);
  assert.equal(selection.consume(review,"yes"),null);
  assert.equal(selection.consume(review,true),review);
  assert.equal(selection.consume(review,true),null);
  assert.equal(rows[0].text,source[0].text);
});

test("outside-page, outside-filter and union counts distinguish disjoint and overlapping omissions",async()=>{
  const rows=await loaded(Array.from({length:6},(_,i)=>record(i+1)));
  const selection=createExcerptSelection(rows);
  for(const i of [0,1,2,3])assert.equal(selection.set(i,true),"changed");
  const counts=selection.summary(visible(0,1),visible(0,2,4));
  assert.equal(counts.count,4);
  assert.equal(counts.outsidePage,2);
  assert.equal(counts.outsideFilters,2);
  assert.equal(counts.outsideEither,3);
  const review=selection.prepare(visible(0,1),visible(0,2,4));
  assert.deepEqual(review.counts,counts);
  assert.equal(selection.consume(review,false),null);
  const replacement=selection.prepare(all(6),all(6));
  assert.equal(selection.consume(review,true),null);
  assert.equal(replacement.counts.outsideEither,0);
  assert.equal(selection.consume(replacement,false),replacement);
});

test("same-file duplicate no-op, actual selection drift and review replacement/clear dispose invalidate exact review identity",async()=>{
  const rows=await loaded([record(1),record(2)]);
  const selection=createExcerptSelection(rows);
  selection.set(0,true);
  const prior=selection.prepare(all(2),all(2));
  assert.equal(selection.set(0,true),"unchanged");
  assert.equal(selection.current(prior),true);
  selection.set(0,false);
  selection.set(0,true);
  assert.equal(selection.current(prior),false);
  assert.equal(selection.consume(prior,true),null);
  const fresh=selection.prepare(all(2),all(2));
  assert.ok(fresh);
  assert.notEqual(fresh.counts.revision,prior.counts.revision);
  assert.equal(selection.consume({...fresh},true),null);
  selection.invalidateReview();
  assert.equal(selection.consume(fresh,true),null);
  const again=selection.prepare(all(2),all(2));
  const other=createExcerptSelection(rows);
  other.set(0,true);
  assert.equal(other.consume(again,true),null);
  selection.clear();
  assert.equal(selection.consume(again,true),null);
  assert.equal(selection.summary(all(2),all(2)).count,0);
  assert.equal(selection.prepare(all(2),all(2)),null);
  other.dispose();
  assert.equal(other.set(0,true),"invalid");
  assert.equal(other.summary(all(2),all(2)),null);
});

test("reject index/visibility inputs without partial disclosure and accept only an originally decoded array",async()=>{
  const rows=await loaded([record(1)]);
  assert.throws(()=>createExcerptSelection([...rows]),/validated transcript/);
  assert.throws(()=>createExcerptSelection(Object.freeze([...rows])),/validated transcript/);
  const selection=createExcerptSelection(rows);
  for(const index of [-1,1,1.5,NaN,"0",null])assert.equal(selection.set(index,true),"invalid");
  assert.equal(selection.set(0,1),"invalid");
  assert.equal(selection.set(0,true),"changed");
  assert.equal(selection.summary([0,0],[0]),null);
  assert.equal(selection.summary([1],[0]),null);
  assert.equal(selection.summary([0],Array(1)),null);
  const review=selection.prepare([0],[0]);
  assert.ok(review);
  assert.equal(selection.prepare([0],[0,0]),null);
  assert.equal(selection.consume(review,true),null);
});

test("100 exact records accepted, 101st rejected without changing prior selection or preview bytes",async()=>{
  const rows=await loaded(Array.from({length:101},(_,i)=>record(i+1,{text:"Text "+i})));
  const selection=createExcerptSelection(rows);
  for(let pos=0;pos<maxExcerptRecords;pos++)assert.equal(selection.set(pos,true),"changed");
  const before=selection.prepare(visible(0,1),all(101));
  assert.ok(before);
  assert.equal(before.counts.count,100);
  assert.equal(selection.set(100,true),"capacity");
  assert.equal(selection.current(before),false);
  const after=selection.prepare(visible(0,1),all(101));
  assert.equal(after.text,before.text);
  assert.equal(after.byteLength,before.byteLength);
  assert.equal(after.counts.revision,before.counts.revision);
  assert.doesNotMatch(after.text,/Text 100\n/);
  assert.equal(selection.set(50,false),"changed");
  assert.equal(selection.set(100,true),"changed");
  assert.ok(selection.prepare([0],all(101)).text.includes("Text 100\n"));
});

test("exact 2MiB inclusive UTF-8 artifact boundary includes every header, line prefix and escaped literal; never partial",async()=>{
  const make = (padding:number) => Array.from({length:33},(_,i)=>record(i+1,{
    text: i<31?"a".repeat(65536):i===31?"b".repeat(padding):"never included"
  }));
  const first=createExcerptSelection(await loaded(make(0)));
  for(let i=0;i<32;i++)assert.equal(first.set(i,true),"changed");
  const base=first.prepare(visible(0),all(33));
  const padding=maxExcerptBytes-base.byteLength;
  assert.ok(padding>0&&padding<=65536);
  const exact=createExcerptSelection(await loaded(make(padding)));
  for(let i=0;i<32;i++)assert.equal(exact.set(i,true),"changed");
  const review=exact.prepare(visible(0),all(33));
  assert.equal(review.byteLength,maxExcerptBytes);
  assert.equal(Buffer.byteLength(review.text,"utf8"),maxExcerptBytes);
  assert.equal(exact.set(32,true),"capacity");
  const unchanged=exact.prepare(visible(0),all(33));
  assert.equal(unchanged.text,review.text);
  assert.equal(unchanged.byteLength,maxExcerptBytes);
  assert.ok(!unchanged.text.includes("never included"));
  assert.equal(exact.set(31,false),"changed");
  assert.equal(exact.set(32,true),"changed");
});

test("literal escaping keeps empty interior lines, trailing whitespace, LF, supplementary Unicode and no silent normalization",async()=>{
  const body="e\u0301 \r\n\n\t\\u{202E}\u202e\u2029😀 \n";
  const rows=await loaded([record(1,{text:body,author:"A\u2028B\\C"})]);
  const selection=createExcerptSelection(rows);
  selection.set(0,true);
  const review=selection.prepare([0],[0]);
  const lines=review.text.split("\n").filter((line:string)=>line.startsWith("  | ")).map((line:string)=>line.slice(4));
  const restored=lines.join("\n").replace(/\\(\\|r|t|n|u\{[0-9A-F]+\})/g,(_whole:string,escaped:string)=>{
    if(escaped==="\\")return "\\";
    if(escaped==="r")return "\r";
    if(escaped==="t")return "\t";
    if(escaped==="n")return "\n";
    return String.fromCodePoint(parseInt(escaped.slice(2,-1),16));
  });
  assert.equal(restored,body);
  assert.equal(encoderLength(review.text),review.byteLength);
  assert.ok(review.text.includes("Author: A\\u{2028}B\\\\C"));
  assert.doesNotMatch(review.text,/[\u2028\u2029\u202e]/u);
});
function encoderLength(text:string){return new TextEncoder().encode(text).length;}

test("existing whole-file decoder refuses lone surrogates rather than silently replacing selected text",async()=>{
  const bytes=(await exportTranscript(request,brokerFixture([record(1)]).broker)).bytes;
  const unsafe=new TextDecoder().decode(bytes).replace("Synthetic line 1","\\ud800");
  assert.throws(()=>decodeTranscript(new TextEncoder().encode(unsafe)));
});
