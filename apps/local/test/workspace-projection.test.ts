import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {LocalJournal,type RunView} from '../src/journal.ts';
import {FakeNoteProvider} from '../src/fake-provider.ts';
import {JournalError} from '../src/database.ts';

const scope={workspace:'fixture-workspace',owner:'fixture-owner',thread:'fixture-thread',agent:'fixture-agent'};
const fixedTime=Date.parse('2026-01-01T00:00:00.000Z'),payload='Synthetic projection-only private note.';
const code=(expected:string)=>(error:unknown)=>error instanceof JournalError&&error.code===expected;
function body(id:string,agent=scope.agent){return {id,parts:[{kind:'text',text:payload}],mentions:[agent]};}
function fixture<T>(action:(f:{journal:LocalJournal;provider:FakeNoteProvider;file:string;setNow:(n:number)=>void;reopen:()=>LocalJournal})=>T):T{
  const dir=mkdtempSync(join(tmpdir(),'nimmee-projection-')),file=join(dir,'journal.sqlite');
  let now=fixedTime,journal:LocalJournal|undefined,provider:FakeNoteProvider|undefined;
  const open=()=>new LocalJournal(file,scope.workspace,scope.owner,{now:()=>now});
  try{
    journal=open();provider=new FakeNoteProvider(join(dir,'provider.sqlite'));
    const initial=journal;
    return action({journal:initial,provider,file,setNow:n=>{now=n;},reopen:()=>{journal?.close();journal=open();return journal;}});
  }finally{try{journal?.close();}finally{try{provider?.close();}finally{rmSync(dir,{recursive:true,force:true});}}}
}
function pending(journal:LocalJournal,provider:FakeNoteProvider,key:string,thread=scope.thread,agent=scope.agent){
  const run=journal.create(thread,'append-'+key,body('message-'+key,agent));
  return journal.advance(run.id,provider);
}
function contents(file:string){
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    const data=['run','events','command_receipt','binding'].map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all());
    return createHash('sha256').update(JSON.stringify(data)).digest('hex');
  }finally{db.close();}
}
function mutate(file:string,action:(db:DatabaseSync)=>void){
  const db=new DatabaseSync(file,{enableForeignKeyConstraints:true,enableDoubleQuotedStringLiterals:false});try{action(db);}finally{db.close();}
}
test('native projection is exact scoped pending metadata, immutable and read-only across reopen',()=>fixture(f=>{
  const {journal:j,provider:p}=f;
  const empty=j.pendingApprovalProjection(scope);
  assert.equal(empty.revision,'0');assert.deepEqual(empty.rows,[]);
  const otherThread=pending(j,p,'other-thread','other-fixture-thread');
  const otherAgent=pending(j,p,'other-agent',scope.thread,'other-fixture-agent');
  const current=pending(j,p,'current');
  assert.ok(current.approval);assert.equal(current.state,'waiting');
  j.create(scope.thread,'queued-later',body('queued-later'));
  const before=contents(f.file),projection=j.pendingApprovalProjection(scope);
  assert.equal(projection.observedAt,new Date(fixedTime).toISOString());
  assert.deepEqual(projection.rows,[{runId:current.id,approvalId:current.approval.id,digest:current.approval.digest,
    thread:scope.thread,agent:scope.agent,version:current.version,requestedAt:projection.observedAt,expiresAt:current.approval.expiresAt}]);
  assert.equal(JSON.stringify(projection).includes(payload),false);
  assert.ok(Object.isFrozen(projection)&&Object.isFrozen(projection.scope)&&Object.isFrozen(projection.rows)&&Object.isFrozen(projection.rows[0]));
  assert.equal(j.pendingApprovalProjection({...scope,thread:'other-fixture-thread'}).rows[0]?.runId,otherThread.id);
  assert.equal(j.pendingApprovalProjection({...scope,agent:'other-fixture-agent'}).rows[0]?.runId,otherAgent.id);
  assert.throws(()=>j.pendingApprovalProjection({...scope,owner:'other-owner'}),code('not_found'));
  assert.throws(()=>j.pendingApprovalProjection({...scope,workspace:'other-workspace'}),code('not_found'));
  assert.throws(()=>j.assertRunScope(scope,otherThread.id),code('not_found'));
  assert.throws(()=>j.assertRunScope(scope,otherAgent.id),code('not_found'));
  assert.doesNotThrow(()=>j.assertRunScope(scope,current.id));
  assert.equal(contents(f.file),before);assert.equal(p.countNotes(),0);
  const reopened=f.reopen();assert.deepEqual(reopened.pendingApprovalProjection(scope),projection);
  assert.equal(contents(f.file),before);assert.equal(p.countNotes(),0);
  assert.deepEqual(reopened.get(current.id),current);
}));
test('expiry equality hides logical pending without mutation, invalid clock and future request fail closed',()=>fixture(f=>{
  const current=pending(f.journal,f.provider,'expires');
  assert.ok(current.approval);
  const before=contents(f.file);
  f.setNow(Date.parse(current.approval.expiresAt)-1);
  assert.equal(f.journal.pendingApprovalProjection(scope).rows.length,1);
  f.setNow(Date.parse(current.approval.expiresAt));
  assert.equal(f.journal.pendingApprovalProjection(scope).rows.length,0);
  assert.equal(contents(f.file),before);
  assert.deepEqual(f.journal.get(current.id),current);assert.equal(f.provider.countNotes(),0);
  for(const now of [fixedTime-1,-0,NaN,Infinity,253402300800000]){
    f.setNow(now);assert.throws(()=>f.journal.pendingApprovalProjection(scope),code('projection_unavailable'));
  }
  assert.equal(contents(f.file),before);
}));
test('complete native snapshot refuses missing duplicate or malformed exact pending metadata',()=>{
  const variants:((db:DatabaseSync,run:RunView)=>void)[]=[
    (db,run)=>{db.prepare("DELETE FROM events WHERE run_id=? AND kind='run.waiting'").run(run.id);},
    (db,run)=>{db.prepare("INSERT INTO events(workspace,run_id,id,at,kind,version,cause,detail) SELECT workspace,run_id,'duplicate-fixture',at,kind,version,cause,detail FROM events WHERE run_id=? AND kind='run.waiting'").run(run.id);},
    (db,run)=>{db.prepare("UPDATE events SET detail=? WHERE run_id=? AND kind='run.waiting'").run(JSON.stringify({reason:'approval',approvalId:'different-fixture'}),run.id);},
    (db,run)=>{const id=run.approval!.id;db.prepare("UPDATE events SET detail=? WHERE run_id=? AND kind='run.waiting'").run('{"reason":"approval","approvalId":"'+id+'","approvalId":"'+id+'"}',run.id);},
    (db,run)=>{db.prepare("UPDATE events SET at='not-time' WHERE run_id=? AND kind='run.waiting'").run(run.id);},
    (db,run)=>{db.prepare("UPDATE run SET approval_expiry='not-time' WHERE id=?").run(run.id);},
    (db,run)=>{db.prepare("UPDATE run SET approval_digest='not-digest' WHERE id=?").run(run.id);},
    (db,run)=>{db.prepare("UPDATE run SET effect='dispatching' WHERE id=?").run(run.id);},
    (db,run)=>{db.prepare("UPDATE run SET approval='approved' WHERE id=?").run(run.id);},
    (db,run)=>{db.prepare("UPDATE run SET state='queued' WHERE id=?").run(run.id);}
  ];
  for(const change of variants)fixture(f=>{
    const current=pending(f.journal,f.provider,'malformed');
    mutate(f.file,db=>change(db,current));
    const before=contents(f.file);
    assert.throws(()=>f.journal.pendingApprovalProjection(scope),code('projection_unavailable'));
    assert.equal(contents(f.file),before);assert.equal(f.provider.countNotes(),0);
  });
});
test('scope is strict detached own data and integer sentinel is exact at safe bound',()=>fixture(f=>{
  const current=pending(f.journal,f.provider,'numeric');
  mutate(f.file,db=>{
    db.prepare("UPDATE events SET version=9007199254740991,seq=9007199254740991 WHERE run_id=? AND kind='run.waiting'").run(current.id);
    db.prepare("UPDATE run SET version=9007199254740991 WHERE id=?").run(current.id);
  });
  const safe=f.journal.pendingApprovalProjection(scope);
  assert.equal(safe.revision,'9007199254740991');assert.equal(safe.rows[0]?.version,'9007199254740991');
  let calls=0;
  assert.throws(()=>f.journal.pendingApprovalProjection({...scope,get thread(){calls++;return scope.thread;}}),code('invalid_fields'));
  assert.throws(()=>f.journal.pendingApprovalProjection(new Proxy(scope,{ownKeys(){calls++;return Reflect.ownKeys(scope);}})),code('invalid_fields'));
  assert.throws(()=>f.journal.pendingApprovalProjection({...scope,extra:1}),code('invalid_fields'));
  assert.equal(calls,0);
  mutate(f.file,db=>{
    db.prepare("UPDATE events SET version=9007199254740992,seq=9007199254740992 WHERE run_id=? AND kind='run.waiting'").run(current.id);
    db.prepare("UPDATE run SET version=9007199254740992 WHERE id=?").run(current.id);
  });
  assert.throws(()=>f.journal.pendingApprovalProjection(scope),code('projection_unavailable'));
}));
test('100-row bound is complete at exact bound; abnormal 101st pending fixture row fails closed',()=>fixture(f=>{
  const current=pending(f.journal,f.provider,'cap');
  assert.ok(current.approval);
  const appendSyntheticRow=(db:DatabaseSync,index:number)=>{
    const id='synthetic-run-'+index,approval='synthetic-approval-'+index;
    db.prepare(`INSERT INTO run(workspace,id,message,body_hash,conversation,agent,state,version,generation,target,payload,
      approval_id,approval_digest,approval_expiry,approval,effect)
      SELECT workspace,?, ?,body_hash,conversation,agent,state,version,generation,target,payload,?,approval_digest,approval_expiry,approval,effect
      FROM run WHERE id=?`).run(id,'synthetic-message-'+index,approval,current.id);
    db.prepare("INSERT INTO events(workspace,run_id,id,at,kind,version,cause,detail) VALUES(?,?,?,?,?,?,?,?)")
      .run(scope.workspace,id,'synthetic-event-'+index,new Date(fixedTime).toISOString(),'run.waiting',Number(current.version),
        'synthetic-fixture',JSON.stringify({reason:'approval',approvalId:approval}));
  };
  mutate(f.file,db=>{db.exec('BEGIN');try{for(let i=1;i<100;i++)appendSyntheticRow(db,i);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}});
  const hundred=f.journal.pendingApprovalProjection(scope);assert.equal(hundred.rows.length,100);
  assert.equal(hundred.rows[0].runId,current.id);assert.equal(hundred.rows[99].runId,'synthetic-run-99');
  mutate(f.file,db=>appendSyntheticRow(db,100));
  assert.throws(()=>f.journal.pendingApprovalProjection(scope),code('projection_unavailable'));
  assert.equal(f.provider.countNotes(),0);
}));

test('anchored native history exact descending keyset survives new and foreign inserts and reopen, counts and reads unchanged',()=>fixture(f=>{
  const j=f.journal,ids:string[]=[];
  const empty=j.runHistoryProjection(scope);
  assert.equal(empty.anchorSeq,'0');assert.equal(empty.revision,'0');assert.deepEqual(empty.rows,[]);assert.equal(empty.nextCursor,null);
  for(let i=0;i<55;i++)ids.push(j.create(scope.thread,'history-key-'+i,body('history-message-'+i)).id);
  j.create('other-fixture-thread','history-other-thread',body('history-other-thread'));
  j.create(scope.thread,'history-other-agent',body('history-other-agent','other-fixture-agent'));
  const before=contents(f.file),first=j.runHistoryProjection(scope,null,20);
  assert.equal(first.anchorSeq,'55');assert.equal(first.revision,'55');
  assert.equal(first.agent.total,55);assert.deepEqual(first.agent.statusCounts,{queued:55,running:0,waiting:0,cancelled:0,succeeded:0,failed:0});
  assert.deepEqual(first.rows.map(row=>row.runId),ids.slice(35).reverse());
  assert.ok(first.rows.every(row=>row.version==='1'&&row.createdAt===row.stateChangedAt&&row.state==='queued'));
  assert.ok(Object.isFrozen(first)&&Object.isFrozen(first.rows)&&Object.isFrozen(first.rows[0])&&Object.isFrozen(first.agent.statusCounts));
  assert.equal(JSON.stringify(first).includes(payload),false);
  assert.equal(Object.hasOwn(first.rows[0],'receipt'),false);assert.equal(Object.hasOwn(first.rows[0],'digest'),false);
  assert.equal(contents(f.file),before);
  const added=j.create(scope.thread,'history-added',body('history-added'));
  assert.ok(first.nextCursor);
  const second=j.runHistoryProjection(scope,first.nextCursor,20);
  assert.deepEqual(second.rows.map(row=>row.runId),ids.slice(15,35).reverse());assert.equal(second.agent.total,55);
  assert.equal(second.anchorSeq,first.anchorSeq);assert.equal(second.revision,first.revision);
  assert.ok(second.nextCursor);
  const third=j.runHistoryProjection(scope,second.nextCursor,20);
  assert.deepEqual(third.rows.map(row=>row.runId),ids.slice(0,15).reverse());assert.equal(third.nextCursor,null);
  const afterInsert=contents(f.file);const reopened=f.reopen();
  assert.deepEqual(reopened.runHistoryProjection(scope,first.nextCursor,20),second);
  const previous=reopened.runHistoryProjection(scope,{anchorSeq:first.anchorSeq,revision:first.revision,beforeSeq:null},20);
  assert.deepEqual(previous,first);assert.equal(contents(f.file),afterInsert);
  const latest=reopened.runHistoryProjection(scope,null,50);
  assert.equal(latest.agent.total,56);assert.equal(latest.rows[0].runId,added.id);assert.equal(latest.rows.length,50);
  assert.ok(latest.nextCursor);assert.equal(reopened.runHistoryProjection(scope,latest.nextCursor,50).rows.length,6);
  const other=reopened.runHistoryProjection({...scope,thread:'other-fixture-thread'});
  assert.equal(other.agent.total,1);assert.throws(()=>reopened.runHistoryProjection({...scope,owner:'foreign-owner'}),code('not_found'));
  for(const cursor of [{...first.nextCursor,beforeSeq:'56'},{...first.nextCursor,anchorSeq:'56'},{...first.nextCursor,revision:'56'},
    {...first.nextCursor,beforeSeq:'01'},{...first.nextCursor,extra:true}]){
    assert.throws(()=>reopened.runHistoryProjection(scope,cursor,20),JournalError);
  }
  for(const limit of [0,51,1.5,-0])assert.throws(()=>reopened.runHistoryProjection(scope,null,limit),code('invalid_page'));
  reopened.cancel(ids[0],'off-page-cancel','1');
  assert.throws(()=>reopened.runHistoryProjection(scope,first.nextCursor,20),code('version_conflict'));
}));
test('original version-one creation survives requeue; same anchored version status and later actual reconciliation invalidate old window',()=>fixture(f=>{
  const first=pending(f.journal,f.provider,'history-review');
  assert.ok(first.approval);
  const created=f.journal.runHistoryProjection(scope);
  assert.equal(created.rows[0].createdSeq,'1');assert.equal(created.rows[0].version,'3');assert.equal(created.rows[0].state,'waiting');
  f.setNow(fixedTime+1000);
  const approved=f.journal.decide(first.id,'history-approve',first.version,first.approval.id,first.approval.digest,true);
  assert.equal(approved.state,'queued');
  const requeued=f.journal.runHistoryProjection(scope);
  assert.equal(requeued.rows[0].createdSeq,'1');assert.equal(requeued.rows[0].createdAt,new Date(fixedTime).toISOString());
  assert.equal(requeued.rows[0].stateChangedAt,new Date(fixedTime+1000).toISOString());assert.equal(requeued.rows[0].version,approved.version);
  assert.throws(()=>f.journal.runHistoryProjection(scope,{anchorSeq:created.anchorSeq,revision:created.revision,beforeSeq:null}),code('version_conflict'));
  const crash=new LocalJournal(f.file,scope.workspace,scope.owner,{now:()=>fixedTime+1000,
    fault(point){if(point==='after_dispatch_intent')throw Error('Synthetic interruption');}});
  try{assert.throws(()=>crash.advance(first.id,f.provider),/Synthetic interruption/);}finally{crash.close();}
  const running=f.journal.get(first.id);
  f.setNow(fixedTime+2000);
  const cancelled=f.journal.cancel(first.id,'history-cancel',running.version);
  const before=f.journal.runHistoryProjection(scope);
  assert.equal(before.rows[0].state,'cancelled');assert.equal(before.rows[0].version,cancelled.version);
  f.setNow(fixedTime+3000);
  f.journal.advance(first.id,f.provider);
  const reconciled=f.journal.runHistoryProjection(scope);
  assert.deepEqual(reconciled.rows,before.rows);assert.notEqual(reconciled.revision,before.revision);
  assert.equal(f.provider.countNotes(),0);
  assert.throws(()=>f.journal.runHistoryProjection(scope,{anchorSeq:before.anchorSeq,revision:before.revision,beforeSeq:null}),code('version_conflict'));
}));
test('history complete cohort rejects missing duplicate invalid event, unsupported state and unsafe exact integer metadata',()=>{
  const variants:((db:DatabaseSync,run:RunView)=>void)[]=[
    (db,run)=>{db.prepare("DELETE FROM events WHERE run_id=? AND version=1").run(run.id);},
    (db,run)=>{db.prepare("INSERT INTO events(workspace,run_id,id,at,kind,version,cause,detail) SELECT workspace,run_id,'duplicate-creation',at,kind,version,cause,detail FROM events WHERE run_id=? AND version=1").run(run.id);},
    (db,run)=>{db.prepare("DELETE FROM events WHERE run_id=? AND kind='run.waiting'").run(run.id);},
    (db,run)=>{db.prepare("UPDATE events SET at='bad-time' WHERE run_id=? AND kind='run.waiting'").run(run.id);},
    (db,run)=>{db.prepare("UPDATE events SET at='2025-12-31T23:59:59.999Z' WHERE run_id=? AND kind='run.waiting'").run(run.id);},
    (db,run)=>{db.prepare("UPDATE run SET state='cancelling' WHERE id=?").run(run.id);},
    (db,run)=>{db.prepare("UPDATE run SET version=9007199254740992 WHERE id=?").run(run.id);
      db.prepare("UPDATE events SET version=9007199254740992 WHERE run_id=? AND kind='run.waiting'").run(run.id);},
    (db,run)=>{db.prepare("UPDATE events SET seq=9007199254740992 WHERE run_id=? AND kind='run.waiting'").run(run.id);}
  ];
  for(const change of variants)fixture(f=>{
    const run=pending(f.journal,f.provider,'history-invalid');mutate(f.file,db=>change(db,run));
    assert.throws(()=>f.journal.runHistoryProjection(scope),code('projection_unavailable'));assert.equal(f.provider.countNotes(),0);
  });
  fixture(f=>{
    const run=pending(f.journal,f.provider,'history-max');mutate(f.file,db=>{
      db.prepare("UPDATE run SET version=9007199254740991 WHERE id=?").run(run.id);
      db.prepare("UPDATE events SET version=9007199254740991,seq=9007199254740991 WHERE run_id=? AND kind='run.waiting'").run(run.id);
    });
    const max=f.journal.runHistoryProjection(scope);
    assert.equal(max.revision,'9007199254740991');assert.equal(max.rows[0].version,'9007199254740991');
  });
});
test('history complete cohort cap 4096, 4097 sentinel; previously captured anchor excludes subsequent new run',()=>fixture(f=>{
  const seed=(db:DatabaseSync,from:number,to:number)=>{
    db.exec('BEGIN');
    try{
      const r=db.prepare("INSERT INTO run(workspace,id,message,body_hash,conversation,agent,state,version,target,payload) VALUES(?,?,?,?,?,?,'queued',1,?,?)");
      const e=db.prepare("INSERT INTO events(workspace,run_id,id,at,kind,version,cause,detail) VALUES(?,?,?,?, 'run.queued',1,?,?)");
      for(let i=from;i<=to;i++){
        const id='history-cap-run-'+i;r.run(scope.workspace,id,'history-cap-message-'+i,'fixture-hash',scope.thread,scope.agent,scope.thread,payload);
        e.run(scope.workspace,id,'history-cap-event-'+i,new Date(fixedTime).toISOString(),'fixture-seed',JSON.stringify({taskId:id,agentId:scope.agent,conversationId:scope.thread}));
      }
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
  };
  mutate(f.file,db=>seed(db,1,4096));
  const full=f.journal.runHistoryProjection(scope,null,50);
  assert.equal(full.agent.total,4096);assert.equal(full.rows.length,50);assert.equal(full.rows[0].createdSeq,'4096');assert.ok(full.nextCursor);
  mutate(f.file,db=>seed(db,4097,4097));
  assert.throws(()=>f.journal.runHistoryProjection(scope,null,50),code('projection_unavailable'));
  const next=f.journal.runHistoryProjection(scope,full.nextCursor,50);
  assert.equal(next.agent.total,4096);assert.equal(next.rows[0].createdSeq,'4046');assert.equal(next.rows.length,50);
}));
