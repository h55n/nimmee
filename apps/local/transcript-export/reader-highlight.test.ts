import assert from "node:assert/strict";
import test from "node:test";

const readerUrl=new URL("../../web/reader-model.mjs",import.meta.url);
const {highlightRanges,highlightResult,maxHighlightRanges,indexMessages}=await import(readerUrl.href);

test("normalization maps matches back to original graphemes, including compatibility composition",()=>{
  for(const [value,query,expected] of [
    ["x ㄱㅏ y","가",[[2,4]]],["x ﬃ y","fi",[[2,3]]],["e\u0301 É","é",[[0,2],[3,4]]],
    ["ΟΣ/ος/οσ","οσ",[[0,2],[3,5],[6,8]]],["👩‍💻","💻",[[0,5]]],["İ","i",[[0,1]]],
    ["<img> .* [x]","<img>",[[0,5]]],["aaaa","aa",[[0,4]]]
  ] as const) assert.deepEqual(highlightRanges(value,query),expected);
  assert.deepEqual(highlightRanges("No match","  "),[]);
  assert.deepEqual(highlightRanges("No match","absent"),[]);
});
test("dense and dispersed matches bound node count without changing original text or matching semantics",()=>{
  const source="a ".repeat(32768);
  const ranges=highlightRanges(source,"a");
  assert.equal(ranges.length,maxHighlightRanges);
  assert.deepEqual(ranges.at(-1),[126,127]);
  assert.deepEqual(highlightRanges("a".repeat(65536),"a"),[[0,65536]]);
  const entries=[{author:"ﬃ",text:"Other text",role:"member"},{author:"other",text:"ﬃ",role:"member"}];
  const find=indexMessages(entries);
  assert.deepEqual(find("fi","all",false),[0,1]);
  assert.deepEqual(find("fi","all",false,"fi"),[]);
  assert.deepEqual(find("","all",false,"fi"),[0]);
});

test("display budget suppresses expensive marks honestly without changing textual search",()=>{
  const large="ﷺ".repeat(21845),source="a ".repeat(32768);
  assert.deepEqual(highlightResult(large,"الله",65536),{ranges:[],partial:true,work:0});
  const dense=highlightResult(source,"a",65536);
  assert.equal(dense.partial,true);
  assert.equal(dense.work,65536);
  assert.equal(dense.ranges.length,64);
  assert.deepEqual(highlightResult("x","x",0),{ranges:[],partial:true,work:0});
  assert.deepEqual(indexMessages([{author:"member",text:large,role:"member"}])("الله","all",false),[0]);
});
