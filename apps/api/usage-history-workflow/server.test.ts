import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {connect} from 'node:net';
import {randomBytes} from 'node:crypto';
import {startUsageHistoryWorkflow} from './server.ts';
const token=()=>randomBytes(32).toString('hex');
const start='2027-02-01',end='2027-02-03';
const usagePath='/fixture/usage?start='+start+'&end='+end;
const report=()=>({start,end,asOf:start,realized:[{provider:'Synthetic',count:'1',included:'9007199254740993',prepaid:'1',risk:'2',reported:'9007199254740996'}],reservations:[{provider:'Synthetic',state:'unknown',count:'1',included:'3',prepaid:'7',maximum:'10'}],wallet:{balance:'10',held:'7',available:'3'},allowances:[
  {kind:'week',starts:'2027-02-01 00:00:00+00',ends:'2027-02-08 00:00:00+00',included_limit:'100',included_used:'1',included_held:'3',prepaid_limit:'0',prepaid_used:'0',prepaid_held:'0'},
  {kind:'month',starts:'2027-02-01 00:00:00+00',ends:'2027-03-01 00:00:00+00',included_limit:'100',included_used:'1',included_held:'3',prepaid_limit:'10',prepaid_used:'0',prepaid_held:'7'}],
  realizedTotal:{count:'1',included:'9007199254740993',prepaid:'1',risk:'2',reported:'9007199254740996'},heldTotal:{count:'0',included:'0',prepaid:'0',maximum:'0'},unknownTotal:{count:'1',included:'3',prepaid:'7',maximum:'10'}});
const originalRun='12345678-1234-1234-1234-123456789abc';
const historyAllowedHeaders=new Set(['host','origin','x-nimmee-fixture-session','content-type','content-length','transfer-encoding','connection','accept','accept-language','accept-encoding','user-agent','sec-fetch-mode']);
const history=()=>({rows:[{run:originalRun,status:'reconciling',due:'2027-02-01T00:00:00.000000Z'}],next:null});
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r});return {promise,resolve};}
async function peer(action:(req:IncomingMessage,res:ServerResponse)=>void|Promise<void>){
  const server=createServer((req,res)=>{void Promise.resolve(action(req,res)).catch(()=>res.destroy());});
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const address=server.address();assert.ok(address&&typeof address!=='string');
  return {url:'http://127.0.0.1:'+address.port,close(){return new Promise<void>((resolve,reject)=>{server.close(e=>e?reject(e):resolve());server.closeAllConnections();});}};
}
function write(res:ServerResponse,value:unknown){const body=JSON.stringify(value);res.writeHead(200,{'content-type':'application/json; charset=utf-8','content-length':Buffer.byteLength(body)});res.end(body);}
async function raw(url:string,path:string,headers:string,body=''){const u=new URL(url);return new Promise<string>((resolve,reject)=>{const socket=connect(Number(u.port),'127.0.0.1');let out='';socket.setTimeout(4000);socket.on('connect',()=>socket.write('GET '+path+' HTTP/1.1\r\nHost: '+u.host+'\r\nConnection: close\r\n'+headers+'\r\n'+body));socket.on('data',chunk=>{out+=chunk.toString();});socket.on('end',()=>resolve(out));socket.on('error',reject);socket.on('timeout',()=>{socket.destroy();reject(Error('raw request deadline'));});});}
async function setup(){
  const uToken=token(),hToken=token();let usageReads=0,historyReads=0,historyRejected=0;let usageValue:unknown=report(),historyValue:unknown=history();
  let grant={generation:'one',canReadUsage:true,canReadHistory:true};
  let gate:undefined|{entered:ReturnType<typeof deferred>,release:ReturnType<typeof deferred>};
  const u=await peer(async(req,res)=>{assert.equal(req.method,'GET');assert.equal(req.url,'/report?start='+start+'&end='+end);assert.equal(req.headers.cookie,'fixture_session='+uToken);usageReads++;if(gate){const held=gate;gate=undefined;held.entered.resolve();await held.release.promise;}write(res,usageValue);});
  const h=await peer(async(req,res)=>{assert.equal(req.method,'POST');assert.equal(req.url,'/fixture/history');assert.equal(req.headers['x-nimmee-fixture-session'],hToken);if(req.rawHeaders.length>48||Object.keys(req.headersDistinct).some(h=>!historyAllowedHeaders.has(h))||req.headers['content-type']!=='application/json; charset=utf-8'){historyRejected++;req.resume();res.writeHead(400);res.end();return;}const parts=[];for await(const chunk of req)parts.push(chunk);assert.deepEqual(JSON.parse(Buffer.concat(parts).toString()),{cursor:null,limit:20});historyReads++;write(res,historyValue);});
  const host=await startUsageHistoryWorkflow({usage:{url:u.url,token:uToken},history:{url:h.url,session:hToken},authority:()=>grant});
  return {host,counts:()=>[usageReads,historyReads],historyRejected:()=>historyRejected,setUsage(v:unknown){usageValue=v;},setHistory(v:unknown){historyValue=v;},setGrant(v:typeof grant){grant=v;},hold(){return gate={entered:deferred(),release:deferred()};},async close(){await host.close();await Promise.all([u.close(),h.close()]);}};
}
function read(host:{url:string,session:string},path:string,opts:RequestInit={}){return fetch(host.url+path,{...opts,headers:{cookie:'fixture_session='+host.session,...opts.headers}});}
test('native loopback facade keeps usage and history separate, strips identity and cursor, does not issue other routes',async t=>{
  const f=await setup();t.after(()=>f.close());
  const a=await read(f.host,usagePath);assert.equal(a.status,200);assert.deepEqual(await a.json(),report());
  const b=await read(f.host,'/fixture/history');assert.equal(b.status,200);assert.deepEqual(await b.json(),{rows:[{due:history().rows[0].due,status:'reconciling'}],more:false});
  assert.deepEqual(f.counts(),[1,1]);
  for(const path of ['/fixture/history?cursor=raw','/fixture/history?run='+originalRun,'/fixture/usage?start='+start+'&end='+end+'&owner=other','/fixture/admit'])assert.equal((await read(f.host,path)).status,404);
  assert.equal((await read(f.host,'/fixture/history',{method:'POST'})).status,403);
  assert.deepEqual(f.counts(),[1,1]);
});
test('bad raw framing and sibling credentials never reach either native peer',async t=>{
  const f=await setup(),sibling=await setup();t.after(()=>Promise.all([f.close(),sibling.close()]));
  const h='Cookie: fixture_session='+f.host.session+'\r\n';
  for(const [extra,body] of [['Content-Length: 1\r\n','x'],['Transfer-Encoding: chunked\r\n','0\r\n\r\n'],['Content-Encoding: gzip\r\n',''],['Trailer: X-Test\r\n',''],['Cookie: fixture_session='+f.host.session+'\r\n',''],['Origin: '+sibling.host.url+'\r\n','']]){
    const r=await raw(f.host.url,'/fixture/history',h+extra,body);assert.match(r,/^HTTP\/1\.1 (400|403) /u);
  }
  assert.equal((await read({...f.host,session:sibling.host.session},usagePath)).status,403);
  assert.deepEqual(f.counts(),[0,0]);assert.deepEqual(sibling.counts(),[0,0]);
});
test('held upstream response suppressed after generation or capability changes, manual reread only',async t=>{
  const f=await setup();t.after(()=>f.close());const gate=f.hold();const pending=read(f.host,usagePath);
  await gate.entered.promise;f.setGrant({generation:'one',canReadUsage:false,canReadHistory:true});gate.release.resolve();
  assert.equal((await pending).status,403);assert.equal((await read(f.host,usagePath)).status,403);
  assert.deepEqual(f.counts(),[1,0]);assert.equal((await read(f.host,'/fixture/history')).status,200);
  f.setGrant({generation:'one',canReadUsage:true,canReadHistory:true});assert.equal((await read(f.host,usagePath)).status,200);assert.deepEqual(f.counts(),[2,1]);
});
test('malformed native report and history are opaque and never cross route',async t=>{
  const f=await setup();t.after(()=>f.close());f.setUsage({...report(),workspaceId:'private'});assert.equal((await read(f.host,usagePath)).status,403);
  f.setUsage({...report(),realizedTotal:{...report().realizedTotal,reported:'0'}});assert.equal((await read(f.host,usagePath)).status,403);
  f.setHistory({rows:[{...history().rows[0],private:'hidden'}],next:null});assert.equal((await read(f.host,'/fixture/history')).status,403);
  f.setHistory({rows:[{...history().rows[0],due:'2027-02-30T00:00:00.000000Z'}],next:null});assert.equal((await read(f.host,'/fixture/history')).status,403);
  assert.deepEqual(f.counts(),[2,2]);
});
test('reject arbitrary upstream targets before creating host',async()=>{
  await assert.rejects(startUsageHistoryWorkflow({usage:{url:'http://example.invalid',token:token()},history:{url:'http://127.0.0.1:2',session:token()},authority:()=>undefined}));
});

test('trusted authority callback closing host cannot trigger a native read',async t=>{let host:Awaited<ReturnType<typeof startUsageHistoryWorkflow>>|undefined;let reads=0;const u=await peer((_req,res)=>{reads++;write(res,report());}),h=await peer((_req,res)=>{reads++;write(res,history());});t.after(async()=>{await host?.close();await Promise.all([u.close(),h.close()]);});host=await startUsageHistoryWorkflow({usage:{url:u.url,token:token()},history:{url:h.url,session:token()},authority:()=>{void host?.close();return {generation:'one',canReadUsage:true,canReadHistory:true};}});await assert.rejects(read(host,usagePath));assert.equal(reads,0);});

test('replacement generation retires enrolled session even if original generation is presented again',async t=>{const f=await setup();t.after(()=>f.close());const gate=f.hold(),pending=read(f.host,usagePath);await gate.entered.promise;f.setGrant({generation:'two',canReadUsage:true,canReadHistory:true});gate.release.resolve();assert.equal((await pending).status,403);assert.equal((await read(f.host,'/fixture/history')).status,403);f.setGrant({generation:'one',canReadUsage:true,canReadHistory:true});assert.equal((await read(f.host,usagePath)).status,403);assert.deepEqual(f.counts(),[1,0]);});

test('history rejects duplicate or ascending native occurrence times before projection',async t=>{
  const f=await setup();t.after(()=>f.close());
  const first=history().rows[0],second={...first,run:'bbbbbbbb-0000-4000-8000-000000000101'};
  f.setHistory({rows:[first,second],next:null});assert.equal((await read(f.host,'/fixture/history')).status,403);
  f.setHistory({rows:[first,{...second,due:'2027-02-01T00:00:00.000001Z'}],next:null});assert.equal((await read(f.host,'/fixture/history')).status,403);
  f.setHistory({rows:[{...second,due:'2027-02-01T00:00:00.000001Z'},first],next:null});const good=await read(f.host,'/fixture/history');assert.equal(good.status,200);assert.equal((await good.json()).rows.length,2);
});

test('history strict native request allowlist accepts one actual projected POST without cache-mode headers',async t=>{
  const f=await setup();t.after(()=>f.close());
  const response=await read(f.host,'/fixture/history');
  assert.equal(f.historyRejected(),0,'Native strict header gate rejected the facade POST');
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await response.json(),{rows:[{due:history().rows[0].due,status:'reconciling'}],more:false});
  assert.deepEqual(f.counts(),[0,1]);
});
