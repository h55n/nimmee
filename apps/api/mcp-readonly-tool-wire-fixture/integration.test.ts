import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createServer,type ServerResponse} from 'node:http';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import type {CurrentToolBinding,ToolScope} from '../../../packages/connectors/mcp-tool-boundary/index.ts';
import {createReadOnlyWireFixture,type Enrollment} from './client.ts';

const scope:ToolScope={workspaceId:'fixture-w',memberId:'fixture-m',agentId:'fixture-a',hostId:'fixture-h',serverId:'fixture-s',grantRevision:1,manifestRevision:1};
const name='synthetic.lookup',transportId='fixture-loopback',serverName='synthetic-peer',serverVersion='1.0.0';
const input={type:'object',additionalProperties:false,properties:{query:{type:'string',minLength:1,maxLength:8}},required:['query']};
const output={type:'object',additionalProperties:false,properties:{count:{type:'integer',minimum:0}},required:['count']};
const args={query:'Hi 🌱'};
const bytes=(value:unknown)=>Buffer.from(JSON.stringify(value),'utf8');
const raw=bytes({name,arguments:args});
const initRequest={jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'nimmee-fixture',version:'1.0.0'}}};
const readyRequest={jsonrpc:'2.0',method:'notifications/initialized'};
const listRequest={jsonrpc:'2.0',id:2,method:'tools/list',params:{}};
const callRequest={jsonrpc:'2.0',id:3,method:'tools/call',params:{name,arguments:args}};
const expected=[initRequest,readyRequest,listRequest,callRequest];
const methods=expected.map(row=>row.method);
const init={jsonrpc:'2.0',id:1,result:{protocolVersion:'2025-11-25',capabilities:{tools:{listChanged:false}},serverInfo:{name:serverName,version:serverVersion}}};
const list={jsonrpc:'2.0',id:2,result:{tools:[{name,inputSchema:input,outputSchema:output}]}};
const success={jsonrpc:'2.0',id:3,result:{content:[{type:'text',text:'synthetic compatibility only'}],structuredContent:{count:2}}};
type Fault='none'|'wrong-init-id'|'wrong-version'|'wrong-server'|'unsupported-capability'|'notify-status'|'notify-body'|'wrong-tool'|'wrong-input-schema'|'wrong-output-schema'|'page'|'duplicate-list'|'wrong-call-id'|'wrong-jsonrpc'|'rpc-error'|'both'|'batch'|'invalid-json'|'invalid-utf8'|'unsupported-content'|'invalid-structured'|'tool-error'|'oversize'|'socket-loss'|'redirect'|'sse'|'session-header'|'encoding'|'duplicate-media'|'declared-trailer'|'undeclared-trailer'|'header-overflow';
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};}
async function startPeer(fault:Fault='none',beforeReply?:(method:string)=>void|Promise<void>,fragmented=false){
  const session=randomBytes(32).toString('hex'),seen:string[]=[],errors:string[]=[];let port=0;
  async function send(res:ServerResponse,data:unknown){
    const buf=bytes(data);res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});
    if(fragmented){for(let i=0;i<buf.length;i+=19){res.write(buf.subarray(i,i+19));await delay(1);}res.end();}
    else res.end(buf);
  }
  const server=createServer((req,res)=>{
    void (async()=>{
      assert.equal(req.method,'POST');assert.equal(req.url,'/mcp');assert.equal(req.headers.host,`127.0.0.1:${port}`);assert.equal(req.headers.origin,`http://127.0.0.1:${port}`);
      assert.equal(req.headers['x-nimmee-fixture-session']===session,true);assert.equal(req.headers.accept,'application/json, text/event-stream');
      assert.equal(req.headers['content-type'],'application/json; charset=utf-8');assert.equal(Object.hasOwn(req.headers,'authorization'),false);
      assert.equal(Object.hasOwn(req.headers,'cookie'),false);assert.equal(Object.hasOwn(req.headers,'mcp-session-id'),false);
      assert.equal(req.headers['mcp-protocol-version'],seen.length?'2025-11-25':undefined);
      const chunks:Buffer[]=[];let length=0;for await(const part of req){const chunk=part as Buffer;length+=chunk.length;assert.ok(length<=65536);chunks.push(chunk);}
      assert.ok(req.complete);const index=seen.length;assert.ok(index<expected.length);assert.equal(Buffer.concat(chunks).toString('utf8'),JSON.stringify(expected[index]));assert.equal(req.headers['content-length'],String(length));
      const method=methods[index];seen.push(method);await beforeReply?.(method);
      if(index===0){
        if(fault==='wrong-init-id')return send(res,{...init,id:9});
        if(fault==='wrong-version')return send(res,{...init,result:{...init.result,protocolVersion:'2026-07-28'}});
        if(fault==='wrong-server')return send(res,{...init,result:{...init.result,serverInfo:{name:'other-peer',version:serverVersion}}});
        if(fault==='unsupported-capability')return send(res,{...init,result:{...init.result,capabilities:{tools:{listChanged:true}}}});
        if(fault==='redirect'){res.writeHead(307,{Location:`http://127.0.0.1:${port}/mcp`});res.end();return;}
        if(fault==='sse'){res.writeHead(200,{'Content-Type':'text/event-stream'});res.end('event: message\n\n');return;}
        if(fault==='session-header'){res.writeHead(200,{'Content-Type':'application/json','Mcp-Session-Id':'synthetic-only'});res.end(bytes(init));return;}
        if(fault==='encoding'){res.writeHead(200,{'Content-Type':'application/json','Content-Encoding':''});res.end(bytes(init));return;}
        if(fault==='duplicate-media'){res.writeHead(200,['Content-Type','application/json','Content-Type','text/plain']);res.end(bytes(init));return;}
        return send(res,init);
      }
      if(index===1){if(fault==='notify-status'){res.writeHead(200);res.end();return;}res.writeHead(202);res.end(fault==='notify-body'?'unexpected':'');return;}
      if(index===2){
        if(fault==='wrong-tool')return send(res,{...list,result:{tools:[{name:'other-tool',inputSchema:input,outputSchema:output}]}});
        if(fault==='wrong-input-schema')return send(res,{...list,result:{tools:[{name,inputSchema:{...input,properties:{query:{type:'string',minLength:1,maxLength:80}}},outputSchema:output}]}});
        if(fault==='wrong-output-schema')return send(res,{...list,result:{tools:[{name,inputSchema:input,outputSchema:{...output,properties:{count:{type:'integer',minimum:1}}}}]}});
        if(fault==='page')return send(res,{...list,result:{...list.result,nextCursor:'synthetic-page'}});
        if(fault==='duplicate-list'){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(list).replace('"id":2','"id":2,"id":2'));return;}
        return send(res,list);
      }
      if(fault==='wrong-call-id')return send(res,{...success,id:2});
      if(fault==='wrong-jsonrpc')return send(res,{...success,jsonrpc:'1.0'});
      if(fault==='rpc-error')return send(res,{jsonrpc:'2.0',id:3,error:{code:-32000,message:'synthetic private error'}});
      if(fault==='both')return send(res,{...success,error:{code:-32000,message:'synthetic private error'}});
      if(fault==='batch')return send(res,[success]);
      if(fault==='invalid-json'){res.writeHead(200,{'Content-Type':'application/json'});res.end('{');return;}
      if(fault==='invalid-utf8'){res.writeHead(200,{'Content-Type':'application/json'});res.end(Buffer.from([0xc3,0x28]));return;}
      if(fault==='unsupported-content')return send(res,{...success,result:{...success.result,content:[{type:'resource_link',uri:'https://example.invalid/synthetic'}]}});
      if(fault==='invalid-structured')return send(res,{...success,result:{...success.result,structuredContent:{count:'bad'}}});
      if(fault==='tool-error')return send(res,{...success,result:{content:[{type:'text',text:'synthetic private error'}],isError:true}});
      if(fault==='oversize'){res.writeHead(200,{'Content-Type':'application/json','Content-Length':65537});res.end(Buffer.alloc(65537,65));return;}
      if(fault==='socket-loss'){const buf=bytes(success);res.writeHead(200,{'Content-Type':'application/json','Content-Length':buf.length+10,Connection:'close'});res.end(buf);return;}
      if(fault==='declared-trailer'||fault==='undeclared-trailer'){
        res.writeHead(200,{'Content-Type':'application/json','Transfer-Encoding':'chunked',...(fault==='declared-trailer'?{Trailer:'Mcp-Session-Id, Content-Encoding'}:{})});
        res.write(bytes(success));res.addTrailers({'Mcp-Session-Id':'unexpected-session','Content-Encoding':'gzip'});res.end();return;
      }
      if(fault==='header-overflow'){
        res.writeHead(200,{'Content-Type':'application/json',...Object.fromEntries(Array.from({length:30},(_,i)=>['X-Fixture-'+i,'a']))});res.end(bytes(success));return;
      }
      return send(res,success);
    })().catch(()=>{errors.push('Unexpected fixture request');res.destroy();});
  });
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});const address=server.address();assert.ok(address&&typeof address!=='string');port=address.port;
  return {port,session,seen,errors,close(){return new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeAllConnections();});}};
}
type Peer=Awaited<ReturnType<typeof startPeer>>;
function enrollment(peer:Peer):Enrollment{return {port:peer.port,session:peer.session,serverName,serverVersion,scope,tool:name,transportId,inputSchema:bytes(input),outputSchema:bytes(output)};}
const original=():CurrentToolBinding=>({scope,tool:name,transportId,authorization:'read-only',inputSchema:bytes(input),outputSchema:bytes(output)});
const assertSeen=(peer:Peer,count:number)=>{assert.deepEqual(peer.errors,[]);assert.deepEqual(peer.seen,methods.slice(0,count));};
async function run(peer:Peer,binding=original(),s:unknown=scope,payload:unknown=raw,review=enrollment(peer)){
  return createReadOnlyWireFixture(review,()=>binding).execute(s,payload);
}

test('actual four-step legacy HTTP exchange, exact schema and one validated read-only result; no repeat',async()=>{
  const peer=await startPeer('none',undefined,true);
  try{
    const runner=createReadOnlyWireFixture(enrollment(peer),()=>original());
    const result=await runner.execute(scope,raw);assert.equal(result.status,'ok');
    if(result.status!=='ok')return assert.fail('Expected validated result');
    assert.equal(JSON.stringify(result.structuredContent),'{"count":2}');assert.ok(Object.isFrozen(result.structuredContent));assert.ok(!JSON.stringify(result).includes('compatibility'));
    assert.deepEqual(await runner.execute(scope,raw),{status:'denied'});assertSeen(peer,4);
  }finally{await peer.close();}
});
test('wrong tool, write/denied member/agent/grant, schema review and invalid args never enter HTTP',async()=>{
  const peer=await startPeer();
  try{
    for(const binding of [{...original(),authorization:'write' as const},{...original(),authorization:'denied' as const},{...original(),transportId:'other'},{...original(),scope:{...scope,grantRevision:2}},{...original(),inputSchema:Buffer.from(JSON.stringify(input)+' ')}]){
      assert.deepEqual(await run(peer,binding),{status:'denied'});
    }
    for(const s of [{...scope,memberId:'other'},{...scope,agentId:'other'},{...scope,workspaceId:'other'},{...scope,hostId:'other'},{...scope,serverId:'other'},{...scope,manifestRevision:2}])assert.deepEqual(await run(peer,original(),s),{status:'denied'});
    assert.deepEqual(await run(peer,original(),scope,bytes({name:'write.other',arguments:args})),{status:'denied'});
    assert.deepEqual(await run(peer,original(),scope,bytes({name,arguments:{query:'too-long-query'}})),{status:'invalid-arguments'});
    assert.deepEqual(await run(peer,original(),scope,Buffer.from('{"name":"synthetic.lookup","name":"synthetic.lookup","arguments":{}}')),{status:'invalid-request'});
    const unsupported=bytes({type:'object',additionalProperties:true});
    assert.deepEqual(await run(peer,{...original(),inputSchema:unsupported},scope,raw,{...enrollment(peer),inputSchema:unsupported}),{status:'unsupported-schema'});
    assertSeen(peer,0);
  }finally{await peer.close();}
});
test('wrong negotiated identity, unsupported HTTP/notification and discovery tool/schema block before call',async()=>{
  const faults:[Fault,number][]=[['wrong-init-id',1],['wrong-version',1],['wrong-server',1],['unsupported-capability',1],['redirect',1],['sse',1],['session-header',1],['encoding',1],['duplicate-media',1],['notify-status',2],['notify-body',2],['wrong-tool',3],['wrong-input-schema',3],['wrong-output-schema',3],['page',3],['duplicate-list',3]];
  for(const [fault,count] of faults){const peer=await startPeer(fault);try{assert.deepEqual(await run(peer),{status:'transport-failed'},fault);assertSeen(peer,count);}finally{await peer.close();}}
});
test('JSON-RPC and HTTP framing/transport faults, native rich/invalid output and tool error never expose data or retry',async()=>{
  const faults:[Fault,string][]=[['wrong-call-id','transport-failed'],['wrong-jsonrpc','transport-failed'],['rpc-error','transport-failed'],['both','transport-failed'],['batch','transport-failed'],['invalid-json','transport-failed'],['invalid-utf8','transport-failed'],['oversize','transport-failed'],['socket-loss','transport-failed'],['declared-trailer','transport-failed'],['undeclared-trailer','transport-failed'],['header-overflow','transport-failed'],['unsupported-content','unsupported-content'],['invalid-structured','invalid-structured-result'],['tool-error','tool-error']];
  for(const [fault,status] of faults){const peer=await startPeer(fault);try{assert.deepEqual(await run(peer),{status},fault);assertSeen(peer,4);}finally{await peer.close();}}
});
test('fresh authority checked during discovery and held call, late result discarded',async()=>{
  let binding:CurrentToolBinding|undefined=original();
  const discovery=await startPeer('none',method=>{if(method==='tools/list')binding={...original(),scope:{...scope,grantRevision:2}};});
  try{const result=await createReadOnlyWireFixture(enrollment(discovery),()=>binding).execute(scope,raw);assert.deepEqual(result,{status:'authority-stale'});assertSeen(discovery,3);}finally{await discovery.close();}
  binding=original();const started=deferred(),release=deferred();
  const held=await startPeer('none',async method=>{if(method==='tools/call'){started.resolve();await release.promise;}});
  try{
    const pending=createReadOnlyWireFixture(enrollment(held),()=>binding).execute(scope,raw);
    await Promise.race([started.promise,pending.then(()=>{throw Error('Call did not start');})]);binding=undefined;release.resolve();
    assert.deepEqual(await pending,{status:'authority-stale'});assertSeen(held,4);
  }finally{release.resolve();await held.close();}
});
test('native deadline aborts the actual held loopback request and never retries',async()=>{
  const started=deferred(),release=deferred();const peer=await startPeer('none',async method=>{if(method==='tools/call'){started.resolve();await release.promise;}});
  try{
    const runner=createReadOnlyWireFixture(enrollment(peer),()=>original(),1500);
    const pending=runner.execute(scope,raw);await Promise.race([started.promise,pending.then(()=>{throw Error('Call did not start');})]);
    assert.deepEqual(await pending,{status:'transport-timeout'});release.resolve();assert.deepEqual(await runner.execute(scope,raw),{status:'denied'});assertSeen(peer,4);
  }finally{release.resolve();await peer.close();}
});

test('native-invalid current scope after discovery never reaches tools call or invokes getters',async()=>{
  let changed=false,reads=0;
  const peer=await startPeer('none',method=>{if(method==='tools/list')changed=true;});
  try{
    const invalid={...scope,get memberId(){reads++;return scope.memberId;}};
    const runner=createReadOnlyWireFixture(enrollment(peer),()=>changed?{...original(),scope:invalid}:original());
    assert.deepEqual(await runner.execute(scope,raw),{status:'authority-stale'});
    assertSeen(peer,3);assert.equal(reads,0);
  }finally{await peer.close();}
});
