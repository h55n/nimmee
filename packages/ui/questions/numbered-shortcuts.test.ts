import assert from "node:assert/strict";
import test from "node:test";
import {numberedChoiceIndex} from "./numbered-shortcuts.ts";
const plain={key:"1",isTrusted:true,defaultPrevented:false,repeat:false,isComposing:false,keyCode:49,altKey:false,ctrlKey:false,metaKey:false,shiftKey:false};
test("numbered question choice keys map only ASCII 1 through 9",()=>{
  for(let i=1;i<=9;i++)assert.equal(numberedChoiceIndex({...plain,key:String(i)}),i-1);
  for(const key of ["0","10","١","a","Enter"," ","Escape",""])assert.equal(numberedChoiceIndex({...plain,key}),null);
});
test("modified repeated composition and non-native events do not select",()=>{
  for(const key of ["defaultPrevented","repeat","isComposing","altKey","ctrlKey","metaKey","shiftKey"] as const){
    assert.equal(numberedChoiceIndex({...plain,[key]:true}),null);
  }
  assert.equal(numberedChoiceIndex({...plain,isTrusted:false}),null);
  assert.equal(numberedChoiceIndex({...plain,keyCode:229}),null);
});
