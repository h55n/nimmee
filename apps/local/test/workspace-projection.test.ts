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
