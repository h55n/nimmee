import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {encodePreparedChatRequest} from './request.ts';
import {createChatCompletionStream,type ChatStreamResult} from './decoder.ts';

const model='fictional-chat-model',completionId='chatcmpl-fixture',created=1790000000,cap=20;
const userText='Synthetic user 😀\n  literal text',developerText='Synthetic developer 作業';
const prepared={model,userText,developerText,maxOutputTokens:cap};
const output='Synthetic 😀\n作業';
const counters={prompt_tokens:9,completion_tokens:5,total_tokens:14,prompt_tokens_details:{cached_tokens:2,cache_write_tokens:3},
  completion_tokens_details:{reasoning_tokens:0,audio_tokens:0,accepted_prediction_tokens:0,rejected_prediction_tokens:0}};
type Chunk=Record<string,unknown>;
const identity={id:completionId,object:'chat.completion.chunk',created,model};
const choice=(delta:Record<string,unknown>,finish_reason:string|null=null,index=0)=>({delta,index,finish_reason,logprobs:null});
const frame=(choices:unknown[],usage:unknown=null):Chunk=>({...identity,choices,usage,obfuscation:'fixture-padding',system_fingerprint:null,service_tier:'default'});
function chunks():Chunk[]{return [
  frame([choice({role:'assistant',content:''})]),
  frame([choice({content:'Synthetic 😀',refusal:null})]),
  frame([choice({content:'\n作業'})]),
  frame([choice({},'stop')]),
  frame([],counters),
];}
const sse=(events:unknown[],done=true)=>Buffer.from(events.map(event=>'data: '+JSON.stringify(event)+'\r\n\r\n').join('')+(done?'data: [DONE]\r\n\r\n':''),'utf8');
const decoder=()=>createChatCompletionStream(model,completionId,cap);
const expected={kind:'completed',text:output,usage:{inputTokens:9,cachedInputTokens:2,cacheWriteTokens:3,outputTokens:5,totalTokens:14}};
function decode(bytes:Uint8Array):ChatStreamResult{const d=decoder();d.push(bytes);return d.finish();}
function opaque(result:ChatStreamResult,kind:string){assert.deepEqual(result,{kind});assert.ok(Object.isFrozen(result));}
const replace=(index:number,chunk:Chunk,source=chunks())=>source.map((prior,i)=>i===index?chunk:prior);

test('exact canonical text-only request bytes and fingerprint; decoder identity is not authorization',()=>{
  const wire=encodePreparedChatRequest(prepared);
  assert.equal(wire.kind,'encoded');
  if(wire.kind!=='encoded')assert.fail();
  const expectedBody=JSON.stringify({model,messages:[{role:'developer',content:developerText},{role:'user',content:userText}],n:1,stream:true,store:false,
    max_completion_tokens:cap,stream_options:{include_usage:true}});
  assert.equal(wire.bodyJson,expectedBody);
  assert.equal(wire.bodyDigest,createHash('sha256').update(expectedBody,'utf8').digest('hex'));
  assert.ok(Object.isFrozen(wire));
  const noDeveloper=encodePreparedChatRequest({...prepared,developerText:null});
  assert.equal(noDeveloper.kind,'encoded');
  if(noDeveloper.kind!=='encoded')assert.fail();
  assert.deepEqual(JSON.parse(noDeveloper.bodyJson).messages,[{role:'user',content:userText}]);
  assert.notEqual(noDeveloper.bodyDigest,wire.bodyDigest);
});

test('invalid request descriptors, unsupported fields, scalar and serialized UTF8 bounds fail opaque without traps',()=>{
  let traps=0;
  const accessor={...prepared,get userText(){traps++;return userText;}},proxy=new Proxy(prepared,{
    get(){traps++;throw new Error('synthetic trap');},ownKeys(){traps++;throw new Error('synthetic trap');},
  });
  for(const bad of [null,[],proxy,accessor,{...prepared,url:'https://example.test'},{...prepared,messages:[]},
    {...prepared,model:'fictional\n'},{...prepared,model:'bad:model'},{...prepared,userText:''},
    {...prepared,developerText:''},{...prepared,userText:'\ud800'},{...prepared,userText:'😀'.repeat(8193)},
    {...prepared,developerText:'😀'.repeat(2049)},{...prepared,userText:'\x00'.repeat(32768)},
    {...prepared,maxOutputTokens:0},{...prepared,maxOutputTokens:1.5},{...prepared,maxOutputTokens:131073},
    {...prepared,[Symbol('extra')]:true},Object.create(prepared)])assert.deepEqual(encodePreparedChatRequest(bad),{kind:'invalid'});
  assert.equal(traps,0);
  for(const bad of ['bad\n','',':id'])assert.throws(()=>createChatCompletionStream(model,bad,cap),{message:'Invalid chat stream identity'});
});

test('one-byte fragmented UTF8, CRLF and usage become one immutable result only on clean EOF',()=>{
  const wire=sse(chunks()),d=decoder();
  for(const byte of wire)assert.ok(d.push(Uint8Array.of(byte)));
  const result=d.finish();assert.deepEqual(result,expected);
  assert.ok(Object.isFrozen(result));
  if(result.kind!=='completed')assert.fail();
  assert.ok(Object.isFrozen(result.usage));
  assert.equal(d.finish(),result);assert.equal(d.cancel(),result);assert.equal(d.push(Buffer.from('late')),false);
  const lf=Buffer.from(wire.toString('utf8').replaceAll('\r\n','\n'));
  assert.deepEqual(decode(lf),expected);
  const multiline=wire.toString('utf8').replace('data: {"id"','data: {\r\ndata: "id"');
  assert.deepEqual(decode(Buffer.from(': synthetic heartbeat\r\n\r\n'+multiline)),expected);
});

test('clean EOF without required stop, usage and fully framed DONE never returns provisional text',()=>{
  for(const bytes of [sse(chunks().slice(0,3),false),sse(chunks().slice(0,4),false),sse(chunks(),false),sse(chunks()).subarray(0,-1)])
    opaque(decode(bytes),'interrupted');
  const d=decoder();assert.ok(d.push(sse(chunks())));opaque(d.cancel(),'cancelled');opaque(d.finish(),'cancelled');
  const early=decoder();assert.ok(early.push(sse(chunks().slice(0,2),false)));opaque(early.cancel(),'cancelled');
  opaque(decode(sse(chunks().slice(0,4))),'invalid');
  opaque(decode(Buffer.concat([sse(chunks()),Buffer.from('data: [DONE]\r\n\r\n')])),'invalid');
  opaque(decode(Buffer.concat([sse(chunks()),sse([chunks()[0]],false)])),'invalid');
  opaque(decode(Buffer.concat([sse(chunks()),Buffer.from(': late\r\n\r\n')])),'invalid');
});

test('identity, single exact index, usage placement and role/finish sequencing fail closed',()=>{
  for(const [i,bad,kind] of [
    [1,{...chunks()[1],id:'chatcmpl-alien'},'invalid'],
    [1,{...chunks()[1],model:'different'},'invalid'],
    [2,{...chunks()[2],created:created+1},'invalid'],
    [0,{...chunks()[0],object:'response'},'invalid'],
    [1,frame([choice({content:'x'},null,1)]),'unsupported'],
    [1,frame([choice({content:'x'}),choice({content:'y'})]),'unsupported'],
    [0,frame([choice({role:'user'})]),'invalid'],
    [1,frame([choice({role:'assistant',content:'x'})]),'invalid'],
    [0,frame([choice({content:'x'})]),'invalid'],
    [1,frame([choice({content:'x'})],counters),'invalid'],
    [2,frame([],counters),'invalid'],
    [3,frame([choice({},'other')]),'invalid'],
    [4,frame([],null),'invalid'],
    [2,{...chunks()[2],service_tier:'priority'},'unsupported'],
    [2,{...chunks()[2],moderation:{input:'fixture'}},'unsupported'],
  ] as const)opaque(decode(sse(replace(i,bad))),kind);
  for(const reason of ['length','content_filter'])opaque(decode(sse(replace(3,frame([choice({},reason)])))),'incomplete');
  for(const reason of ['tool_calls','function_call'])opaque(decode(sse(replace(3,frame([choice({},reason)])))),'unsupported');
});

test('refusal, tools, audio, logprobs and raw provider errors cannot leak any provisional text',()=>{
  const alternatives=[
    frame([choice({refusal:'SYNTHETIC_REFUSAL'})]),
    frame([choice({tool_calls:[{index:0,function:{name:'never'}}]})]),
    frame([choice({function_call:{name:'never'}})]),
    frame([choice({audio:{id:'synthetic'}})]),
    frame([{...choice({content:'x'}),logprobs:{content:[]}}]),
    {...chunks()[2],unreviewed:'synthetic metadata'},
  ];
  for(const row of alternatives)opaque(decode(sse(replace(2,row))),'unsupported');
  const err={error:{message:'SYNTHETIC_PROVIDER_ERROR_CANARY',type:'synthetic_error',code:null,param:null}};
  opaque(decode(sse([chunks()[0],chunks()[1],err],false)),'failed');
  opaque(decode(sse([err],false)),'failed');
});

test('exact total, cache, cap and explicit usage detail; unsupported paid or nontext token counts never normalize',()=>{
  const badUsage=[
    {...counters,total_tokens:15},{...counters,prompt_tokens:-1},
    {...counters,completion_tokens:21,total_tokens:30},
    {...counters,prompt_tokens_details:{cached_tokens:10}},
    {...counters,prompt_tokens_details:{cached_tokens:2,cache_write_tokens:10}},
    {...counters,prompt_tokens_details:{}},{...counters,completion_tokens_details:{}},
    {...counters,prompt_tokens_details:null},{...counters,completion_tokens_details:null},
    {...counters,prompt_tokens_details:{cached_tokens:1,audio_tokens:1}},
    {...counters,prompt_tokens_details:{cached_tokens:1,image_tokens:1}},
    {...counters,completion_tokens_details:{reasoning_tokens:1}},
    {...counters,completion_tokens_details:{reasoning_tokens:0,rejected_prediction_tokens:1}},
    {...counters,completion_tokens_details:{reasoning_tokens:0,accepted_prediction_tokens:1}},
  ];
  for(const [i,bad] of badUsage.entries())opaque(decode(sse(replace(4,frame([],bad)))) ,i>8?'unsupported':'invalid');
  const explicit={...counters,prompt_tokens_details:{cached_tokens:0,audio_tokens:0,image_tokens:0,text_tokens:9},
    completion_tokens_details:{reasoning_tokens:0,text_tokens:5}};
  assert.deepEqual(decode(sse(replace(4,frame([],explicit)))),{...expected,usage:{...expected.usage,cachedInputTokens:0,cacheWriteTokens:null}});
  opaque(decode(sse(replace(4,frame([],{...explicit,prompt_tokens_details:{cached_tokens:0,text_tokens:8}})))),'invalid');
  opaque(decode(sse(replace(4,frame([],{...explicit,completion_tokens_details:{reasoning_tokens:0,text_tokens:4}})))),'invalid');
  const emptyCount={...counters,completion_tokens:0,total_tokens:9};
  opaque(decode(sse(replace(4,frame([],emptyCount)))),'invalid');
  const empty=[frame([choice({role:'assistant',content:''})]),frame([choice({},'stop')]),frame([],emptyCount)];
  assert.deepEqual(decode(sse(empty)),{kind:'completed',text:'',usage:{...expected.usage,outputTokens:0,totalTokens:9}});
});

test('JSON duplicate escaped fields, integer lexemes, malformed UTF8/BOM and event shape cannot pass',()=>{
  const valid=sse(chunks()).toString('utf8');
  for(const raw of [
    valid.replace('"model":"fictional-chat-model"','"model":"fictional-chat-model","model":"fictional-chat-model"'),
    valid.replace('"created":1790000000','"created":1790000000,"\\u0063reated":1790000000'),
    valid.replace('"index":0','"index":-0'),valid.replace('"prompt_tokens":9','"prompt_tokens":9.0'),
    valid.replace('"completion_tokens":5','"completion_tokens":5e0'),
    valid.replace('"created":1790000000','"created":1790000000.0'),
  ])opaque(decode(Buffer.from(raw)),'invalid');
  opaque(decode(Buffer.from('data: {\r\n\r\n')),'invalid');
  opaque(decode(Buffer.from('event: message\r\n'+valid)),'unsupported');
  opaque(decode(Buffer.from('\ufeff'+valid)),'unsupported');
  opaque(decode(Buffer.from([0xff])),'invalid');
  const partial=decoder();assert.ok(partial.push(Buffer.from([0xf0,0x9f])));opaque(partial.finish(),'invalid');
  opaque(decode(Buffer.from(valid.replace('Synthetic 😀','\\ud800'))),'invalid');
  const proxy=new Proxy(new Uint8Array([1]),{});opaque(decode(proxy),'invalid');
  opaque(decode(new Uint8Array(new SharedArrayBuffer(1))),'invalid');
});

test('stream, frame, event, accumulated text and JSON depth have independent bounds',()=>{
  opaque(decode(Buffer.alloc(1024*1024+1,58)),'overflow');
  opaque(decode(Buffer.from(':'.repeat(128*1024+1))),'overflow');
  const long1=frame([choice({content:'a'.repeat(40000)})]),long2=frame([choice({content:'b'.repeat(30000)})]);
  opaque(decode(sse([chunks()[0],long1,long2],false)),'overflow');
  const repeated=Array.from({length:4096},()=>({...identity,choices:[choice({})],usage:null}));
  opaque(decode(sse([chunks()[0],...repeated],false)),'overflow');
  const deep='data: {"nested":'+'['.repeat(65)+'0'+']'.repeat(65)+'}\r\n\r\n';
  opaque(decode(Buffer.from(deep)),'overflow');
});
