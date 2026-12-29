import assert from 'node:assert/strict';
import { chmodSync,existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { test,type TestContext } from 'node:test';
import { NOW,scope,message,deletion,query,harness } from './fixture.ts';
import type { HostDependencies } from '../index.ts';
const linux={skip:process.platform!=='linux',timeout:20000};
function temp(t:TestContext){
 const dir=mkdtempSync(join(tmpdir(),'nimmee-history-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 return {dir,path:join(dir,'history.sqlite')};
}
async function fresh(t:TestContext,limits?:HostDependencies['limits']){
 const paths=temp(t);
 const {openTelegramHistoryCache,RETENTION_MS}=await import('../index.ts');
 const h=harness(limits),cache=openTelegramHistoryCache(paths.path,'create-new',h.deps);
 t.after(()=>cache.close());
 return {...paths,h,cache,openTelegramHistoryCache,RETENTION_MS};
}

test('actual normalized ingestion, duplicate/conflict/stale edit and restart of visible text',linux,async t=>{
 const {path,h,cache,openTelegramHistoryCache}=await fresh(t);
 assert.deepEqual(cache.ingest(scope,message()),{status:'stored'});
 assert.deepEqual(cache.ingest(scope,message()),{status:'duplicate'});
 assert.deepEqual(cache.ingest(scope,message('msg1',{body:'different'})),{status:'conflict'});
 assert.deepEqual(cache.ingest(scope,message('msg1',{sourceRevision:2,body:'edit changed'})),{status:'stored'});
 assert.deepEqual(cache.ingest(scope,message()),{status:'stale'});
 assert.deepEqual(cache.ingest(scope,message('msg1',{sentAtMs:NOW-2000,sourceRevision:3})),{status:'conflict'});
 cache.close();
 const reopened=openTelegramHistoryCache(path,'open-existing',h.deps);t.after(()=>reopened.close());
 const result=reopened.search(scope,query);
 assert.equal(result.status,'page');
 if(result.status!=='page')return assert.fail();
 assert.deepEqual(result.items,[{messageId:'msg1',senderId:scope.senderId,sentAtMs:NOW-1000,sourceRevision:2,body:'edit changed'}]);
 assert.equal(result.nextCursor,null);
 assert.ok(!Object.hasOwn(result,'total'));
 assert.deepEqual(reopened.ingest(scope,message('msg1',{sourceRevision:2,body:'edit changed'})),{status:'duplicate'});
});

test('exact scope partition, independent operation/visibility fences, stale capture and rebinding are denied',linux,async t=>{
 const {h,cache}=await fresh(t);
 assert.deepEqual(cache.ingest(scope,message()),{status:'stored'});
 const others=[{...scope,workspaceId:'w2'},{...scope,hostId:'h2'},{...scope,memberId:'m2'},{...scope,installationId:'i2'},
  {...scope,chatId:'chat2'},{...scope,topicId:'topic2'},{...scope,topicId:null},{...scope,senderId:'sender2'},
  {...scope,chatGeneration:2},{...scope,bindingGeneration:2},{...scope,visibilityRevision:2}];
 for(const other of others){
   assert.deepEqual(cache.search(other,query),{status:'denied'});
   assert.deepEqual(cache.ingest(other,message()),{status:'denied'});
   h.current=other;
   assert.deepEqual(cache.search(scope,query),{status:'denied'});
   assert.deepEqual(cache.ingest(other,message()),{status:'denied'});
   const empty=cache.search(other,query);
   assert.equal(empty.status,'page');if(empty.status==='page')assert.deepEqual(empty.items,[]);
   const own=message('msg1',{capturedScope:other,body:'separate authorized partition'});
   assert.deepEqual(cache.ingest(other,own),{status:'stored'});
   const found=cache.search(other,query);
   assert.equal(found.status,'page');if(found.status==='page')assert.equal(found.items[0].body,'separate authorized partition');
   h.current=scope;
 }
 h.allowIngest=false;
 assert.deepEqual(cache.ingest(scope,message()),{status:'denied'});
 assert.equal(cache.search(scope,query).status,'page');
 h.allowRead=false;h.allowIngest=true;
 assert.deepEqual(cache.search(scope,query),{status:'denied'});
 h.allowRead=true;h.visible=false;
 assert.deepEqual(cache.search(scope,query),{status:'denied'});
 assert.deepEqual(cache.ingest(scope,message()),{status:'denied'});
 h.visible=true;h.current={...scope,bindingGeneration:99};
 assert.deepEqual(cache.ingest(h.current!,message()),{status:'denied'});
 assert.deepEqual(cache.search(scope,query),{status:'denied'});
});

test('scope revocation mid-transaction rolls back a pending ingress and prevents final read exposure',linux,async t=>{
 const {h,cache}=await fresh(t);
 let checks=0;
 h.onResolve(()=>++checks===3?undefined:{scope,allowed:true,visible:true});
 assert.deepEqual(cache.ingest(scope,message()),{status:'denied'});
 h.onResolve(()=>({scope,allowed:true,visible:true}));
 const empty=cache.search(scope,query);
 assert.equal(empty.status,'page');if(empty.status==='page')assert.deepEqual(empty.items,[]);
 assert.deepEqual(cache.ingest(scope,message()),{status:'stored'});
 checks=0;h.onResolve(()=>++checks===4?undefined:{scope,allowed:true,visible:true});
 assert.deepEqual(cache.search(scope,query),{status:'denied'});
});

test('literal scoped search, deterministic ties, no hidden counts, stale and cross-query cursor rejection',linux,async t=>{
 const {cache,h}=await fresh(t);
 for(const item of [message('a',{body:'match %_ exact'}),message('b',{body:'match literal'}),message('c',{body:'Match case',sentAtMs:NOW-2000}),message('d',{body:'match newest',sentAtMs:NOW-500})])
  assert.deepEqual(cache.ingest(scope,item),{status:'stored'});
 const first=cache.search(scope,{query:'match',limit:2});assert.equal(first.status,'page');if(first.status!=='page')return assert.fail();
 assert.deepEqual(first.items.map(x=>x.messageId),['d','b']);
 assert.ok(first.nextCursor);assert.ok(!Object.hasOwn(first,'total'));
 const again=cache.search(scope,{query:'match',limit:2});assert.deepEqual(again,first);
 const rest=cache.search(scope,{query:'match',limit:2,cursor:first.nextCursor});
 assert.equal(rest.status,'page');if(rest.status==='page'){assert.deepEqual(rest.items.map(x=>x.messageId),['a']);assert.equal(rest.nextCursor,null);}
 const literal=cache.search(scope,{query:'%_',limit:10});
 assert.equal(literal.status,'page');if(literal.status==='page')assert.deepEqual(literal.items.map(x=>x.messageId),['a']);
 assert.deepEqual(cache.search(scope,{query:'Match',limit:2,cursor:first.nextCursor}),{status:'stale-cursor'});
 const other={...scope,topicId:'other'};h.current=other;
 assert.deepEqual(cache.ingest(other,message('b',{capturedScope:other,body:'match literal'})),{status:'stored'});
 assert.deepEqual(cache.search(other,{query:'match',limit:2,cursor:first.nextCursor}),{status:'stale-cursor'});
 h.current=scope;
 assert.deepEqual(cache.search(scope,{query:'match',limit:2,cursor:{...first.nextCursor,messageId:'guessed'}}),{status:'stale-cursor'});
 assert.deepEqual(cache.ingest(scope,deletion('b')),{status:'deleted'});
 assert.deepEqual(cache.search(scope,{query:'match',limit:2,cursor:first.nextCursor}),{status:'stale-cursor'});
 assert.deepEqual(cache.search(scope,{query:'match',limit:51}),{status:'invalid'});
});

test('exact ninety-day cutoff at ingest and read, trusted clock rollback across restart cannot resurrect',linux,async t=>{
 const {cache,h,path,openTelegramHistoryCache,RETENTION_MS}=await fresh(t);
 const cutoff=NOW-RETENTION_MS;
 assert.deepEqual(cache.ingest(scope,message('old',{sentAtMs:cutoff})),{status:'expired'});
 assert.deepEqual(cache.ingest(scope,message('older',{sentAtMs:cutoff-1})),{status:'expired'});
 assert.deepEqual(cache.ingest(scope,message('fresh',{sentAtMs:cutoff+1})),{status:'stored'});
 assert.deepEqual(cache.ingest(scope,message('future',{sentAtMs:NOW+1})),{status:'invalid'});
 const before=cache.search(scope,query);assert.equal(before.status,'page');if(before.status==='page'){assert.equal(before.retentionCutoffMs,cutoff);assert.equal(before.items.length,1);}
 h.now=NOW+1;
 const after=cache.search(scope,query);assert.equal(after.status,'page');if(after.status==='page'){assert.equal(after.retentionCutoffMs,cutoff+1);assert.deepEqual(after.items,[]);}
 cache.close();
 h.now=NOW-1000;
 const reopened=openTelegramHistoryCache(path,'open-existing',h.deps);t.after(()=>reopened.close());
 assert.deepEqual(reopened.ingest(scope,message('fresh',{sentAtMs:cutoff+1})),{status:'expired'});
 const page=reopened.search(scope,query);assert.equal(page.status,'page');if(page.status==='page'){assert.deepEqual(page.items,[]);assert.equal(page.retentionCutoffMs,cutoff+1);}
 h.now=Number.NaN;assert.deepEqual(reopened.search(scope,query),{status:'unavailable'});
});

test('known and out-of-order unknown delete dominate text even with newer message revision; no body remains in logical rows',linux,async t=>{
 const {cache,h,path,openTelegramHistoryCache,RETENTION_MS}=await fresh(t);
 const deletionTime=NOW-1000;
 assert.deepEqual(cache.ingest(scope,message('old',{sourceRevision:5,body:'private synthetic old'})),{status:'stored'});
 assert.deepEqual(cache.ingest(scope,deletion('old',{sourceRevision:2})),{status:'deleted'});
 assert.deepEqual(cache.ingest(scope,message('old',{sourceRevision:9,body:'must not resurrect'})),{status:'deleted'});
 assert.deepEqual(cache.ingest(scope,deletion('unknown')),{status:'deleted'});
 assert.deepEqual(cache.ingest(scope,message('unknown',{sourceRevision:1})),{status:'deleted'});
 assert.deepEqual(cache.ingest(scope,message('unknown',{sourceRevision:9})),{status:'deleted'});
 assert.deepEqual(cache.ingest(scope,deletion('unknown')),{status:'duplicate'});
 const raw=new DatabaseSync(path,{readOnly:true});
 try{assert.deepEqual(raw.prepare('SELECT body FROM telegram_history ORDER BY message_id').all().map(x=>x.body),[null,null]);}finally{raw.close();}
 cache.close();
 const reopened=openTelegramHistoryCache(path,'open-existing',h.deps);t.after(()=>reopened.close());
 const hidden=reopened.search(scope,query);assert.equal(hidden.status,'page');if(hidden.status==='page')assert.deepEqual(hidden.items,[]);
 assert.deepEqual(reopened.ingest(scope,message('old',{sourceRevision:200})),{status:'deleted'});
 h.now=deletionTime+RETENTION_MS;
 assert.deepEqual(reopened.maintenance(),{status:'ok'});
 assert.deepEqual(reopened.ingest(scope,message('old',{sourceRevision:200})),{status:'expired'});
 const purged=new DatabaseSync(path,{readOnly:true});
 try{assert.equal(purged.prepare('SELECT count(*) AS n FROM telegram_history').get()?.n,0);}finally{purged.close();}
});

test('bounded rows fail closed; unknown delete capacity creates persisted scoped or global suppression until expiry',linux,async t=>{
 const {cache,h,path,openTelegramHistoryCache,RETENTION_MS}=await fresh(t,{rowsPerScope:1,rowsStore:2,barriers:1});
 assert.deepEqual(cache.ingest(scope,message()),{status:'stored'});
 assert.deepEqual(cache.ingest(scope,message('extra')),{status:'capacity'});
 assert.deepEqual(cache.ingest(scope,deletion('unknown')),{status:'guarded'});
 assert.deepEqual(cache.search(scope,query),{status:'suppressed'});
 assert.deepEqual(cache.ingest(scope,message('unknown',{sourceRevision:3})),{status:'suppressed'});
 assert.deepEqual(cache.ingest(scope,deletion('msg1')),{status:'deleted'});
 const other={...scope,topicId:'topic2'};h.current=other;
 assert.deepEqual(cache.ingest(other,message('other',{capturedScope:other})),{status:'stored'});
 assert.deepEqual(cache.ingest(other,deletion('missing',{capturedScope:other})),{status:'guarded'});
 assert.deepEqual(cache.search(other,query),{status:'suppressed'});
 cache.close();
 const reopened=openTelegramHistoryCache(path,'open-existing',h.deps);t.after(()=>reopened.close());
 h.current=scope;assert.deepEqual(reopened.search(scope,query),{status:'suppressed'});
 h.now=NOW-1000+RETENTION_MS;
 assert.deepEqual(reopened.maintenance(),{status:'ok'});
 assert.deepEqual(reopened.ingest(scope,message('unknown',{sourceRevision:9})),{status:'expired'});
 const empty=reopened.search(scope,query);assert.equal(empty.status,'page');if(empty.status==='page')assert.deepEqual(empty.items,[]);
});

const worker=fileURLToPath(new URL('./worker.ts',import.meta.url));
function processEvent(path:string,operation:string){
 const child=spawn(process.execPath,[worker,path,operation],{stdio:['pipe','pipe','pipe']});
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
test('actual two-process racing delete and edit cannot resurrect; restart and crash recovery',linux,async t=>{
 const {cache,path,h,openTelegramHistoryCache}=await fresh(t);
 assert.deepEqual(cache.ingest(scope,message()),{status:'stored'});
 const abort=processEvent(path,'abort');t.after(()=>abort.stop());await abort.ready;abort.go();await abort.done;
 const unchanged=cache.search(scope,query);assert.equal(unchanged.status,'page');if(unchanged.status==='page')assert.equal(unchanged.items[0].body,'Synthetic text');
 const a=processEvent(path,'edit'),b=processEvent(path,'delete');t.after(()=>{a.stop();b.stop();});
 await Promise.all([a.ready,b.ready]);a.go();b.go();
 const [edit,del]=(await Promise.all([a.done,b.done])).map(x=>JSON.parse(x));
 assert.ok(['stored','deleted'].includes(edit.status));assert.equal(del.status,'deleted');
 cache.close();
 const reopened=openTelegramHistoryCache(path,'open-existing',h.deps);t.after(()=>reopened.close());
 const result=reopened.search(scope,query);assert.equal(result.status,'page');if(result.status==='page')assert.deepEqual(result.items,[]);
 assert.deepEqual(reopened.ingest(scope,message('msg1',{sourceRevision:4})),{status:'deleted'});
});

test('invalid scope, malformed normalized content and unsafe DB files reject; exact foreign bytes preserved',linux,async t=>{
 const {dir,path,cache,openTelegramHistoryCache,h}=await fresh(t);
 for(const input of [{...message(),body:'x'.repeat(4097)},{...message(),body:'\u0000'},{...message(),body:'\ud800'},
  {...message(),sourceRevision:0},{...message(),sourceRevision:Number.MAX_SAFE_INTEGER+1},{...message(),sentAtMs:-1},{...message(),sentAtMs:253402300800000},{...message(),token:'forbidden'},
  {...deletion(),body:'forbidden'},{...message(),capturedScope:null}]){
   assert.deepEqual(cache.ingest(scope,input),{status:'invalid'});
 }
 assert.deepEqual(cache.search({...scope,visibilityRevision:0},query),{status:'denied'});
 assert.deepEqual(cache.search(scope,{query:'x'.repeat(257),limit:2}),{status:'invalid'});
 assert.deepEqual(cache.search(scope,{query:'',limit:1,cursor:{sentAtMs:NOW,messageId:'x',fingerprint:'wrong'}}),{status:'invalid'});
 const foreign=join(dir,'foreign.sqlite');
 const raw=new DatabaseSync(foreign);raw.exec("CREATE TABLE sqliteUserData(x TEXT); INSERT INTO sqliteUserData VALUES ('untouched')");raw.close();chmodSync(foreign,0o600);
 const intact=readFileSync(foreign),names=readdirSync(dir).sort();
 assert.throws(()=>openTelegramHistoryCache(foreign,'open-existing',h.deps),/Dedicated private/);
 assert.throws(()=>openTelegramHistoryCache(foreign,'create-new',h.deps),/Dedicated private/);
 assert.deepEqual(readFileSync(foreign),intact);assert.deepEqual(readdirSync(dir).sort(),names);
 cache.close();
 const linked=join(dir,'linked.sqlite');symlinkSync(path,linked);
 assert.throws(()=>openTelegramHistoryCache(linked,'open-existing',h.deps),/Dedicated private/);
 linkSync(path,join(dir,'hard.sqlite'));assert.throws(()=>openTelegramHistoryCache(path,'open-existing',h.deps),/Dedicated private/);
 const shared=join(dir,'shared');mkdirSync(shared,{mode:0o755});
 const outside=join(shared,'cache.sqlite');assert.throws(()=>openTelegramHistoryCache(outside,'create-new',h.deps),/Dedicated private/);assert.equal(existsSync(outside),false);
});

test('forged ownership and active foreign WAL drift rejected before mutation; unsafe sidecars refused',linux,async t=>{
 const {dir,path,cache,h,openTelegramHistoryCache}=await fresh(t);
 const {APPLICATION_ID}=await import('../storage.ts');
 const forged=join(dir,'forged.sqlite'),raw=new DatabaseSync(forged);
 raw.exec('PRAGMA application_id='+APPLICATION_ID+'; PRAGMA user_version=1; CREATE TABLE sqliteUserData(x TEXT)');raw.close();chmodSync(forged,0o600);
 const before=readFileSync(forged);assert.throws(()=>openTelegramHistoryCache(forged,'open-existing',h.deps),/Dedicated private/);assert.deepEqual(readFileSync(forged),before);
 cache.close();
 const active=new DatabaseSync(path);t.after(()=>active.close());
 active.exec("PRAGMA wal_autocheckpoint=0; CREATE TABLE unexpected(x TEXT); INSERT INTO unexpected VALUES('preserve')");
 const intact=readFileSync(path),wal=readFileSync(path+'-wal');
 assert.throws(()=>openTelegramHistoryCache(path,'open-existing',h.deps),/Dedicated private/);
 assert.deepEqual(readFileSync(path),intact);assert.deepEqual(readFileSync(path+'-wal'),wal);
 const clean=join(dir,'clean.sqlite');openTelegramHistoryCache(clean,'create-new',h.deps).close();
 const target=join(dir,'target');writeFileSync(target,'unrelated');
 symlinkSync(target,clean+'-wal');assert.throws(()=>openTelegramHistoryCache(clean,'open-existing',h.deps),/Dedicated private/);
 assert.equal(readFileSync(target,'utf8'),'unrelated');
});

test('actual committed process exits without response; exact retry deduplicates at restart',linux,async t=>{
 const {cache,path,h,openTelegramHistoryCache}=await fresh(t);
 assert.deepEqual(cache.ingest(scope,message()),{status:'stored'});
 const lost=processEvent(path,'lost');t.after(()=>lost.stop());
 await lost.ready;lost.go();assert.equal(await lost.done,'');
 cache.close();
 const reopened=openTelegramHistoryCache(path,'open-existing',h.deps);t.after(()=>reopened.close());
 assert.deepEqual(reopened.ingest(scope,message('msg1',{sourceRevision:3,body:'later edit'})),{status:'duplicate'});
 const result=reopened.search(scope,query);assert.equal(result.status,'page');
 if(result.status==='page'){assert.equal(result.items[0].sourceRevision,3);assert.equal(result.items[0].body,'later edit');}
 const {openHistoryDatabase}=await import('../storage.ts');
 const db=openHistoryDatabase(path,'open-existing');
 try{assert.equal(db.prepare('PRAGMA main.journal_mode').get()?.journal_mode,'wal');
 assert.equal(db.prepare('PRAGMA main.synchronous').get()?.synchronous,2);
 assert.equal(db.prepare('PRAGMA main.secure_delete').get()?.secure_delete,1);}finally{db.close();}
});
