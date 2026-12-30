import assert from 'node:assert/strict';
import {test} from 'node:test';
import {observeSendAcknowledgement} from './response.ts';

const text='Synthetic λ message 😀\nSecond line';
const want={chatType:'private',chatId:'4503599627370495',topicMode:'none',topicId:null,text};
const message={message_id:2147483647,date:1790000000,chat:{id:4503599627370495,type:'private',first_name:'Fixture'},
  from:{id:4000000000012,is_bot:true,first_name:'Synthetic bot'},text,entities:[],link_preview_options:{is_disabled:true}};
const bytes=(value:unknown)=>Buffer.from(JSON.stringify(value),'utf8');
const result=(value:unknown,expected:unknown=want)=>observeSendAcknowledgement(expected,bytes(value));
const success=(value:unknown=message)=>({ok:true,result:value});
const unknown={kind:'unknown'};
const group={...want,chatType:'group',chatId:'-4503599627370495'};
const forum={...want,chatType:'supergroup',chatId:'-1234567890123',topicMode:'forum_topic',topicId:'2147483647'};
const inForum={...message,chat:{id:-1234567890123,type:'supergroup',title:'Synthetic forum',is_forum:true},message_thread_id:2147483647,is_topic_message:true};

test('independently shaped literal private, group, supergroup and exact explicit forum acknowledgements project only provider message ID',()=>{
  const observed=result(success());assert.deepEqual(observed,{kind:'observed',messageId:'2147483647'});assert.ok(Object.isFrozen(observed));
  assert.deepEqual(result(success({...message,message_id:1,chat:{id:-4503599627370495,type:'group'}}),group),{kind:'observed',messageId:'1'});
  assert.deepEqual(result(success({...message,message_id:2,chat:{id:-1234567890123,type:'supergroup'}}),
    {...forum,topicMode:'none',topicId:null}),{kind:'observed',messageId:'2'});
  assert.deepEqual(result(success(inForum),forum),{kind:'observed',messageId:'2147483647'});
  assert.deepEqual(result(success({...message,message_id:43})),{kind:'observed',messageId:'43'});
  assert.deepEqual(result(success({message_id:44,date:1790000000,chat:{id:4503599627370495,type:'private'},text})),{kind:'observed',messageId:'44'});
  assert.ok(!JSON.stringify(observed).includes('Synthetic'));
});

test('wrong chat/type/sign/topic/flags/text and unusable or malformed positive message ID never acknowledge',()=>{
  for(const bad of [
    {...message,message_id:0},{...message,message_id:-1},{...message,message_id:2147483648},
    {...message,message_id:'1'},{...message,message_id:1.5},{...message,message_id:undefined},
    {...message,date:0},{...message,date:-1},{...message,date:'1790000000'},
    {...message,text:'different'},{...message,text:text+' '},{...message,text:undefined},
    {...message,chat:{id:4503599627370494,type:'private'}},{...message,chat:{id:-4503599627370495,type:'private'}},
    {...message,chat:{id:'4503599627370495',type:'private'}},{...message,chat:{id:4503599627370495,type:'group'}},
    {...message,message_thread_id:2,is_topic_message:true},{...message,chat:{...message.chat,is_forum:true}},
    {...message,chat:{...message.chat,is_forum:false}},
  ])assert.deepEqual(result(success(bad)),unknown);
  for(const bad of [
    {...inForum,message_thread_id:2147483646},{...inForum,message_thread_id:1},{...inForum,message_thread_id:'2147483647'},
    {...inForum,message_thread_id:undefined},{...inForum,is_topic_message:false},{...inForum,is_topic_message:undefined},
    {...inForum,chat:{...inForum.chat,is_forum:undefined}},{...inForum,chat:{...inForum.chat,type:'group'}},
    {...inForum,chat:{...inForum.chat,id:-1234567890124}},
  ])assert.deepEqual(result(success(bad),forum),unknown);
  assert.deepEqual(result(success({...inForum,message_thread_id:undefined,is_topic_message:undefined}),{...forum,topicMode:'none',topicId:null}),unknown);
});

test('unexpected business, guest, paid, ephemeral, media, forward, reply, entity and preview variants remain unknown',()=>{
  for(const fields of [
    {business_connection_id:'fixture'},{guest_query_id:'fixture'},{sender_chat:message.chat},{receiver_user:message.from},
    {ephemeral_message_id:2},{paid_star_count:1},{is_paid_post:true},{direct_messages_topic:{topic_id:4}},
    {forward_origin:{}},{reply_to_message:{}},{rich_message:{}},{photo:[]},{document:{}},{caption:text},
    {entities:[{type:'mention',offset:0,length:1}]},{link_preview_options:{is_disabled:false}},
    {link_preview_options:{is_disabled:true,url:'https://example.test'}},{from:{...message.from,is_bot:false}},
    {from:{...message.from,id:0}},{from:{...message.from,first_name:''}},
    {from:{...message.from,username:'x'.repeat(513)}},
    {chat:{...message.chat,is_direct_messages:true}},{chat:{...message.chat,title:'x'.repeat(513)}},
    {chat:{...message.chat,username:'synthetic\u0000'}},{new_field:'fixture'},
  ])assert.deepEqual(result(success({...message,...fields})),unknown);
});

test('documented provider rejection remains opaque; migration and rate limit never produce routing/retry instructions',()=>{
  for(const error of [
    {ok:false,error_code:400,description:'SYNTHETIC_PROVIDER_CANARY',parameters:{migrate_to_chat_id:-4503599627370495}},
    {ok:false,error_code:429,description:'SYNTHETIC_LIMIT',parameters:{retry_after:42}},
    {ok:false,error_code:503},
  ]){
    const observed=result(error);assert.deepEqual(observed,{kind:'provider_rejected'});assert.ok(Object.isFrozen(observed));
  }
  for(const error of [
    {ok:false,error_code:0},{ok:false,error_code:'400'},{ok:false,description:'missing code'},
    {ok:false,error_code:429,parameters:{retry_after:-1}},{ok:false,error_code:400,parameters:{migrate_to_chat_id:5}},
    {ok:false,error_code:400,result:message},{ok:false,error_code:400,description:'x'.repeat(4097)},
    {ok:'true',result:message},{ok:true,result:message,error_code:400},{ok:true,result:true},{ok:true,parameters:{}},
  ])assert.deepEqual(result(error),unknown);
});

test('strict duplicate escaped JSON keys, integer lexemes, fatal UTF8, nesting and byte/node bounds fail opaque',()=>{
  const source=JSON.stringify(success());
  for(const raw of [
    source.replace('"ok":true','"ok":true,"ok":true'),
    source.replace('"id":4503599627370495','"id":4503599627370495,"\\u0069d":4503599627370495'),
    source.replace('"message_id":2147483647','"message_id":2147483647,"message_id":2147483647'),
    source.replace('"message_id":2147483647','"message_id":2147483647.0'),
    source.replace('"message_id":2147483647','"message_id":2147483647e0'),
    source.replace('"id":4503599627370495','"id":4503599627370495.0'),
    source.replace('"date":1790000000','"date":-0'),
    source.replace('Synthetic λ message 😀','\\ud800'),
    '\ufeff'+source,source+'{}',source.slice(0,-1),
    '{"a":'+'['.repeat(33)+'0'+']'.repeat(33)+'}',
    '{"a":['+Array(2050).fill('1').join(',')+']}',
  ])assert.deepEqual(observeSendAcknowledgement(want,Buffer.from(raw)),unknown);
  assert.deepEqual(observeSendAcknowledgement(want,Buffer.from([0xff])),unknown);
  assert.deepEqual(observeSendAcknowledgement(want,Buffer.alloc(65537,32)),unknown);
  assert.deepEqual(observeSendAcknowledgement(want,new Uint8Array(new SharedArrayBuffer(5))),unknown);
  assert.deepEqual(observeSendAcknowledgement(want,new Proxy(bytes(success()),{})),unknown);
});

test('malformed expected target/proxy/accessor never invokes traps or treats parser as grant',()=>{
  let traps=0;
  const proxy=new Proxy(want,{get(){traps++;throw Error('synthetic trap');},ownKeys(){traps++;throw Error('synthetic trap');}});
  const getter={...want,get chatId(){traps++;return want.chatId;}};
  for(const bad of [proxy,getter,null,{...want,chatId:'001'},{...want,chatId:'4503599627370496'},
    {...want,chatId:1},{...want,topicMode:'forum_topic',topicId:'2'},{...want,topicId:'2'},
    {...forum,topicId:'1'},{...want,route:'not authority'},{...want,text:'\ud800'}])assert.deepEqual(result(success(),bad),unknown);
  assert.equal(traps,0);
});
