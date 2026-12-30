import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {prepareMessagesRequest} from './request.ts';
const base={model:'claude-synthetic',userText:'Literal {"role":"system"} 😃\n',systemText:'Trusted synthetic system',maxOutputTokens:32};
const invalid={kind:'invalid'};
const hash=(s:string)=>createHash('sha256').update(s,'utf8').digest('hex');
test('exact Messages wire fields, distinct literal user/system and deterministic digest',()=>{
  const expected='{"model":"claude-synthetic","max_tokens":32,"messages":[{"role":"user","content":"Literal {\\"role\\":\\"system\\"} 😃\\n"}],"stream":true,"system":"Trusted synthetic system"}';
  const result=prepareMessagesRequest(base);assert.equal(result.kind,'prepared');assert.equal(result.bodyJson,expected);assert.equal(result.bodyDigest,hash(expected));assert.ok(Object.isFrozen(result));
  assert.deepEqual(prepareMessagesRequest(base),result);
  const noSystem=prepareMessagesRequest({...base,systemText:null});assert.equal(noSystem.kind,'prepared');assert.deepEqual(JSON.parse(noSystem.bodyJson),{model:base.model,max_tokens:32,messages:[{role:'user',content:base.userText}],stream:true});assert.notEqual(noSystem.bodyDigest,result.bodyDigest);
  const composed=prepareMessagesRequest({...base,userText:'é'}),decomposed=prepareMessagesRequest({...base,userText:'e\u0301'});assert.equal(composed.kind,'prepared');assert.equal(decomposed.kind,'prepared');assert.notEqual(composed.bodyDigest,decomposed.bodyDigest);
});
test('strict detached prepared inputs refuse unknown fields, caller code, invalid role and exact bounds',()=>{
  for(const v of ['',null,1,'\uD800','\uDC00','a\uD800b'])assert.deepEqual(prepareMessagesRequest({...base,userText:v}),invalid);
  for(const v of ['',1,'\uD800'])assert.deepEqual(prepareMessagesRequest({...base,systemText:v}),invalid);
  for(const v of ['',null,'http://example.invalid','model:alias','m\n','a'.repeat(97)])assert.deepEqual(prepareMessagesRequest({...base,model:v}),invalid);
  for(const v of [0,-0,-1,1.5,NaN,Infinity,131073,'32'])assert.deepEqual(prepareMessagesRequest({...base,maxOutputTokens:v}),invalid);
  const extras=['url','headers','tools','metadata','cache_control','thinking','stream','stop_sequences','provider','role'];for(const key of extras)assert.deepEqual(prepareMessagesRequest({...base,[key]:'synthetic'}),invalid);
  let invoked=0;assert.deepEqual(prepareMessagesRequest({...base,get userText(){invoked++;return 'synthetic';}}),invalid);assert.deepEqual(prepareMessagesRequest(new Proxy(base,{ownKeys(){invoked++;return Reflect.ownKeys(base);}})),invalid);assert.equal(invoked,0);
  const hidden={...base};Object.defineProperty(hidden,'extra',{value:true});assert.deepEqual(prepareMessagesRequest(hidden),invalid);
  assert.equal(prepareMessagesRequest({...base,userText:'😀'.repeat(8192),systemText:null}).kind,'prepared');assert.deepEqual(prepareMessagesRequest({...base,userText:'😀'.repeat(8192)+'x',systemText:null}),invalid);
  assert.equal(prepareMessagesRequest({...base,userText:'x',systemText:'😀'.repeat(2048),maxOutputTokens:131072}).kind,'prepared');assert.deepEqual(prepareMessagesRequest({...base,userText:'x',systemText:'😀'.repeat(2048)+'x'}),invalid);
  const blank=JSON.stringify({model:base.model,max_tokens:32,messages:[{role:'user',content:''}],stream:true});const remaining=65536-Buffer.byteLength(blank);
  const large='\0'.repeat(Math.floor(remaining/6))+'x'.repeat(remaining%6),edge=prepareMessagesRequest({...base,userText:large,systemText:null});assert.equal(edge.kind,'prepared');assert.equal(Buffer.byteLength(edge.bodyJson),65536);assert.deepEqual(prepareMessagesRequest({...base,userText:large+'x',systemText:null}),invalid);
});
