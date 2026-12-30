import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {connect} from 'node:net';
import {randomBytes} from 'node:crypto';
import {startUsageExport} from './server.ts';
const token=()=>randomBytes(32).toString('hex');
const start='2027-02-01',end='2027-02-03';
const preview='/fixture/preview?start='+start+'&end='+end;
const download='/fixture/export?start='+start+'&end='+end;
const report=()=>({start,end,asOf:start,realized:[{provider:'Synthetic',count:'1',included:'9007199254740993',prepaid:'1',risk:'2',reported:'9007199254740996'}],reservations:[{provider:'Synthetic',state:'unknown',count:'1',included:'3',prepaid:'7',maximum:'10'}],wallet:{balance:'10',held:'7',available:'3'},allowances:[
  {kind:'week',starts:'2027-02-01 00:00:00+00',ends:'2027-02-08 00:00:00+00',included_limit:'100',included_used:'1',included_held:'3',prepaid_limit:'0',prepaid_used:'0',prepaid_held:'0'},
  {kind:'month',starts:'2027-02-01 00:00:00+00',ends:'2027-03-01 00:00:00+00',included_limit:'100',included_used:'1',included_held:'3',prepaid_limit:'10',prepaid_used:'0',prepaid_held:'7'}],
  realizedTotal:{count:'1',included:'9007199254740993',prepaid:'1',risk:'2',reported:'9007199254740996'},heldTotal:{count:'0',included:'0',prepaid:'0',maximum:'0'},unknownTotal:{count:'1',included:'3',prepaid:'7',maximum:'10'}});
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
  const uToken=token();let reads=0,value:unknown=report(),rawBody:undefined|string;let grant={generation:'one',canReadUsage:true};
  let gate:undefined|{entered:ReturnType<typeof deferred>,release:ReturnType<typeof deferred>};
  const u=await peer(async(req,res)=>{assert.equal(req.method,'GET');assert.equal(req.url,'/report?start='+start+'&end='+end);assert.equal(req.headers.cookie,'fixture_session='+uToken);assert.equal(req.headers['cache-control'],undefined);reads++;if(gate){const held=gate;gate=undefined;held.entered.resolve();await held.release.promise;}if(rawBody!==undefined){res.writeHead(200,{'content-type':'application/json; charset=utf-8','content-length':Buffer.byteLength(rawBody)});res.end(rawBody);}else write(res,value);});
  const host=await startUsageExport({usage:{url:u.url,token:uToken},authority:()=>grant});
  return {host,reads:()=>reads,setValue(v:unknown){value=v;},setBody(v:string|undefined){rawBody=v;},setGrant(v:typeof grant){grant=v;},hold(){return gate={entered:deferred(),release:deferred()};},async close(){await host.close();await u.close();}};
}
function read(host:{url:string,session:string},path:string,opts:RequestInit={}){return fetch(host.url+path,{...opts,headers:{cookie:'fixture_session='+host.session,...opts.headers}});}
test('preview reports only summary and explicit fresh CSV preserves exact money and all semantic records',async t=>{
 const f=await setup();t.after(()=>f.close());
 const p=await read(f.host,preview);assert.deepEqual(await p.json(),{start,end,asOf:start,rows:37});assert.equal(f.reads(),1);assert.equal(p.headers.has('content-disposition'),false);
 const d=await read(f.host,download);assert.equal(d.status,200);assert.equal(d.headers.get('content-type'),'text/csv; charset=utf-8');assert.equal(d.headers.get('content-disposition'),'attachment; filename="nimmee-usage.csv"');assert.equal(d.headers.get('cache-control'),'no-store');
 const bytes=await d.text(), lines=bytes.split('\r\n');assert.equal(lines[0],'record,provider,state,window_start,window_end,as_of,metric,unit,value');assert.equal(lines.length,39);assert.equal(lines.at(-1),'');
 assert.ok(lines.includes('realized,Synthetic,,2027-02-01,2027-02-03,2027-02-01,included,micro_usd,9007199254740993'));
 assert.ok(lines.includes('reservation,Synthetic,unknown,2027-02-01,2027-02-03,2027-02-01,maximum,micro_usd,10'));
 assert.ok(lines.includes('wallet,,,,,2027-02-01,available,micro_usd,3'));
 assert.ok(lines.includes('allowance,,month,2027-02-01 00:00:00+00,2027-03-01 00:00:00+00,2027-02-01,prepaid_held,micro_usd,7'));
 assert.equal(f.reads(),2);assert.ok(lines.slice(1,-1).every(line=>line.split(',').length===9&&line.split(',').every(cell=>!/^\s*[=+\-@]/u.test(cell))));
 const fresh=report();fresh.wallet={balance:'11',held:'7',available:'4'};f.setValue(fresh);assert.match(await (await read(f.host,download)).text(),/wallet,,,,,2027-02-01,available,micro_usd,4\r\n/u);assert.equal(f.reads(),3);
});
test('malformed request framing, cookie, path or range does not read native peer',async t=>{
 const f=await setup(),sibling=await setup();t.after(()=>Promise.all([f.close(),sibling.close()]));
 const h='Cookie: fixture_session='+f.host.session+'\r\n';
 for(const [extra,body] of [['Content-Length: 1\r\n','x'],['Transfer-Encoding: chunked\r\n','0\r\n\r\n'],['Content-Encoding: gzip\r\n',''],['Trailer: X-Test\r\n',''],['Cookie: fixture_session='+f.host.session+'\r\n',''],['Origin: '+sibling.host.url+'\r\n','']])assert.match(await raw(f.host.url,download,h+extra,body),/^HTTP\/1\.1 (400|403) /u);
 assert.equal((await read({...f.host,session:sibling.host.session},download)).status,403);
 assert.equal((await read(f.host,download,{method:'POST'})).status,403);
 assert.equal((await read(f.host,download+'&workspace=foreign')).status,404);
 assert.equal((await read(f.host,'/fixture/export?start=2027-02-30&end='+end)).status,400);
 assert.equal(f.reads(),0);assert.equal(sibling.reads(),0);
});
test('malformed native reports and spreadsheet injection denied without attachment or leaked content',async t=>{
 const f=await setup();t.after(()=>f.close());
 const bads=[{...report(),workspaceId:'private'}, {...report(),realized:[{...report().realized[0],provider:'=private'}]}, {...report(),realized:[{...report().realized[0],included:'+123'}]}, {...report(),realizedTotal:{...report().realizedTotal,reported:'0'}}, {...report(),allowances:[{...report().allowances[0],starts:'\t=private'},report().allowances[1]]}];
 for(const bad of bads){f.setValue(bad);const r=await read(f.host,download);assert.equal(r.status,403);assert.equal(r.headers.has('content-disposition'),false);assert.deepEqual(await r.json(),{error:'Unavailable'});}
 f.setValue(report());for(const body of ['\uFEFF'+JSON.stringify(report()),JSON.stringify(report())+' ',JSON.stringify(report()).replace('"start":','"start":"private","start":')]){f.setBody(body);const r=await read(f.host,download);assert.equal(r.status,403);assert.equal(r.headers.has('content-disposition'),false);}
});
test('held export suppressed after revocation; fresh explicit read only after reauthorization',async t=>{
 const f=await setup();t.after(()=>f.close());const gate=f.hold(),pending=read(f.host,download);
 await gate.entered.promise;f.setGrant({generation:'one',canReadUsage:false});gate.release.resolve();
 const r=await pending;assert.equal(r.status,403);assert.equal(r.headers.has('content-disposition'),false);assert.equal((await read(f.host,preview)).status,403);assert.equal(f.reads(),1);
 f.setGrant({generation:'one',canReadUsage:true});assert.equal((await read(f.host,download)).status,200);assert.equal(f.reads(),2);
});
test('replacement generation permanently retires enrolled session, including held preview',async t=>{
 const f=await setup();t.after(()=>f.close());const gate=f.hold(),pending=read(f.host,preview);
 await gate.entered.promise;f.setGrant({generation:'two',canReadUsage:true});gate.release.resolve();
 assert.equal((await pending).status,403);f.setGrant({generation:'one',canReadUsage:true});assert.equal((await read(f.host,download)).status,403);assert.equal(f.reads(),1);
});
test('reentrant closure at authority callback prevents native reads',async t=>{
 let host:Awaited<ReturnType<typeof startUsageExport>>|undefined,reads=0;
 const u=await peer((_req,res)=>{reads++;write(res,report());});t.after(async()=>{await host?.close();await u.close();});
 host=await startUsageExport({usage:{url:u.url,token:token()},authority:()=>{void host?.close();return {generation:'one',canReadUsage:true};}});
 await assert.rejects(read(host,download));assert.equal(reads,0);
});
test('arbitrary upstream and unadmitted session rejected before opening',async()=>{
 await assert.rejects(startUsageExport({usage:{url:'http://example.invalid',token:token()},authority:()=>({generation:'one',canReadUsage:true})}));
 await assert.rejects(startUsageExport({usage:{url:'http://127.0.0.1:1',token:token()},authority:()=>({generation:'one',canReadUsage:false})}));
});
test('strict upstream framing rejects chunked, encoded and advertised trailer responses',async t=>{
 let mode='chunked';
 const u=await peer((_req,res)=>{
   const body=JSON.stringify(report());
   const headers:Record<string,string>={'content-type':'application/json; charset=utf-8'};
   if(mode!=='chunked'&&mode!=='trailer')headers['content-length']=String(Buffer.byteLength(body));
   if(mode==='encoded')headers['content-encoding']='identity';
   if(mode==='trailer')headers['trailer']='x-opaque';
   res.writeHead(200,headers);res.end(body);
 });
 const host=await startUsageExport({usage:{url:u.url,token:token()},authority:()=>({generation:'one',canReadUsage:true})});
 t.after(async()=>{await host.close();await u.close();});
 for(const m of ['chunked','encoded','trailer']){mode=m;const r=await read(host,download);assert.equal(r.status,403);assert.equal(r.headers.has('content-disposition'),false);}
 mode='normal';assert.equal((await read(host,download)).status,200);
});
test('final authority callback closing the facade prevents export disclosure',async t=>{
 let host:Awaited<ReturnType<typeof startUsageExport>>|undefined,reads=0,observations=0;
 const u=await peer((_req,res)=>{reads++;write(res,report());});t.after(async()=>{await host?.close();await u.close();});
 host=await startUsageExport({usage:{url:u.url,token:token()},authority:()=>{if(++observations===3)void host?.close();return {generation:'one',canReadUsage:true};}});
 await assert.rejects(read(host,download));assert.equal(reads,1);assert.equal(observations,3);
});
test('encoded, duplicate media, redirect, malformed UTF8 all fail closed without attachment',async t=>{
 let kind='encoded',reads=0,redirectReads=0;
 const target=await peer((_req,res)=>{redirectReads++;write(res,report());});
 const u=await peer((_req,res)=>{reads++;const text=JSON.stringify(report()); const bytes=Buffer.from(text); if(kind==='encoded'){res.writeHead(200,{'content-type':'application/json; charset=utf-8','content-encoding':'identity','content-length':bytes.length});res.end(bytes);}else if(kind==='dup'){res.writeHead(200,['Content-Type','application/json; charset=utf-8','Content-Type','text/plain','Content-Length',String(bytes.length)]);res.end(bytes);}else if(kind==='redirect'){res.writeHead(302,{location:target.url});res.end();}else{const bad=Buffer.concat([bytes.subarray(0,1),Buffer.from([0xff]),bytes.subarray(1)]);res.writeHead(200,{'content-type':'application/json; charset=utf-8','content-length':bad.length});res.end(bad);}});
 const host=await startUsageExport({usage:{url:u.url,token:token()},authority:()=>({generation:'one',canReadUsage:true})});t.after(async()=>{await host.close();await u.close();await target.close();});
 for(const k of ['encoded','dup','redirect','bad']){kind=k;const r=await read(host,download);assert.equal(r.status,403,k);assert.equal(r.headers.has('content-disposition'),false);assert.deepEqual(await r.json(),{error:'Unavailable'});}
 assert.equal(reads,4);assert.equal(redirectReads,0);
});
