import assert from "node:assert/strict";
import test from "node:test";
import {parseMessageBlocks} from "../message-blocks.mjs";

test("literal paragraphs, semantic lists and quotations preserve readable text",()=>{
  assert.deepEqual(parseMessageBlocks("Intro\n- first\n* second\n3. third\n9. ninth\n> quote\n> more\nlast"),[
    {kind:"text",text:"Intro\n"},{kind:"ul",items:[{text:"first"},{text:"second"}]},
    {kind:"ol",items:[{text:"third",ordinal:3},{text:"ninth",ordinal:9}]},
    {kind:"quote",text:"quote\nmore\n"},{kind:"text",text:"last"},
  ]);
});
test("fenced blocks preserve exact body bytes including line endings, whitespace and literal markup",()=>{
  const body="  const literal = '<img src=x>';\r\n\treturn literal;  \r\n";
  assert.deepEqual(parseMessageBlocks("````js\r\n"+body+"```\r\n````\r\n```\n\n```"),[
    {kind:"code",language:"js",text:body+"```\r\n"},{kind:"code",language:"",text:"\n"},
  ]);
  assert.deepEqual(parseMessageBlocks("```\n```"),[{kind:"code",language:"",text:""}]);
});
test("unclosed and unsupported fences remain literal",()=>{
  for(const text of ["```js\n- literal", "~~~js\n- literal\n~~~", "  ```\n> literal\n```", "```bad metadata\n- literal\n```", "````\n```\n- literal"]){
    assert.deepEqual(parseMessageBlocks(text),[{kind:"text",text}]);
  }
});
test("no advanced notation or markup is interpreted",()=>{
  const literal="<img src=x>\n| table |\n# Heading\n[link](https://example.invalid)\n**bold**\n  - nested\n";
  assert.deepEqual(parseMessageBlocks(literal),[{kind:"text",text:literal}]);
  assert.deepEqual(parseMessageBlocks(""),[]);
});
