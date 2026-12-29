import assert from 'node:assert/strict';
import { chmodSync,existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { test,type TestContext } from 'node:test';
import { account,accounts,scope,snapshot,refresh,choose,harness } from './fixture.ts';
import type { BrokerReply,HostDependencies } from '../index.ts';
const linux={skip:process.platform!=='linux',timeout:20000};
function temp(t:TestContext){
 const dir=mkdtempSync(join(tmpdir(),'nimmee-account-metadata-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 return {dir,path:join(dir,'accounts.sqlite')};
}
async function fresh(t:TestContext,limits?:HostDependencies['limits']){
 const paths=temp(t);
 const {openConnectorAccountMetadata}=await import('../index.ts');
 const h=harness(limits),store=openConnectorAccountMetadata(paths.path,'create-new',h.deps);
 t.after(()=>store.close());
 return {...paths,h,store,openConnectorAccountMetadata};
}
const required=(localRevision:number,brokerRevision:number)=>({status:'refresh-required',localRevision,brokerRevision});

test('trusted broker statuses, durable refresh, explicit ambiguous account choice, and scoped CAS replay',linux,async t=>{
 const {store,h,path,openConnectorAccountMetadata}=await fresh(t);
 assert.deepEqual(store.display(scope),required(0,1));
 assert.deepEqual(store.refresh(scope,refresh()),{status:'refreshed',revision:1});
 h.reply={status:'current',snapshot:snapshot(1,[...accounts].reverse())};
 const displayed=store.display(scope);assert.equal(displayed.status,'snapshot');
 if(displayed.status!=='snapshot')return assert.fail();
 assert.deepEqual(displayed.choice,{state:'requires-choice'});
 assert.deepEqual(displayed.accounts.map(a=>a.status).sort(),accounts.map(a=>a.status).sort());
 assert.equal(displayed.accounts.find(a=>a.id==='unknown')?.status,'unknown');
 assert.deepEqual(store.select(scope,choose('unknown')),{status:'not-selectable'});
 assert.deepEqual(store.select(scope,choose()),{status:'selected',revision:2});
 assert.deepEqual(store.select(scope,choose()),{status:'selected',revision:2});
 assert.deepEqual(store.select(scope,choose('beta')),{status:'key-reused'});
 assert.deepEqual(store.select(scope,choose('beta',1,'different')),{status:'stale',revision:2});
 assert.deepEqual(store.refresh(scope,refresh()),{status:'refreshed',revision:1});
 store.close();
 const reopened=openConnectorAccountMetadata(path,'open-existing',h.deps);t.after(()=>reopened.close());
 const actual=reopened.display(scope);assert.equal(actual.status,'snapshot');
 if(actual.status==='snapshot')assert.deepEqual(actual.choice,{state:'selected',accountId:'alpha',accountRevision:1,statusRevision:1});
 assert.deepEqual(reopened.select(scope,choose()),{status:'selected',revision:2});
 const raw=new DatabaseSync(path,{readOnly:true});
 try{
   const receipts=raw.prepare('SELECT * FROM connector_preference_receipt').all();
   assert.equal(receipts.length,2);assert.ok(!JSON.stringify(receipts).includes('Synthetic alpha'));
   assert.ok(!JSON.stringify(receipts).includes('connected'));
 }finally{raw.close();}
});

test('single connected status is only a suggestion, zero connected statuses never select',linux,async t=>{
 const {store,h}=await fresh(t);
 h.reply={status:'current',snapshot:snapshot(1,[account('only'),account('unknown','unknown')])};
 assert.deepEqual(store.refresh(scope,refresh()),{status:'refreshed',revision:1});
 const only=store.display(scope);assert.equal(only.status,'snapshot');if(only.status==='snapshot')assert.deepEqual(only.choice,{state:'single-available',accountId:'only'});
 h.reply={status:'current',snapshot:snapshot(2,[account('only','expired',{statusRevision:2}),account('unknown','unknown')])};
 assert.deepEqual(store.display(scope),required(1,2));
 assert.deepEqual(store.refresh(scope,refresh('refresh2',1,2)),{status:'refreshed',revision:2});
 const none=store.display(scope);assert.equal(none.status,'snapshot');if(none.status==='snapshot')assert.deepEqual(none.choice,{state:'none-connected'});
 assert.deepEqual(store.select(scope,choose('only',2,'select2',2,1,2)),{status:'not-selectable'});
});

test('changed current status invalidates preference, no cached connected data before refresh and no silent fallback',linux,async t=>{
 const {store,h}=await fresh(t);
 assert.deepEqual(store.refresh(scope,refresh()),{status:'refreshed',revision:1});
 assert.deepEqual(store.select(scope,choose()),{status:'selected',revision:2});
 h.reply={status:'current',snapshot:snapshot(2,accounts.map(a=>a.id==='alpha'?account('alpha','revoked',{statusRevision:2}):a))};
 assert.deepEqual(store.display(scope),required(2,2));
 assert.deepEqual(store.select(scope,choose()),required(2,2));
 assert.deepEqual(store.refresh(scope,refresh('refresh1',2,2)),{status:'key-reused'});
 assert.deepEqual(store.refresh(scope,refresh('refresh2',2,2)),{status:'refreshed',revision:3});
 const changed=store.display(scope);assert.equal(changed.status,'snapshot');
 if(changed.status==='snapshot'){
   assert.deepEqual(changed.choice,{state:'invalidated'});
   assert.equal(changed.accounts.find(a=>a.id==='alpha')?.status,'revoked');
   assert.equal(changed.accounts.find(a=>a.id==='beta')?.status,'connected');
 }
 assert.deepEqual(store.select(scope,choose('alpha',3,'revoked',2,1,2)),{status:'not-selectable'});
 assert.deepEqual(store.select(scope,choose('beta',3,'explicit-beta',2)),{status:'selected',revision:4});
 assert.deepEqual(store.refresh(scope,refresh('same-snapshot',4,2)),{status:'refreshed',revision:5});
 const persisted=store.display(scope);assert.equal(persisted.status,'snapshot');if(persisted.status==='snapshot')assert.deepEqual(persisted.choice,{state:'selected',accountId:'beta',accountRevision:1,statusRevision:1});
 h.reply={status:'current',snapshot:snapshot(3,accounts.filter(a=>a.id!=='beta').map(a=>a.id==='alpha'?account('alpha','revoked',{statusRevision:2}):a))};
 assert.deepEqual(store.display(scope),required(5,3));
 assert.deepEqual(store.refresh(scope,refresh('removed-beta',5,3)),{status:'refreshed',revision:6});
 const removed=store.display(scope);assert.equal(removed.status,'snapshot');
 if(removed.status==='snapshot'){assert.deepEqual(removed.choice,{state:'invalidated'});assert.ok(!JSON.stringify(removed).includes('beta'));assert.ok(removed.accounts.some(a=>a.id==='alpha'));}
});

test('scope/account display exact workspace, host, installation, actor, provider and authority isolation; broker unavailable returns no metadata',linux,async t=>{
 const {store,h,path,openConnectorAccountMetadata}=await fresh(t);
 assert.deepEqual(store.refresh(scope,refresh()),{status:'refreshed',revision:1});
 assert.deepEqual(store.select(scope,choose()),{status:'selected',revision:2});
 const variants=[{...scope,workspaceId:'w2'},{...scope,hostId:'h2'},{...scope,installationId:'i2'},{...scope,actorId:'a2'},
  {...scope,provider:'p2'},{...scope,authorityRevision:2}];
 for(const other of variants){
   assert.deepEqual(store.display(other),{status:'denied'});
   h.reply={status:'current',snapshot:snapshot(1,[account('alpha','unknown',{label:'Other authorized account'})],other)};
   assert.deepEqual(store.display(scope),{status:'denied'});
   assert.deepEqual(store.select(scope,choose()),{status:'denied'});
   assert.deepEqual(store.display(other),required(0,1));
   assert.deepEqual(store.refresh(other,refresh()),{status:'refreshed',revision:1});
   const visible=store.display(other);assert.equal(visible.status,'snapshot');
   if(visible.status==='snapshot'){assert.equal(visible.accounts[0].label,'Other authorized account');assert.deepEqual(visible.choice,{state:'none-connected'});}
   h.reply={status:'current',snapshot:snapshot()};
 }
 store.close();
 const reopened=openConnectorAccountMetadata(path,'open-existing',h.deps);t.after(()=>reopened.close());
 h.reply={status:'unavailable'};
 assert.deepEqual(reopened.display(scope),{status:'unavailable'});
 assert.deepEqual(reopened.refresh(scope,refresh()),{status:'unavailable'});
 assert.deepEqual(reopened.select(scope,choose()),{status:'unavailable'});
 h.reply={status:'denied'};
 assert.deepEqual(reopened.display(scope),{status:'denied'});
 h.reply={status:'current',snapshot:snapshot()};
 const current=reopened.display(scope);assert.equal(current.status,'snapshot');if(current.status==='snapshot')assert.deepEqual(current.choice,{state:'selected',accountId:'alpha',accountRevision:1,statusRevision:1});
});

test('same-revision mutation, status regression, observed removal and stale account reappearance fail closed',linux,async t=>{
 const {store,h}=await fresh(t);
 assert.deepEqual(store.refresh(scope,refresh()),{status:'refreshed',revision:1});
 h.reply={status:'current',snapshot:snapshot(1,accounts.map(a=>a.id==='alpha'?account('alpha','unknown'):a))};
 assert.deepEqual(store.display(scope),{status:'broker-conflict'});
 h.reply={status:'current',snapshot:snapshot(2,accounts.map(a=>a.id==='alpha'?account('alpha','unknown'):a))};
 assert.deepEqual(store.refresh(scope,refresh('conflict',1,2)),{status:'broker-conflict'});
 h.reply={status:'current',snapshot:snapshot(2,accounts.map(a=>a.id==='alpha'?account('alpha','connected',{statusRevision:2}):a))};
 assert.deepEqual(store.refresh(scope,refresh('refresh2',1,2)),{status:'refreshed',revision:2});
 h.reply={status:'current',snapshot:snapshot()};
 assert.deepEqual(store.display(scope),{status:'broker-conflict'});
 h.reply={status:'current',snapshot:snapshot(3,accounts)};
 assert.deepEqual(store.display(scope),{status:'broker-conflict'});
 h.reply={status:'current',snapshot:snapshot(3,accounts.filter(a=>a.id!=='alpha'))};
 assert.deepEqual(store.refresh(scope,refresh('removed',2,3)),{status:'refreshed',revision:3});
 const removed=store.display(scope);assert.equal(removed.status,'snapshot');if(removed.status==='snapshot')assert.ok(!removed.accounts.some(a=>a.id==='alpha'));
 h.reply={status:'current',snapshot:snapshot(4,accounts.map(a=>a.id==='alpha'?account('alpha','connected',{statusRevision:3}):a))};
 assert.deepEqual(store.display(scope),{status:'broker-conflict'});
 assert.deepEqual(store.refresh(scope,refresh('stale-reappearance',3,4)),{status:'broker-conflict'});
 h.reply={status:'current',snapshot:snapshot(4,accounts.map(a=>a.id==='alpha'?account('alpha','connected',{accountRevision:2,statusRevision:1}):a))};
 assert.deepEqual(store.refresh(scope,refresh('new-generation',3,4)),{status:'refreshed',revision:4});
 assert.deepEqual(store.select(scope,choose('alpha',4,'old-gen',4,1,1)),{status:'not-selectable'});
 assert.deepEqual(store.select(scope,choose('alpha',4,'new-gen',4,2,1)),{status:'selected',revision:5});
});

test('current resolver changes inside transaction roll back, final exposure change reveals no account data',linux,async t=>{
 const {store,h}=await fresh(t);
 let count=0;
 h.onResolve(()=>++count===3?{status:'denied'}:{status:'current',snapshot:snapshot()});
 assert.deepEqual(store.refresh(scope,refresh()),{status:'broker-changed'});
 h.onResolve(()=>({status:'current',snapshot:snapshot()}));
 assert.deepEqual(store.display(scope),required(0,1));
 assert.deepEqual(store.refresh(scope,refresh()),{status:'refreshed',revision:1});
 count=0;h.onResolve(()=>++count===4?{status:'unavailable'}:{status:'current',snapshot:snapshot()});
 assert.deepEqual(store.display(scope),{status:'broker-changed'});
 h.onResolve(()=>({status:'current',snapshot:snapshot()}));
 assert.equal(store.display(scope).status,'snapshot');
});

test('malformed broker records, unverified status, credential-like extra fields and caller-supplied status are rejected',linux,async t=>{
 const {store,h}=await fresh(t);
 const invalid=[snapshot(1,[account('alpha'),account('alpha')]),{...snapshot(),accounts:[{...account('alpha'),status:'inferred-ready'}]},
  snapshot(1,[account('alpha','connected',{label:'invalid\nlabel'})]),snapshot(1,[account('alpha','connected',{accountRevision:0})]),
  snapshot(1,[account('alpha','connected',{statusRevision:0})]),{...snapshot(),accounts:[{...account('alpha'),token:'must-not-read'}]},
  snapshot(1,Array.from({length:65},(_,i)=>account('id'+i)))];
 for(const data of invalid){
   h.reply={status:'current',snapshot:data} as unknown as BrokerReply;
   assert.deepEqual(store.display(scope),{status:'broker-conflict'});
   assert.deepEqual(store.refresh(scope,refresh()),{status:'broker-conflict'});
 }
 h.reply={status:'current',snapshot:snapshot(),token:'must-not-read'} as unknown as BrokerReply;
 assert.deepEqual(store.display(scope),{status:'broker-conflict'});
 h.reply={status:'current',snapshot:snapshot()};
 assert.deepEqual(store.refresh(scope,{...refresh(),accounts:[account('injected')]}),{status:'invalid'});
 assert.deepEqual(store.refresh(scope,refresh()),{status:'refreshed',revision:1});
 assert.deepEqual(store.select(scope,{...choose(),status:'connected'}),{status:'invalid'});
 assert.deepEqual(store.select(scope,choose('missing')),{status:'not-selectable'});
 assert.deepEqual(store.select({...scope,authorityRevision:0},choose()),{status:'denied'});
});

test('watermark and receipt limits are bounded; no silent eviction; current replay survives capacity',linux,async t=>{
 const {store,h}=await fresh(t,{watermarkScope:2,watermarkStore:2,receiptScope:4,receiptStore:4});
 const initial=[account('alpha'),account('beta')];h.reply={status:'current',snapshot:snapshot(1,initial)};
 assert.deepEqual(store.refresh(scope,refresh()),{status:'refreshed',revision:1});
 h.reply={status:'current',snapshot:snapshot(2,[account('beta'),account('gamma')])};
 assert.deepEqual(store.refresh(scope,refresh('new',1,2)),{status:'capacity'});
 assert.deepEqual(store.display(scope),required(1,2));
 h.reply={status:'current',snapshot:snapshot(2,[account('beta')])};
 assert.deepEqual(store.refresh(scope,refresh('removed',1,2)),{status:'refreshed',revision:2});
 assert.deepEqual(store.select(scope,choose('beta',2,'selected1',2)),{status:'selected',revision:3});
 assert.deepEqual(store.refresh(scope,refresh('same',3,2)),{status:'refreshed',revision:4});
 assert.deepEqual(store.select(scope,choose('beta',4,'overflow',2)),{status:'capacity'});
 assert.deepEqual(store.select(scope,choose('beta',2,'selected1',2)),{status:'selected',revision:3});
});

const worker=fileURLToPath(new URL('./worker.ts',import.meta.url));
function processSelect(path:string,operation:string,id='alpha',key='select1'){
 const child=spawn(process.execPath,[worker,path,operation,id,key],{stdio:['pipe','pipe','pipe']});
 let stdout='',stderr='';
 let resolveReady:()=>void,rejectReady:(error:Error)=>void;
 const ready=new Promise<void>((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
 child.stdout.on('data',data=>{stdout+=data.toString();if(stdout.startsWith('ready\n'))resolveReady();});
 child.stderr.on('data',data=>{stderr+=data.toString();});
 const done=new Promise<string>((resolve,reject)=>{
  child.once('error',e=>{rejectReady(e);reject(e);});
  child.once('close',code=>{
   if(code!==0||!stdout.startsWith('ready\n')){const error=new Error('worker failed '+code+' '+stderr);rejectReady(error);reject(error);}
   else resolve(stdout.slice('ready\n'.length).trim());
  });
 });
 return {ready,done,go:()=>child.stdin.end('go\n'),stop:()=>child.kill()};
}
test('actual two-process explicit selection CAS race and pre-commit crash rollback',linux,async t=>{
 const {store,path,h,openConnectorAccountMetadata}=await fresh(t);
 assert.deepEqual(store.refresh(scope,refresh()),{status:'refreshed',revision:1});
 const aborted=processSelect(path,'abort');t.after(()=>aborted.stop());await aborted.ready;aborted.go();await aborted.done;
 const view=store.display(scope);assert.equal(view.status,'snapshot');if(view.status==='snapshot')assert.equal(view.localRevision,1);
 const a=processSelect(path,'select','alpha','raceA'),b=processSelect(path,'select','beta','raceB');t.after(()=>{a.stop();b.stop();});
 await Promise.all([a.ready,b.ready]);a.go();b.go();
 const results=(await Promise.all([a.done,b.done])).map(x=>JSON.parse(x));
 assert.deepEqual(results.map(r=>r.status).sort(),['selected','stale']);
 store.close();
 const reopened=openConnectorAccountMetadata(path,'open-existing',h.deps);t.after(()=>reopened.close());
 const final=reopened.display(scope);assert.equal(final.status,'snapshot');if(final.status==='snapshot'){assert.equal(final.localRevision,2);assert.equal(final.choice.state,'selected');}
});

test('actual committed preference response-loss replays exact receipt at restart',linux,async t=>{
 const {store,path,h,openConnectorAccountMetadata}=await fresh(t);
 assert.deepEqual(store.refresh(scope,refresh()),{status:'refreshed',revision:1});
 const lost=processSelect(path,'lost','alpha','lost');t.after(()=>lost.stop());await lost.ready;lost.go();assert.equal(await lost.done,'');
 store.close();
 const reopened=openConnectorAccountMetadata(path,'open-existing',h.deps);t.after(()=>reopened.close());
 assert.deepEqual(reopened.select(scope,choose('alpha',1,'lost')),{status:'selected',revision:2});
 const current=reopened.display(scope);assert.equal(current.status,'snapshot');if(current.status==='snapshot')assert.deepEqual(current.choice,{state:'selected',accountId:'alpha',accountRevision:1,statusRevision:1});
});

test('exclusive private ownership rejects foreign/forged/unmarked and WAL drift, links and unsafe sidecars without foreign mutation',linux,async t=>{
 const {dir,path,store,h,openConnectorAccountMetadata}=await fresh(t);
 const {APPLICATION_ID}=await import('../storage.ts');
 const foreign=join(dir,'foreign.sqlite'),raw=new DatabaseSync(foreign);
 raw.exec("CREATE TABLE sqliteUserData(x TEXT); INSERT INTO sqliteUserData VALUES('untouched')");raw.close();chmodSync(foreign,0o600);
 const before=readFileSync(foreign),names=readdirSync(dir).sort();
 assert.throws(()=>openConnectorAccountMetadata(foreign,'open-existing',h.deps),/Dedicated private/);
 assert.throws(()=>openConnectorAccountMetadata(foreign,'create-new',h.deps),/Dedicated private/);
 assert.deepEqual(readFileSync(foreign),before);assert.deepEqual(readdirSync(dir).sort(),names);
 const forged=join(dir,'forged.sqlite'),fake=new DatabaseSync(forged);
 fake.exec('PRAGMA application_id='+APPLICATION_ID+'; PRAGMA user_version=1; CREATE TABLE sqliteUserData(x TEXT)');fake.close();chmodSync(forged,0o600);
 const forgedBytes=readFileSync(forged);assert.throws(()=>openConnectorAccountMetadata(forged,'open-existing',h.deps),/Dedicated private/);assert.deepEqual(readFileSync(forged),forgedBytes);
 const empty=join(dir,'empty.sqlite');writeFileSync(empty,'',{mode:0o600});assert.throws(()=>openConnectorAccountMetadata(empty,'open-existing',h.deps),/Dedicated private/);assert.equal(readFileSync(empty).length,0);
 store.close();
 const active=new DatabaseSync(path);t.after(()=>active.close());active.exec("PRAGMA wal_autocheckpoint=0; CREATE TABLE unexpected(x TEXT); INSERT INTO unexpected VALUES('preserve')");
 const intact=readFileSync(path),wal=readFileSync(path+'-wal');
 assert.throws(()=>openConnectorAccountMetadata(path,'open-existing',h.deps),/Dedicated private/);
 assert.deepEqual(readFileSync(path),intact);assert.deepEqual(readFileSync(path+'-wal'),wal);
 const clean=join(dir,'clean.sqlite');openConnectorAccountMetadata(clean,'create-new',h.deps).close();
 const target=join(dir,'target');writeFileSync(target,'unrelated');
 symlinkSync(target,clean+'-wal');assert.throws(()=>openConnectorAccountMetadata(clean,'open-existing',h.deps),/Dedicated private/);assert.equal(readFileSync(target,'utf8'),'unrelated');
 const linked=join(dir,'linked.sqlite');symlinkSync(clean,linked);assert.throws(()=>openConnectorAccountMetadata(linked,'open-existing',h.deps),/Dedicated private/);
 linkSync(clean,join(dir,'hard.sqlite'));assert.throws(()=>openConnectorAccountMetadata(clean,'open-existing',h.deps),/Dedicated private/);
 const shared=join(dir,'public');mkdirSync(shared,{mode:0o755});const outside=join(shared,'outside.sqlite');
 assert.throws(()=>openConnectorAccountMetadata(outside,'create-new',h.deps),/Dedicated private/);assert.equal(existsSync(outside),false);
});
