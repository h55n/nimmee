import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {createQuestionFixture} from './host.ts';

const a={id:'fixture-owner',workspace:'fixture-workspace',task:'routine-task'},other={...a,id:'fixture-outsider'},otherTask={...a,task:'different-task'},otherWorkspace={...a,workspace:'other-workspace'};
const question={workspace:a.workspace,task:a.task,id:'question-one',revision:'1',prompt:'Choose report time',kind:'choice',choices:[{id:'morning',label:'Morning'},{id:'evening',label:'Evening'}]};
function dbTest(fn:(db:DatabaseSync)=>void|Promise<void>){return async()=>{const db=new DatabaseSync(':memory:');try{await fn(db);}finally{db.close();}};}
test('actual shared model review is mandatory; cancel and foreign scopes have no effect',dbTest(async db=>{
 const f=createQuestionFixture(db);f.provision(a,question);const s=f.openSession(a);
 assert.throws(()=>s.select(otherTask,question.id));assert.throws(()=>s.select(otherWorkspace,question.id));
 assert.throws(()=>f.openSession(other).select(a,question.id));
 assert.equal(s.select(a,question.id).kind,'pending');assert.equal(await s.confirm(),false);s.edit('unknown');assert.equal(s.review(),false);
 s.edit('morning');assert.equal(s.review(),true);assert.equal(s.cancel(),true);assert.equal(await s.confirm(),false);
 assert.equal(db.prepare('SELECT count(*) AS n FROM fixture_receipts').get()?.n,0);
 assert.equal(s.review(),true);assert.equal(await s.confirm(),true);assert.equal(s.state().mode,'recorded');
 assert.equal(s.refresh().kind,'recorded');assert.equal(await s.confirm(),false);
 assert.equal(db.prepare('SELECT count(*) AS n FROM fixture_receipts').get()?.n,1);
}));
test('competing hosts on same revision record one canonical answer; mismatch stays unconfirmed',dbTest(async db=>{
 const f=createQuestionFixture(db);f.provision(a,question);
 const x=f.openSession(a),y=f.openSession(a),z=f.openSession(a);
 for(const s of [x,y,z])s.select(a,question.id);
 x.edit('morning');y.edit('morning');z.edit('evening');
 for(const s of [x,y,z])assert.equal(s.review(),true);
 await Promise.all([x.confirm(),y.confirm(),z.confirm()]);
 assert.equal(x.state().mode,'recorded');assert.equal(y.state().mode,'recorded');assert.equal(z.state().mode,'unconfirmed');
 const receipt=f.read(a,question.id);assert.equal(receipt.kind,'recorded');if(receipt.kind==='recorded')assert.deepEqual(receipt.receipt.answer,{kind:'choice',choiceId:'morning'});
 assert.equal(db.prepare('SELECT count(*) AS n FROM fixture_receipts').get()?.n,1);
}));
test('revision drift, revoke, offline and scope changes reject stale reviews',dbTest(async db=>{
 const f=createQuestionFixture(db);f.provision(a,question);const s=f.openSession(a);
 s.select(a,question.id);s.edit('morning');s.review();f.provision(a,{...question,revision:'2'});await s.confirm();assert.equal(s.state().mode,'unconfirmed');
 s.refresh();s.edit('morning');s.review();s.setOnline(false);assert.equal(await s.confirm(),false);assert.throws(()=>s.select(a,question.id));s.setOnline(true);
 s.select(a,question.id);s.edit('morning');s.review();assert.throws(()=>s.select(otherWorkspace,question.id));assert.equal(await s.confirm(),false);
 s.select(a,question.id);s.edit('morning');s.review();f.revoke(a,question.id);await s.confirm();assert.equal(s.state().mode,'unconfirmed');
 assert.throws(()=>f.read(a,question.id));assert.equal(db.prepare('SELECT count(*) AS n FROM fixture_receipts').get()?.n,0);
}));
test('exact typed text persists, no arbitrary tool authority or live resume surface',dbTest(async db=>{
 const f=createQuestionFixture(db);f.provision(a,{...question,kind:'text'});const s=f.openSession(a);s.select(a,question.id);
 s.edit('  Answer for routine  ');assert.equal(s.review(),true);await s.confirm();const view=f.read(a,question.id);
 assert.equal(view.kind,'recorded');if(view.kind==='recorded')assert.deepEqual(view.receipt.answer,{kind:'text',text:'Answer for routine'});
 assert(!('resume' in s));assert(!('grant' in s));assert(!('dispatch' in s));
}));
test('committed response lost, independent process restart recovers without an automatic resume',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'nimmee-499-fixture-')),path=join(dir,'questions.sqlite');let db:DatabaseSync|undefined;
 try{db=new DatabaseSync(path);const f=createQuestionFixture(db);f.provision(a,question);
 const s=f.openSession(a,async()=>{throw Error('fixture response lost');});s.select(a,question.id);s.edit('morning');s.review();await s.confirm();assert.equal(s.state().mode,'unconfirmed');assert.equal(await s.confirm(),false);db.close();db=undefined;
 const child=spawnSync(process.execPath,['--experimental-strip-types',fileURLToPath(new URL('./restart.mjs',import.meta.url)),path],{encoding:'utf8',timeout:10000});assert.equal(child.status,0,child.stderr);assert.match(child.stdout,/Fresh process recovered original scoped receipt/);
 db=new DatabaseSync(path);const restarted=createQuestionFixture(db);assert.throws(()=>restarted.read(other,question.id));const r=restarted.read(a,question.id);assert.equal(r.kind,'recorded');
 assert.equal(db.prepare('SELECT count(*) AS n FROM fixture_receipts').get()?.n,1);
 }finally{db?.close();rmSync(dir,{recursive:true,force:true});}
});
test('held response discarded after scope switch; same actor must explicitly read current receipt',dbTest(async db=>{
 const f=createQuestionFixture(db);f.provision(a,question);let release:()=>void=()=>{};
 const hold=new Promise<void>(resolve=>{release=resolve;});
 const s=f.openSession(a,()=>hold);s.select(a,question.id);s.edit('morning');s.review();const result=s.confirm();
 assert.throws(()=>s.select(otherTask,question.id));release();assert.equal(await result,false);assert.equal(s.state().mode,'empty');
 assert.equal(s.select(a,question.id).kind,'recorded');assert.equal(await s.confirm(),false);
}));
test('two independent process hosts begin with the same question; divergent answers settle exactly one canonical receipt',async()=>{
 const {spawn}=await import('node:child_process');const dir=mkdtempSync(join(tmpdir(),'nimmee-499-race-')),path=join(dir,'questions.sqlite');
 const db=new DatabaseSync(path);const f=createQuestionFixture(db);f.provision(a,question);db.close();
 const script=fileURLToPath(new URL('./compete.mjs',import.meta.url));
 const children=[spawn(process.execPath,['--experimental-strip-types',script,path,'morning'],{stdio:['pipe','pipe','pipe']}),spawn(process.execPath,['--experimental-strip-types',script,path,'evening'],{stdio:['pipe','pipe','pipe']})];
 const reports=children.map(child=>{
  let stdout='',stderr='';let ready=()=>{};const signal=new Promise<void>(resolve=>{ready=resolve;});child.stdout.on('data',buf=>{stdout+=buf.toString();if(stdout.includes('ready'))ready();});child.stderr.on('data',buf=>{stderr+=buf.toString();});
  const done=new Promise<string>((resolve,reject)=>child.on('close',code=>code===0?resolve(stdout):reject(Error(stderr||'Child failed'))));
  return {signal,done};
 });
 try{
  const deadline=AbortSignal.timeout(12000);
  const abort=new Promise<never>((_,reject)=>deadline.addEventListener('abort',()=>reject(Error('Race fixture deadline')),{once:true}));
  await Promise.race([Promise.all(reports.map(r=>r.signal)),abort]);
  for(const child of children)child.stdin.end('go');
  const outputs=await Promise.race([Promise.all(reports.map(r=>r.done)),abort]);
  assert.equal(outputs.filter(v=>v.split('\n').includes('recorded')).length,1);
  assert.equal(outputs.filter(v=>v.split('\n').includes('unconfirmed')).length,1);
  const check=new DatabaseSync(path);try{const view=createQuestionFixture(check).read(a,question.id);assert.equal(view.kind,'recorded');assert.equal(check.prepare('SELECT count(*) AS n FROM fixture_receipts').get()?.n,1);}finally{check.close();}
 }finally{for(const child of children)if(child.exitCode===null)child.kill();await Promise.allSettled(reports.map(r=>r.done));rmSync(dir,{recursive:true,force:true});}
});
test('failed refresh after revoked actor clears prior prompt and unsubmitted draft',dbTest(async db=>{
 const f=createQuestionFixture(db);f.provision(a,question);const s=f.openSession(a);
 s.select(a,question.id);s.edit('morning');s.review();f.revoke(a,question.id);
 assert.throws(()=>s.refresh());
 assert.equal(s.state().mode,'empty');assert.equal(s.state().question,undefined);assert.equal(s.state().draft,'');
 assert.equal(await s.confirm(),false);assert.equal(db.prepare('SELECT count(*) AS n FROM fixture_receipts').get()?.n,0);
}));
test('held reply revoked before receipt display is not visible and explicit refresh fails closed',dbTest(async db=>{
 const f=createQuestionFixture(db);f.provision(a,question);let release:()=>void=()=>{};
 const hold=new Promise<void>(resolve=>{release=resolve;});const s=f.openSession(a,()=>hold);
 s.select(a,question.id);s.edit('morning');s.review();const sent=s.confirm();f.revoke(a,question.id);
 assert.throws(()=>s.refresh());release();
 assert.equal(await sent,false);assert.equal(s.state().question,undefined);assert.equal(s.state().mode,'empty');
 assert.equal(db.prepare('SELECT count(*) AS n FROM fixture_receipts').get()?.n,1);
}));
test('repeated online signal is inert; genuine disconnect discards reviewed answer',dbTest(async db=>{
 const f=createQuestionFixture(db);f.provision(a,question);const s=f.openSession(a);
 s.select(a,question.id);s.edit('morning');s.review();s.setOnline(true);
 assert.equal(s.state().mode,'review');assert.equal(await s.confirm(),true);assert.equal(s.state().mode,'recorded');
 const next={...question,revision:'2'};f.provision(a,next);s.select(a,question.id);s.edit('evening');s.review();
 s.setOnline(false);s.setOnline(false);assert.equal(s.state().mode,'empty');assert.equal(await s.confirm(),false);
 s.setOnline(true);assert.equal(s.state().mode,'empty');assert.equal(db.prepare('SELECT count(*) AS n FROM fixture_receipts').get()?.n,1);
}));
