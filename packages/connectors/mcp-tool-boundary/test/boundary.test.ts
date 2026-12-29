import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bytes, raw, args, harness, input, output, request, scope, success } from './fixture.ts';

test('validated actual transport gets exact immutable scoped arguments and only structured data is returned',async()=>{
  const {executeMcpTool}=await import('../index.ts');
  const h=harness();
  const result=await executeMcpTool(scope,request,h.deps);
  assert.equal(result.status,'ok');
  if(result.status!=='ok')return assert.fail();
  assert.equal(JSON.stringify(result.structuredContent),JSON.stringify({count:2,result:'expected'}));
  assert.ok(!JSON.stringify(result).includes('compatibility'));
  assert.equal(h.dispatches,1);
  assert.equal(h.resolves,4);
  assert.equal(h.invocation?.tool,'lookup.read');
  assert.equal(h.invocation?.transportId,'trusted1');
  assert.deepEqual(h.invocation?.scope,scope);
  assert.equal(JSON.stringify(h.invocation?.arguments),JSON.stringify(args));
  assert.equal(h.invocation?.inputSchemaDigest.length,64);
  assert.equal(h.invocation?.outputSchemaDigest.length,64);
  assert.ok(Object.isFrozen(h.invocation?.arguments));
  assert.ok(Object.isFrozen(h.invocation?.arguments.options));
  assert.ok(Object.isFrozen(result.structuredContent));
});

test('closed schema validation does not silently accept unknown properties, missing fields or invalid nested values',async()=>{
  const {executeMcpTool}=await import('../index.ts');
  const h=harness();
  for(const malformed of [{...args,extra:true},{...args,query:''},{...args,query:'1234567'},{...args,limit:0},{...args,limit:5},
    {...args,limit:'2'},{...args,flags:[]},{...args,flags:[true,true,true]},{...args,flags:[1]},{...args,options:{}},
    {...args,options:{extra:1}},{query:'ok',limit:2,flags:[true]}]){
    assert.deepEqual(await executeMcpTool(scope,bytes({name:'lookup.read',arguments:malformed}),h.deps),{status:'invalid-arguments'});
  }
  const unicode=harness();
  unicode.selected={...unicode.selected!,inputSchema:bytes({type:'object',additionalProperties:false,properties:{word:{type:'string',minLength:1,maxLength:1}},required:['word']})};
  assert.equal((await executeMcpTool(scope,bytes({name:'lookup.read',arguments:{word:'🌱'}}),unicode.deps)).status,'ok');
  assert.equal((await executeMcpTool(scope,bytes({name:'lookup.read',arguments:{word:'🌱🌱'}}),unicode.deps)).status,'invalid-arguments');
  assert.equal(h.dispatches,0);
});

test('raw request rejects duplicate decoded keys, malformed UTF-8, unsafe keys, unknown fields and unsupported numeric lexemes',async()=>{
  const {executeMcpTool}=await import('../index.ts');
  const h=harness();
  const invalid=['{"name":"lookup.read","name":"lookup.read","arguments":{}}',
    '{"name":"lookup.read","arguments":{"a":1,"\\u0061":2}}',
    '{"name":"lookup.read","arguments":{},}', '{"name":"lookup.read","arguments":{}}oops',
    '{"name":"lookup.read","arguments":{},"schema":{}}','{"name":"lookup.read","arguments":[]}',
    '{"name":"lookup.read","arguments":{"x":01}}'];
  for(const value of invalid)assert.deepEqual(await executeMcpTool(scope,raw(value),h.deps),{status:'invalid-request'});
  const unsupported=['{"name":"lookup.read","arguments":{"__proto__":{}}}',
    '{"name":"lookup.read","arguments":{"constructor":1}}','{"name":"lookup.read","arguments":{"x":1.0}}',
    '{"name":"lookup.read","arguments":{"x":1e0}}','{"name":"lookup.read","arguments":{"x":-0}}',
    '{"name":"lookup.read","arguments":{"x":9007199254740992}}','{"name":"lookup.read","arguments":{"x":"\\ud800"}}',
    '{"name":"lookup.read","arguments":{"x":"\\u0000"}}'];
  for(const value of unsupported)assert.deepEqual(await executeMcpTool(scope,raw(value),h.deps),{status:'unsupported-request'});
  assert.deepEqual(await executeMcpTool(scope,Uint8Array.of(0xff),h.deps),{status:'invalid-request'});
  assert.deepEqual(await executeMcpTool(scope,Uint8Array.of(0xef,0xbb,0xbf,0x7b,0x7d),h.deps),{status:'invalid-request'});
  assert.equal(h.dispatches,0);
  assert.equal(h.resolves,0);
});

test('byte, nesting, node, member, item and individual string limits reject before dispatch',async()=>{
  const {executeMcpTool}=await import('../index.ts');
  const {LIMITS}=await import('../json.ts');
  const h=harness();
  const excessive=[
    new Uint8Array(LIMITS.requestBytes+1),
    raw('{"name":"lookup.read","arguments":{"nested":'+ '['.repeat(14)+'null'+']'.repeat(14)+'}}'),
    bytes({name:'lookup.read',arguments:{list:Array.from({length:129},()=>null)}}),
    bytes({name:'lookup.read',arguments:Object.fromEntries(Array.from({length:65},(_,i)=>['property'+i,i]))}),
    bytes({name:'lookup.read',arguments:{x:'x'.repeat(LIMITS.stringBytes+1)}}),
    bytes({name:'lookup.read',arguments:{['x'.repeat(LIMITS.keyBytes+1)]:0}}),
    bytes({name:'lookup.read',arguments:{x:Array.from({length:12},()=>Array.from({length:128},()=>0))}}),
  ];
  for(const value of excessive)assert.deepEqual(await executeMcpTool(scope,value,h.deps),{status:'request-too-large'});
  assert.equal(h.dispatches,0);assert.equal(h.resolves,0);
});

test('unsupported schemas and dialects fail closed before transport; exact explicit supported dialect accepted',async()=>{
  const {executeMcpTool}=await import('../index.ts');
  const unsupported=[
    {...input,additionalProperties:true},{type:'object'},{...input,$schema:'http://json-schema.org/draft-07/schema#'},
    {...input,$ref:'https://example.test/schema'},{...input,oneOf:[input]},
    {...input,properties:{...input.properties,query:{type:'string',pattern:'.*'}}},
    {...input,properties:{...input.properties,query:{type:'string',format:'email'}}},
    {...input,properties:{...input.properties,query:{type:'string',enum:['yes']}}},
    {...input,properties:{...input.properties,limit:{type:'number'}}},
    {...input,properties:{...input.properties,query:{type:['string','null']}}},
    {...input,properties:{...input.properties,flags:{type:'array',items:true}}},
    {...input,properties:{...input.properties,x:{type:'string',minLength:2,maxLength:1}}},
    {...input,required:['missing']},{...input,required:['query','query']},true,
  ];
  for(const value of unsupported){
    const h=harness();h.selected={...h.selected!,inputSchema:bytes(value)};
    assert.deepEqual(await executeMcpTool(scope,request,h.deps),{status:'unsupported-schema'});
    assert.equal(h.dispatches,0);
  }
  const badOutput=harness();badOutput.selected={...badOutput.selected!,outputSchema:bytes({...output,additionalProperties:{type:'string'}})};
  assert.deepEqual(await executeMcpTool(scope,request,badOutput.deps),{status:'unsupported-schema'});
  assert.equal(badOutput.dispatches,0);
  const over=harness();over.selected={...over.selected!,inputSchema:new Uint8Array(16385)};
  assert.deepEqual(await executeMcpTool(scope,request,over.deps),{status:'unsupported-schema'});
  assert.equal(over.dispatches,0);
  const malformed=harness();malformed.selected={...malformed.selected!,inputSchema:raw('{"type":"object","type":"object","additionalProperties":false}')};
  assert.deepEqual(await executeMcpTool(scope,request,malformed.deps),{status:'unsupported-schema'});
  const good=harness();good.selected={...good.selected!,inputSchema:bytes({...input,$schema:'https://json-schema.org/draft/2020-12/schema',description:'declared'})};
  assert.equal((await executeMcpTool(scope,request,good.deps)).status,'ok');
});

test('read-only current authority exact identities and revisions; no work on denied or mismatched binding',async()=>{
  const {executeMcpTool}=await import('../index.ts');
  for(const changed of [{...scope,workspaceId:'w2'},{...scope,memberId:'m2'},{...scope,agentId:'a2'},{...scope,hostId:'h2'},
    {...scope,serverId:'s2'},{...scope,grantRevision:2},{...scope,manifestRevision:2}]){
    const h=harness();
    assert.deepEqual(await executeMcpTool(changed,request,h.deps),{status:'denied'});
    assert.equal(h.dispatches,0);
  }
  for(const auth of ['write','denied'] as const){
    const h=harness();h.selected={...h.selected!,authorization:auth};
    assert.deepEqual(await executeMcpTool(scope,request,h.deps),{status:'denied'});assert.equal(h.dispatches,0);
  }
  const h=harness();h.selected={...h.selected!,tool:'different'};
  assert.deepEqual(await executeMcpTool(scope,request,h.deps),{status:'denied'});
  assert.equal(h.dispatches,0);
  const invalid=harness();
  assert.deepEqual(await executeMcpTool({...scope,grantRevision:0},request,invalid.deps),{status:'denied'});
  assert.deepEqual(await executeMcpTool({...scope,authority:true},request,invalid.deps),{status:'denied'});
  assert.equal(invalid.resolves,0);
});

test('recheck catches grant, manifest bytes without revision, and transport changes before dispatch',async()=>{
  const {executeMcpTool}=await import('../index.ts');
  const mutations=[
    (b:NonNullable<ReturnType<typeof harness>['selected']>)=>({...b,scope:{...scope,grantRevision:2}}),
    (b:NonNullable<ReturnType<typeof harness>['selected']>)=>({...b,inputSchema:bytes({...input,description:'changed'})}),
    (b:NonNullable<ReturnType<typeof harness>['selected']>)=>({...b,outputSchema:bytes({...output,description:'changed'})}),
    (b:NonNullable<ReturnType<typeof harness>['selected']>)=>({...b,transportId:'replacement'}),
  ];
  for(const mutate of mutations){
    const h=harness();h.onResolve((calls,b)=>calls===2&&b?mutate(b):b);
    assert.deepEqual(await executeMcpTool(scope,request,h.deps),{status:'authority-stale'});
    assert.equal(h.dispatches,0);
  }
});

test('post-dispatch revocation, changed schema, and final exposure fence discard results; no replay',async()=>{
  const {executeMcpTool}=await import('../index.ts');
  const revoked=harness();
  revoked.onTransport(async()=>{revoked.selected=undefined;return success;});
  assert.deepEqual(await executeMcpTool(scope,request,revoked.deps),{status:'authority-stale'});
  assert.equal(revoked.dispatches,1);
  assert.deepEqual(await executeMcpTool(scope,request,revoked.deps),{status:'denied'});
  assert.equal(revoked.dispatches,1);
  const changed=harness();changed.onTransport(async()=>{changed.selected={...changed.selected!,outputSchema:bytes({...output,description:'changed'})};return success;});
  assert.deepEqual(await executeMcpTool(scope,request,changed.deps),{status:'authority-stale'});
  assert.equal(changed.dispatches,1);
  const final=harness();final.onResolve((calls,b)=>calls===4?undefined:b);
  assert.deepEqual(await executeMcpTool(scope,request,final.deps),{status:'authority-stale'});
  assert.equal(final.dispatches,1);
});

test('response body caps, invalid structured output, rich blocks and error text never escape',async()=>{
  const {executeMcpTool}=await import('../index.ts');
  const validStructured={count:2,result:'expected'};
  const cases:[Uint8Array,string][]=[
    [new Uint8Array(65537),'response-too-large'],
    [raw('{"content":[],"structuredContent":{"count":1,"count":2,"result":"bad"}}'),'invalid-response'],
    [raw('{"content":[],"structuredContent":{"count":1.5,"result":"bad"}}'),'unsupported-response'],
    [bytes({content:[],structuredContent:{count:2,result:'way too long!'}}),'invalid-structured-result'],
    [bytes({content:[],structuredContent:{count:2,result:'ok',private:'extra'}}),'invalid-structured-result'],
    [bytes({content:[{type:'text',text:'private text'}]}),'invalid-structured-result'],
    [bytes({content:[],structuredContent:{count:'2',result:'ok'}}),'invalid-structured-result'],
    [bytes({content:[],structuredContent:{count:2,result:'ok'},_meta:{a:'value'}}),'invalid-response'],
    [bytes({content:[{type:'image',data:'AAAA',mimeType:'image/png'}],structuredContent:validStructured}),'unsupported-content'],
    [bytes({content:[{type:'audio',data:'AAAA',mimeType:'audio/wav'}],structuredContent:validStructured}),'unsupported-content'],
    [bytes({content:[{type:'resource_link',uri:'file:///never-read',name:'secret'}],structuredContent:validStructured}),'unsupported-content'],
    [bytes({content:[{type:'text',text:'never disclose',annotations:{audience:['user']}}],structuredContent:validStructured}),'unsupported-content'],
    [bytes({content:[{type:'text',text:'private failure details'}],isError:true}),'tool-error'],
  ];
  for(const [response,status] of cases){
    const h=harness();h.onTransport(async()=>response);
    assert.deepEqual(await executeMcpTool(scope,request,h.deps),{status});
    assert.equal(h.dispatches,1);
  }
});

test('single synthetic transport timeout requests abort, discards late response and does not retry', {timeout:2000},async()=>{
  const {executeMcpTool}=await import('../index.ts');
  const h=harness();
  let resolveLate:(v:Uint8Array)=>void=()=>assert.fail();
  let aborted=false;
  h.onTransport(async(_current,signal)=>new Promise<Uint8Array>(resolve=>{
    resolveLate=resolve;signal.addEventListener('abort',()=>{aborted=true;},{once:true});
  }));
  const result=await executeMcpTool(scope,request,{...h.deps,timeoutMs:15});
  assert.deepEqual(result,{status:'transport-timeout'});
  assert.equal(aborted,true);assert.equal(h.dispatches,1);
  resolveLate(success);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.dispatches,1);
  const failure=harness();failure.onTransport(async()=>{throw new Error('private server error');});
  assert.deepEqual(await executeMcpTool(scope,request,failure.deps),{status:'transport-failed'});
  assert.equal(failure.dispatches,1);
  const blocked=harness();
  blocked.onTransport(async()=>{
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);
    return success;
  });
  assert.deepEqual(await executeMcpTool(scope,request,{...blocked.deps,timeoutMs:5}),{status:'transport-timeout'});
  assert.equal(blocked.dispatches,1);
});
