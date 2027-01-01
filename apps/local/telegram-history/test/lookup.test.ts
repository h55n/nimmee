import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test,type TestContext} from 'node:test';
import {NOW,scope,message,deletion,harness} from './fixture.ts';
import {openTelegramHistoryCache,RETENTION_MS,type HostDependencies,type HistoryScope} from '../index.ts';

const linux={skip:process.platform!=='linux'};
const missing={status:'missing'},denied={status:'denied'},unavailable={status:'unavailable'};
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
function fixture(t:TestContext,limits?:HostDependencies['limits']){
  const path=join(mkdtempSync(join(tmpdir(),'nimmee-telegram-lookup-')),'history.sqlite'),h=harness(limits);
  let cache=openTelegramHistoryCache(path,'create-new',h.deps);
  t.after(()=>cache.close());
  return {path,h,get cache(){return cache;},reopen(){cache.close();cache=openTelegramHistoryCache(path,'open-existing',h.deps);}};
}
function readRows(path:string){
  const db=new DatabaseSync(path,{readOnly:true});
  try{return sha(JSON.stringify([
    db.prepare('SELECT workspace_id,scope_key,message_id,sent_at_ms,source_revision,state,CAST(body AS BLOB) AS body_bytes FROM main.telegram_history ORDER BY 1,2,3').all(),
    db.prepare('SELECT * FROM main.telegram_cache_clock ORDER BY 1').all(),
    db.prepare('SELECT * FROM main.telegram_history_barrier ORDER BY 1,2').all(),
  ]));}
  finally{db.close();}
}
function lookups(t:TestContext){
  const statements:string[]=[];
  const original=DatabaseSync.prototype.prepare;
  t.mock.method(DatabaseSync.prototype,'prepare',function(this:DatabaseSync,sql:string){
    const statement=original.call(this,sql);
    if(/^SELECT .* FROM main\.telegram_history WHERE /i.test(sql)){
      const get=statement.get;
      t.mock.method(statement,'get',function(this:typeof statement,...args:Parameters<typeof get>){
        const row=get.apply(this,args);statements.push(sql);return row;
      });
    }
    return statement;
  });
  return statements;
}

test('known older ID resolves current edited exact item after reopen using indexed primary key only',linux,t=>{
  const f=fixture(t),selected=message('older',{sentAtMs:NOW-2000,body:'Initial fixture'});
  assert.deepEqual(f.cache.ingest(scope,selected),{status:'stored'});
  assert.deepEqual(f.cache.ingest(scope,message('latest',{body:'UNSELECTED_SYNTHETIC_HISTORY_CANARY'})),{status:'stored'});
  assert.deepEqual(f.cache.ingest(scope,{...selected,sourceRevision:2,body:'Edited\r\nनमस्ते 😃'}),{status:'stored'});
  f.reopen();
  const page=f.cache.search(scope,{query:'',limit:1});assert.equal(page.status,'page');
  if(page.status!=='page')return assert.fail();assert.deepEqual(page.items.map(x=>x.messageId),['latest']);
  const before=readRows(f.path),sql=lookups(t),result=f.cache.lookup(scope,'older');
  assert.equal(result.status,'found');if(result.status!=='found')return assert.fail();
  assert.deepEqual(Object.keys(result).sort(),['item','retentionCutoffMs','status']);
  assert.deepEqual(Object.keys(result.item).sort(),['body','messageId','senderId','sentAtMs','sourceRevision']);
  assert.ok(Object.isFrozen(result)&&Object.isFrozen(result.item));
  assert.equal(result.item.messageId,'older');assert.equal(result.item.senderId,scope.senderId);assert.equal(result.item.sourceRevision,2);
  assert.equal(result.item.sentAtMs,selected.sentAtMs);assert.ok(sha(result.item.body)===sha('Edited\r\nनमस्ते 😃'));
  assert.equal(result.retentionCutoffMs,NOW-RETENTION_MS);assert.equal(sql.length,1);
  const db=new DatabaseSync(f.path,{readOnly:true});
  try{
    const plan=db.prepare('EXPLAIN QUERY PLAN '+sql[0]).all(scope.workspaceId,JSON.stringify(scope),'older',NOW-RETENTION_MS,NOW);
    assert.equal(plan.length,1);assert.match(String(plan[0].detail),/SEARCH (?:main\.)?telegram_history USING PRIMARY KEY \(workspace_id=\? AND scope_key=\? AND message_id=\?\)/);
    assert.doesNotMatch(String(plan[0].detail),/SCAN|TEMP B-TREE/i);
  }finally{db.close();}
  assert.equal(readRows(f.path),before);assert.equal(f.cache.search(scope,{query:'',limit:1}).status,'page');
});

test('current exact scope isolates same IDs and foreign-only or nonexistent IDs return identical missing',linux,t=>{
  const f=fixture(t);assert.deepEqual(f.cache.ingest(scope,message('same',{body:'Base selected'})),{status:'stored'});
  const scopes:HistoryScope[]=[{...scope,workspaceId:'w2'},{...scope,hostId:'h2'},{...scope,memberId:'m2'},{...scope,installationId:'i2'},
    {...scope,chatId:'other-chat'},{...scope,topicId:'other-topic'},{...scope,topicId:null},{...scope,senderId:'other-sender'},
    {...scope,chatGeneration:2},{...scope,bindingGeneration:2},{...scope,visibilityRevision:2}];
  for(const [i,other] of scopes.entries()){
    assert.deepEqual(f.cache.lookup(other,'same'),denied);f.h.current=other;
    assert.deepEqual(f.cache.lookup(scope,'same'),denied);assert.deepEqual(f.cache.lookup(other,'same'),missing);
    assert.deepEqual(f.cache.ingest(other,message('same',{capturedScope:other,body:'Other normalized fixture '+i})),{status:'stored'});
    assert.deepEqual(f.cache.ingest(other,message('only-foreign-'+i,{capturedScope:other})),{status:'stored'});
    const found=f.cache.lookup(other,'same');assert.equal(found.status,'found');if(found.status!=='found')return assert.fail();
    assert.equal(found.item.senderId,other.senderId);assert.ok(sha(found.item.body)===sha('Other normalized fixture '+i));
    f.h.current=scope;assert.deepEqual(f.cache.lookup(scope,'only-foreign-'+i),missing);
    const base=f.cache.lookup(scope,'same');assert.equal(base.status,'found');if(base.status!=='found')return assert.fail();assert.ok(sha(base.item.body)===sha('Base selected'));
  }
  assert.deepEqual(f.cache.lookup(scope,'nonexistent'),missing);
});

test('deleted, expired and future rows cannot expose text and trusted clock rollback after reopen cannot revive',linux,t=>{
  const f=fixture(t),cutoff=NOW-RETENTION_MS;
  assert.deepEqual(f.cache.ingest(scope,message('edge',{sentAtMs:cutoff+1})),{status:'stored'});
  assert.deepEqual(f.cache.ingest(scope,message('removed')), {status:'stored'});
  assert.deepEqual(f.cache.ingest(scope,deletion('removed')), {status:'deleted'});
  assert.deepEqual(f.cache.ingest(scope,message('removed',{sourceRevision:99})), {status:'deleted'});
  assert.deepEqual(f.cache.lookup(scope,'removed'),missing);assert.equal(f.cache.lookup(scope,'edge').status,'found');
  const raw=new DatabaseSync(f.path);try{
    raw.prepare('INSERT INTO main.telegram_history VALUES (?,?,?,?,?,?,?)').run(scope.workspaceId,JSON.stringify(scope),'future',NOW+1,1,'visible','Synthetic future');
  }finally{raw.close();}
  assert.deepEqual(f.cache.lookup(scope,'future'),missing);
  f.h.now=NOW+1;assert.deepEqual(f.cache.lookup(scope,'edge'),missing);f.reopen();f.h.now=NOW-1000;
  assert.deepEqual(f.cache.lookup(scope,'edge'),missing);assert.deepEqual(f.cache.lookup(scope,'removed'),missing);
  assert.deepEqual(f.cache.ingest(scope,message('edge',{sentAtMs:cutoff+1})),{status:'expired'});
  f.h.now=Number.NaN;assert.deepEqual(f.cache.lookup(scope,'removed'),unavailable);
});

test('existing scoped then global unknown-delete suppression hides known targets and misses without distinction',linux,t=>{
  const f=fixture(t,{rowsPerScope:1,rowsStore:2,barriers:1});
  assert.deepEqual(f.cache.ingest(scope,message('known')), {status:'stored'});
  assert.equal(f.cache.lookup(scope,'known').status,'found');assert.deepEqual(f.cache.ingest(scope,deletion('absent')), {status:'guarded'});
  assert.deepEqual(f.cache.lookup(scope,'known'),missing);assert.deepEqual(f.cache.lookup(scope,'nonexistent'),missing);
  assert.equal(f.cache.search(scope,{query:'',limit:10}).status,'suppressed');
  const other={...scope,topicId:'other'};f.h.current=other;
  assert.deepEqual(f.cache.ingest(other,message('same-known',{capturedScope:other})),{status:'stored'});
  assert.equal(f.cache.lookup(other,'same-known').status,'found');
  assert.deepEqual(f.cache.ingest(other,deletion('other-absent',{capturedScope:other})),{status:'guarded'});
  f.reopen();assert.deepEqual(f.cache.lookup(other,'same-known'),missing);assert.deepEqual(f.cache.lookup(other,'nonexistent'),missing);
  f.h.current=scope;assert.deepEqual(f.cache.lookup(scope,'known'),missing);
});

test('current read scope required before selected SQL and after actual lookup through final disclosure',linux,t=>{
  const f=fixture(t);assert.deepEqual(f.cache.ingest(scope,message('known')), {status:'stored'});
  const sql=lookups(t);f.h.allowRead=false;assert.deepEqual(f.cache.lookup(scope,'known'),denied);assert.equal(sql.length,0);
  f.h.allowRead=true;f.h.visible=false;assert.deepEqual(f.cache.lookup(scope,'known'),denied);assert.equal(sql.length,0);f.h.visible=true;
  for(const stage of [2,3,4]){
    let count=0;const before:number=sql.length;
    f.h.onResolve((_,op)=>{assert.equal(op,'read');count++;if(count===stage){assert.equal(sql.length-before,stage===2?0:1);return undefined;}return {scope,allowed:true,visible:true};});
    assert.deepEqual(f.cache.lookup(scope,'known'),denied);assert.equal(count,stage);
    assert.equal(sql.length-before,stage===2?0:1);
  }
  f.h.onResolve(()=>{throw new Error('private synthetic failure');});assert.deepEqual(f.cache.lookup(scope,'known'),denied);
  f.h.onResolve(()=>({scope,allowed:true,visible:true}));assert.equal(f.cache.lookup(scope,'known').status,'found');
  assert.deepEqual(f.cache.lookup(scope,'missing'),missing);
});

test('malformed scope or message ID is denied or invalid before any selected SQL',linux,t=>{
  const f=fixture(t);const sql=lookups(t);let getter=0;
  for(const input of [null,17,'','a'.repeat(97),' bad','msg\n','msg\u0000',"x' OR 1=1",{get id(){getter++;return 'msg1';}}])
    assert.deepEqual(f.cache.lookup(scope,input),{status:'invalid'});
  const bad={...scope,get chatId(){getter++;return scope.chatId;}};
  assert.deepEqual(f.cache.lookup(bad,'msg1'),denied);assert.deepEqual(f.cache.lookup({...scope,extra:true},'msg1'),denied);
  assert.equal(getter,0);assert.equal(sql.length,0);
});

test('exact stored body bytes reject literal NUL and invalid UTF-8 without silently truncating or replacing',linux,t=>{
  const f=fixture(t),max='é'.repeat(2048);
  assert.deepEqual(f.cache.ingest(scope,message('max',{body:max})),{status:'stored'});
  const valid=f.cache.lookup(scope,'max');assert.equal(valid.status,'found');if(valid.status!=='found')return assert.fail();assert.ok(sha(valid.item.body)===sha(max));
  for(const record of ['nul','invalid-utf8'])assert.deepEqual(f.cache.ingest(scope,message(record)),{status:'stored'});
  const db=new DatabaseSync(f.path);try{
    const stmt=db.prepare('UPDATE main.telegram_history SET body=CAST(? AS TEXT) WHERE message_id=?');
    stmt.run(Buffer.from([97,0,98]),'nul');stmt.run(Buffer.from([0xc3,0x28]),'invalid-utf8');
  }finally{db.close();}
  const before=readRows(f.path);
  assert.deepEqual(f.cache.lookup(scope,'nul'),unavailable);assert.deepEqual(f.cache.lookup(scope,'invalid-utf8'),unavailable);
  assert.equal(readRows(f.path),before);assert.equal(f.cache.lookup(scope,'max').status,'found');
});
