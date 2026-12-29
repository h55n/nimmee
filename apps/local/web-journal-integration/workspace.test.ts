import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {rmSync} from 'node:fs';
import {LocalJournal,type RunView} from '../src/journal.ts';
import {FakeNoteProvider} from '../src/fake-provider.ts';
import {createFixture} from './runner.ts';
import {createFixtureHost,type FixtureHost,type FixturePending,type FixtureSnapshot} from './host.ts';
import {startFixtureServer} from './server.ts';
import {intentDigest} from '../../../packages/contracts/v1/policy.ts';

const text='Synthetic Needs You review. नमस्ते\n<literal>';
const scope={workspace:'fixture-workspace-a',owner:'fixture-owner-a',thread:'fixture-room-a',agent:'fixture-agent-a'};
const nonce='00000000-0000-4000-8000-000000000000',challenge=(n:number)=>nonce+':'+n;
const pendingPath=(n:number)=>'/fixture/pending/'+challenge(n);
const reviewPath=(p:FixturePending,index=0)=>'/fixture/pending/'+p.scope.challenge+'/review/'+p.revision+'/'+p.items[index].itemId+'/'+p.items[index].itemVersion;
const runPath=(run:string)=>'/fixture/run/'+run;
const body=(message:string,agent=scope.agent)=>({id:message,parts:[{kind:'text',text}],mentions:[agent]});
type Running={host:FixtureHost;request:(tenant:'a'|'b'|'none',path:string,init?:RequestInit)=>Promise<Response>;restart:()=>Promise<void>;
  file:string;providerFile:string;directory:string};
async function fixture<T>(action:(f:Running)=>Promise<T>):Promise<T>{
  const cfg=createFixture();let host:FixtureHost|undefined,server:Awaited<ReturnType<typeof startFixtureServer>>|undefined,url='';
  async function start(){host=createFixtureHost(cfg.directory,cfg.tokens);try{server=await startFixtureServer(host);url='http://127.0.0.1:'+server.port;}catch(e){host.close();host=undefined;throw e;}}
  async function stop(){try{await server?.close();}finally{host?.close();server=undefined;host=undefined;}}
  try{
    await start();
    return await action({get host(){if(!host)throw Error('Fixture unavailable');return host;},
      request(tenant,path,init={}){
        if(!path.startsWith('/fixture/')||new URL(path,url).origin!==url)throw Error('Invalid fixture path');
        const headers=new Headers({origin:url,'content-type':'application/json'});
        if(tenant!=='none')headers.set('x-nimmee-fixture-session',cfg.tokens[tenant==='a'?0:1]);
        new Headers(init.headers).forEach((v,k)=>headers.set(k,v));
        return fetch(url+path,{...init,headers,redirect:'error',signal:AbortSignal.timeout(6000)});
      },
      async restart(){await stop();await start();},file:join(cfg.directory,'journal-a.sqlite'),
      providerFile:join(cfg.directory,'provider-a.sqlite'),directory:cfg.directory});
  }finally{try{await stop();}finally{rmSync(cfg.directory,{recursive:true,force:true});}}
}
function counts(f:Running){
  const journal=new DatabaseSync(f.file,{readOnly:true}),provider=new DatabaseSync(f.providerFile,{readOnly:true});
  try{return ['run','events','command_receipt'].map(table=>journal.prepare('SELECT COUNT(*) AS n FROM '+table).get()!.n)
    .concat(provider.prepare('SELECT COUNT(*) AS n FROM notes').get()!.n);}
  finally{journal.close();provider.close();}
}
async function append(f:Running,key:string){
  const r=await f.request('a','/fixture/append',{method:'POST',headers:{'idempotency-key':'append-'+key},body:JSON.stringify(body('message-'+key))});
  assert.equal(r.status,202);return (await r.json()) as {runId:string,version:string};
}
async function inbox(f:Running,n:number,tenant:'a'|'b'='a'){
  const r=await f.request(tenant,pendingPath(n));assert.equal(r.status,200);return (await r.json()) as FixturePending;
}
async function review(f:Running,p:FixturePending){
  const r=await f.request('a',reviewPath(p));assert.equal(r.status,200);
  const value=await r.json() as FixtureSnapshot;
  assert.equal(r.headers.get('etag'),'"'+value.version+'"');return value;
}
async function decide(f:Running,s:FixtureSnapshot,key:string,choice:'approve_once'|'deny'='approve_once'){
  return f.request('a',runPath(s.runId)+'/approval/'+s.approval!.id,{method:'POST',headers:{
    'idempotency-key':key,'if-match':'"'+s.version+'"'},body:JSON.stringify({decision:choice,intentDigest:s.approval!.effect.intentDigest})});
}
function seedForeign(f:Running,thread:string,agent:string,key:string):RunView{
  const j=new LocalJournal(f.file,scope.workspace,scope.owner),p=new FakeNoteProvider(f.providerFile);
  try{const r=j.create(thread,'foreign-'+key,body('foreign-message-'+key,agent));return j.advance(r.id,p);}
  finally{j.close();p.close();}
}
test('actual selected host projection to exact review and existing durable decision/receipt, reload/restart and read-only count', {timeout:30000},async()=>fixture(async f=>{
  const empty=await inbox(f,1);assert.equal(empty.complete,true);assert.equal(empty.revision,0);assert.deepEqual(empty.items,[]);
  const submitted=await append(f,'main');assert.deepEqual((await inbox(f,2)).items,[]);
  f.host.advance('a',submitted.runId);
  const before=counts(f),p=await inbox(f,3);
  assert.deepEqual(p.scope,{viewerId:scope.owner,workspaceId:scope.workspace,authorizationRevision:1,challenge:challenge(3)});
  assert.equal(p.complete,true);assert.equal(p.items.length,1);assert.equal(p.items[0].threadId,scope.thread);
  assert.equal(p.items[0].agentLabel,scope.agent);assert.equal(p.items[0].kind,'approval');assert.equal(p.items[0].location,'device');
  assert.equal(Object.hasOwn(p.items[0],'digest'),false);assert.equal(Object.hasOwn(p.items[0],'runId'),false);
  assert.equal(JSON.stringify(p).includes(text),false);assert.deepEqual(counts(f),before);
  const selected=await review(f,p);
  assert.equal(selected.runId,submitted.runId);assert.equal(selected.approval?.id,p.items[0].itemId);
  assert.equal(Number(selected.version),p.items[0].itemVersion);assert.equal(selected.approval?.effect.intent.payload.text,text);
  assert.equal(await intentDigest(selected.approval!.effect.intent),selected.approval!.effect.intentDigest);assert.deepEqual(counts(f),before);
  await f.restart();
  assert.equal((await f.request('a',reviewPath(p))).status,412);
  const restored=await inbox(f,4);
  assert.equal(restored.revision,p.revision);assert.deepEqual(restored.items,p.items);assert.deepEqual(counts(f),before);
  assert.deepEqual(await review(f,restored),selected);
  const accepted=await decide(f,selected,'decision-main');assert.equal(accepted.status,200);
  const result=await accepted.json();assert.equal(result.state,'queued');assert.equal(counts(f).at(-1),0);
  const replay=await decide(f,selected,'decision-main');assert.equal(replay.status,200);assert.deepEqual(await replay.json(),result);
  assert.equal((await f.request('a',reviewPath(restored))).status,412);
  assert.deepEqual((await inbox(f,5)).items,[]);
  f.host.advance('a',submitted.runId);
  const finished=await (await f.request('a',runPath(submitted.runId))).json() as FixtureSnapshot;
  assert.equal(finished.state,'succeeded');assert.equal(finished.effect,'applied');assert.ok(finished.receipt);
  assert.equal(counts(f).at(-1),1);
  const ledger=new DatabaseSync(f.providerFile,{readOnly:true});
  try{const actual=ledger.prepare('SELECT digest,target,text,receipt FROM notes').all();
    assert.equal(actual.length,1);assert.deepEqual({...actual[0]},{digest:selected.approval!.effect.intentDigest,target:scope.thread,text,receipt:finished.receipt});
  }finally{ledger.close();}
  assert.deepEqual((await inbox(f,6)).items,[]);
}));
test('same-owner foreign scope and tenant, exact challenge/revision/version drift never expose reviews', {timeout:30000},async()=>fixture(async f=>{
  const submitted=await append(f,'scope');f.host.advance('a',submitted.runId);
  const otherThread=seedForeign(f,'other-fixture-thread',scope.agent,'thread');
  const otherAgent=seedForeign(f,scope.thread,'other-fixture-agent','agent');
  const before=counts(f);
  assert.equal((await f.request('none',pendingPath(1))).status,401);
  const a=await inbox(f,1),b=await inbox(f,1,'b');assert.equal(a.items.length,1);assert.deepEqual(b.items,[]);
  assert.equal((await f.request('b',reviewPath(a))).status,412);
  for(const foreign of [otherThread,otherAgent]){
    assert.equal((await f.request('a',runPath(foreign.id))).status,404);
    assert.equal((await f.request('a',runPath(foreign.id)+'/approval/'+foreign.approval!.id,{method:'POST',headers:{
      'idempotency-key':'foreign-decision','if-match':'"'+foreign.version+'"'},body:JSON.stringify({
        decision:'approve_once',intentDigest:foreign.approval!.digest})})).status,404);
  }
  assert.equal((await f.request('a','/fixture/pending/invalid-challenge')).status,422);
  const fresh=await inbox(f,2);
  assert.equal((await f.request('a',reviewPath(a))).status,412);
  assert.equal((await f.request('a',reviewPath(fresh).replace('/review/'+fresh.revision,'/review/'+(fresh.revision+1)))).status,412);
  assert.equal((await f.request('a',reviewPath(fresh).replace(/\/[^/]+$/,'/1'))).status,412);
  assert.equal((await f.request('a',reviewPath(fresh).replace(fresh.items[0].itemId,'different-fixture-id'))).status,412);
  const selected=await review(f,fresh);
  assert.equal(selected.runId,submitted.runId);assert.deepEqual(counts(f),before);
}));
test('metadata drift with same revision, exact expiry and failed review are read-only and never expose payload', {timeout:30000},async()=>fixture(async f=>{
  const submitted=await append(f,'drift');f.host.advance('a',submitted.runId);
  const p=await inbox(f,1),selected=await review(f,p);
  assert.ok(selected.approval);
  const db=new DatabaseSync(f.file);
  try{db.prepare('UPDATE run SET approval_digest=? WHERE id=?').run('a'.repeat(64),submitted.runId);}finally{db.close();}
  const before=counts(f);
  const drift=await f.request('a',reviewPath(p));assert.equal(drift.status,412);assert.deepEqual(await drift.json(),{code:'version_conflict'});
  assert.deepEqual(counts(f),before);
  const restoredDigest=new DatabaseSync(f.file);
  try{restoredDigest.prepare('UPDATE run SET approval_digest=? WHERE id=?').run(selected.approval.effect.intentDigest,submitted.runId);}
  finally{restoredDigest.close();}
  assert.equal((await f.request('a',reviewPath(p))).status,412);
  const db2=new DatabaseSync(f.file);
  const past=new Date(Date.parse(p.items[0].requestedAt)+1).toISOString();
  try{db2.prepare('UPDATE run SET approval_digest=?,approval_expiry=? WHERE id=?')
    .run(selected.approval.effect.intentDigest,past,submitted.runId);}finally{db2.close();}
  if(Date.now()<Date.parse(past))await new Promise(resolve=>setTimeout(resolve,2));
  const current=await inbox(f,2);assert.deepEqual(current.items,[]);assert.equal(current.revision,p.revision);
  const run=await (await f.request('a',runPath(submitted.runId))).json() as FixtureSnapshot;
  assert.equal(run.state,'waiting');assert.equal(run.approval,undefined);
  assert.equal((await f.request('a',reviewPath(p))).status,412);
  assert.deepEqual(counts(f),before);
  const stored=new DatabaseSync(f.file,{readOnly:true});
  try{assert.deepEqual({...stored.prepare('SELECT state,approval FROM run WHERE id=?').get(submitted.runId)},{state:'waiting',approval:'pending'});}
  finally{stored.close();}
}));
