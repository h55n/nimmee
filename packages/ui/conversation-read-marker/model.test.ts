import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeReadReply,messageText,MAX_MESSAGE_BYTES} from './model.ts';
function view(){return {kind:'view',displayedRead:false,manualUnread:false,hasUnread:true,messages:[{text:'नमस्ते\n<literal>',read:true},{text:'Second',read:false}]};}
test('portable exact projection copies literal messages and preserves independent unread flag',()=>{
  const value=view(),decoded=decodeReadReply(value);assert.deepEqual(decoded,value);value.messages[0].text='changed';assert.deepEqual(decoded,view());
  const read={...view(),displayedRead:true,manualUnread:true,messages:view().messages.map(m=>({...m,read:true}))};assert.deepEqual(decodeReadReply({kind:'marked',view:read}),{kind:'marked',view:read});
  for(const kind of ['denied','unknown','unavailable'])assert.deepEqual(decodeReadReply({kind}),{kind});
  assert.equal(messageText('नमस्ते\t<literal>\n'),true);assert.equal(messageText('a'.repeat(MAX_MESSAGE_BYTES)),true);assert.equal(messageText('é'.repeat(MAX_MESSAGE_BYTES)),false);assert.equal(messageText('\ud800'),false);assert.equal(messageText('x\u202e'),false);
});
test('portable projection refuses inconsistent read prefix, private fields and malformed responses',()=>{
  const invalid=[{...view(),through:'1'},{...view(),messages:[{...view().messages[0],position:'1'}]}, {...view(),messages:[{text:'first',read:false},{text:'second',read:true}]},{...view(),displayedRead:true},{...view(),hasUnread:false},{...view(),messages:[]},{...view(),messages:new Array(1)},{...view(),messages:[{text:'\u0000',read:false}]},{...view(),messages:[{text:'\ud800',read:false}]},{...view(),displayedRead:true,manualUnread:true,hasUnread:false,messages:[{text:'x',read:true}]},{kind:'marked',view:view()},{kind:'denied',reason:'private'},{kind:'unknown',receipt:'private'}];
  for(const value of invalid)assert.equal(decodeReadReply(value),undefined);
  let reads=0;assert.equal(decodeReadReply({...view(),get messages(){reads++;return view().messages;}}),undefined);assert.equal(reads,0);
});
