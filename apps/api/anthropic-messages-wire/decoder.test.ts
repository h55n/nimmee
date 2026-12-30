import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createMessagesStream} from './decoder.ts';
const model='claude-synthetic',id='msg_synthetic';
const start=(usage:Record<string,unknown>={input_tokens:25,output_tokens:1})=>({type:'message_start',message:{id,type:'message',role:'assistant',model,content:[],stop_reason:null,stop_sequence:null,usage}});
const block=(index=0,text='')=>({type:'content_block_start',index,content_block:{type:'text',text}});
const delta=(index=0,text='Hello 😃')=>({type:'content_block_delta',index,delta:{type:'text_delta',text}});
const close=(index=0)=>({type:'content_block_stop',index});
const message=(reason:string|null='end_turn',usage:Record<string,unknown>={output_tokens:15})=>({type:'message_delta',delta:{stop_reason:reason,stop_sequence:null},usage});
const stop={type:'message_stop'},ping={type:'ping'};
const events=()=>[start(),block(),ping,delta(),close(),message(),stop];
type WireRow={type:string;[key:string]:unknown};
const frame=(row:WireRow)=>`event: ${row.type}\ndata: ${JSON.stringify(row)}\n\n`;
const wire=(rows:readonly WireRow[])=>Buffer.from(rows.map(frame).join(''));
function decode(rows:readonly WireRow[],cap=32){const d=createMessagesStream(model,id,cap);d.push(wire(rows));return d.finish();}
const success={kind:'completed',text:'Hello 😃',usage:{uncachedInputTokens:25,cacheReadInputTokens:null,cacheCreationInputTokens:null,totalInputTokens:null,outputTokens:15,totalTokens:null}};
test('fragmentation, explicit named event, pings, ordered blocks and honest unknown cache counts',()=>{
  for(const chunkSize of [1,2,3,7,29,4096]){const d=createMessagesStream(model,id,32),w=wire(events());for(let i=0;i<w.length;i+=chunkSize)assert.equal(d.push(w.subarray(i,i+chunkSize)),true);assert.deepEqual(d.finish(),success);assert.deepEqual(d.finish(),success);assert.equal(d.push(w),false);}
  const d=createMessagesStream(model,id,32);const lines=': synthetic heartbeat\r\n\r\n'+wire(events()).toString().replaceAll('\n','\r\n');assert.ok(d.push(Buffer.from(lines)));assert.deepEqual(d.finish(),success);
  const split=decode([start(),block(0,'A'),delta(0,'B'),close(0),block(1),delta(1,'C'),close(1),message(null,{output_tokens:10}),message('end_turn',{output_tokens:15}),stop]);assert.deepEqual(split,{...success,text:'ABC'});
});
test('provider input is uncached; observed cache counts and cumulative output are independently accounted',()=>{
  const result=decode([start({input_tokens:2,cache_read_input_tokens:100,cache_creation_input_tokens:9,output_tokens:1,cache_creation:{ephemeral_1h_input_tokens:4,ephemeral_5m_input_tokens:5}}),block(),delta(),close(),message(null,{output_tokens:5}),message('end_turn',{input_tokens:2,cache_read_input_tokens:100,cache_creation_input_tokens:9,output_tokens:15}),stop]);
  assert.deepEqual(result,{...success,usage:{uncachedInputTokens:2,cacheReadInputTokens:100,cacheCreationInputTokens:9,totalInputTokens:111,outputTokens:15,totalTokens:126}});
  const later=decode([start(),block(),delta(),close(),message('end_turn',{cache_read_input_tokens:0,cache_creation_input_tokens:0,output_tokens:15}),stop]);assert.equal(later.kind,'completed');assert.equal(later.usage.totalInputTokens,25);
  for(const u of [{input_tokens:26,output_tokens:15},{output_tokens:0},{output_tokens:33},{output_tokens:-1},{output_tokens:1.2},{output_tokens:15,extra:1},{output_tokens:15,server_tool_use:{web_search_requests:1}},{output_tokens:15,output_tokens_details:{thinking_tokens:1}}])assert.notEqual(decode([start(),block(),delta(),close(),message('end_turn',u),stop]).kind,'completed');
  assert.deepEqual(decode([start({input_tokens:1,cache_read_input_tokens:2,cache_creation_input_tokens:0,output_tokens:1}),block(),close(),message('end_turn',{cache_read_input_tokens:null,output_tokens:2}),stop]),{kind:'invalid'});
  assert.deepEqual(decode([start(),block(),close(),message(null,{output_tokens:9}),message('end_turn',{output_tokens:8}),stop]),{kind:'invalid'});
});
test('identity, sequencing, nontext, stop and terminal errors never expose provisional text or usage',()=>{
  const s=start();const cases:readonly (readonly WireRow[])[]=[
    [{...s,message:{...s.message,id:'msg_other'}},block(),close(),message(),stop],
    [{...s,message:{...s.message,model:'other'}},block(),close(),message(),stop],
    [{...s,message:{...s.message,role:'user'}},block(),close(),message(),stop],
    [start(),start(),block(),close(),message(),stop],[start(),block(1),close(1),message(),stop],
    [start(),block(),delta(1),close(),message(),stop],[start(),block(),close(1),message(),stop],
    [start(),block(),delta(),message(),stop],[start(),block(),close(),block(),close(),message(),stop],
    [start(),block(),close(),message(),message(),stop],[start(),block(),close(),message(),stop,stop],
    [start(),block(),close(),message(),stop,ping],
    [start(),{type:'content_block_start',index:0,content_block:{type:'tool_use',id:'synthetic'}},message(),stop],
    [start(),{type:'content_block_start',index:0,content_block:{type:'thinking',thinking:'synthetic'}},message(),stop],
    [start(),{type:'content_block_start',index:0,content_block:{type:'text',text:'',citations:[{}]}},message(),stop],
    [start(),block(),{type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:'{}'}},close(),message(),stop],
    [start(),block(),{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'synthetic',extra:true}},close(),message(),stop],
    [start(),block(),close(),message('tool_use'),stop],[start(),block(),close(),message('pause_turn'),stop],
    [start(),block(),close(),{...message('stop_sequence'),delta:{stop_reason:'stop_sequence',stop_sequence:'synthetic'}},stop],
  ];
  for(const rows of cases){const result=decode(rows);assert.notEqual(result.kind,'completed');assert.deepEqual(Object.keys(result),['kind']);}
  for(const reason of ['max_tokens','model_context_window_exceeded'])assert.deepEqual(decode([start(),block(),delta(),close(),message(reason),stop]),{kind:'incomplete'});
  const refusal={...message('refusal'),delta:{stop_reason:'refusal',stop_sequence:null,stop_details:{type:'refusal',category:null,explanation:'synthetic refusal'}}};
  assert.deepEqual(decode([start(),block(),delta(),close(),refusal,stop]),{kind:'refused'});
  assert.deepEqual(decode([start(),block(),delta(),{type:'error',error:{type:'overloaded_error',message:'synthetic private error'}}]),{kind:'failed'});
  assert.deepEqual(decode(events().slice(0,-1)),{kind:'interrupted'});
  const d=createMessagesStream(model,id,32);d.push(wire(events().slice(0,4)));assert.deepEqual(d.cancel(),{kind:'cancelled'});assert.deepEqual(d.finish(),{kind:'cancelled'});
});
test('strict SSE envelope and duplicate/canonical JSON, invalid UTF-8 and explicit limits',()=>{
  const bad=[
    frame(start()).replace('event: message_start','event: message_stop'),frame(start()).replace('event: message_start\n',''),
    frame(start()).replace('"input_tokens":25','"input_tokens":25,"input_tokens":25'),frame(start()).replace('"input_tokens":25','"input_tokens":25,"input_\\u0074okens":25'),
    frame(start()).replace('"input_tokens":25','"input_tokens":2.5e1'),frame(start()).replace('"output_tokens":1','"output_tokens":-0'),
    frame(start()).replace('event: message_start','event: message_start\nevent: message_start'),
    '\uFEFF'+frame(start()),frame(start()).replace('data: ','id: synthetic\ndata: '),
  ];
  for(const w of bad){const d=createMessagesStream(model,id,32);d.push(Buffer.from(w));assert.notEqual(d.finish().kind,'completed');assert.ok(['invalid','unsupported'].includes(d.finish().kind));}
  const d=createMessagesStream(model,id,32);d.push(Buffer.from([0xf0,0x9f]));assert.deepEqual(d.finish(),{kind:'invalid'});
  const oversized=createMessagesStream(model,id,32);assert.equal(oversized.push(Buffer.alloc(1024*1024+1)),false);assert.deepEqual(oversized.finish(),{kind:'overflow'});
  const longFrame=createMessagesStream(model,id,32);longFrame.push(Buffer.from(':'+ 'x'.repeat(128*1024)));assert.deepEqual(longFrame.finish(),{kind:'overflow'});
  assert.deepEqual(decode([start(),block(),delta(0,'x'.repeat(65536)),delta(0,'x'),close(),message(),stop]),{kind:'overflow'});
  const pings=createMessagesStream(model,id,32);pings.push(wire(Array.from({length:4097},()=>ping)));assert.deepEqual(pings.finish(),{kind:'overflow'});
  const partial=createMessagesStream(model,id,32);partial.push(wire(events()).subarray(0,-1));assert.deepEqual(partial.finish(),{kind:'interrupted'});
  const shared=createMessagesStream(model,id,32);assert.equal(shared.push(new Uint8Array(new SharedArrayBuffer(1))),false);assert.deepEqual(shared.finish(),{kind:'invalid'});
  for(const badId of ['', 'x', 'msg_synthetic\n'])assert.throws(()=>createMessagesStream(model,badId,32),TypeError);
});


test('known cache-write duration breakdown cannot drift or disappear at a later observation',()=>{
  const initial=start({input_tokens:2,cache_read_input_tokens:0,cache_creation_input_tokens:9,output_tokens:1,
    cache_creation:{ephemeral_1h_input_tokens:4,ephemeral_5m_input_tokens:5}});
  const same={output_tokens:15,cache_creation_input_tokens:9,cache_creation:{ephemeral_1h_input_tokens:4,ephemeral_5m_input_tokens:5}};
  for(const update of [{...same,cache_creation:{ephemeral_1h_input_tokens:9,ephemeral_5m_input_tokens:0}}, {...same,cache_creation:null}, {...same,cache_creation:{ephemeral_1h_input_tokens:3,ephemeral_5m_input_tokens:6}}]){
    assert.deepEqual(decode([initial,block(),delta(),close(),message('end_turn',update),stop]),{kind:'invalid'});
  }
  const accepted=decode([initial,block(),delta(),close(),message(null,{output_tokens:4}),message('end_turn',same),stop]);
  assert.equal(accepted.kind,'completed');assert.equal(accepted.usage.cacheCreationInputTokens,9);
  const absent=decode([initial,block(),delta(),close(),message('end_turn',{output_tokens:15}),stop]);
  assert.equal(absent.kind,'completed');assert.equal(absent.usage.cacheCreationInputTokens,9);
});
