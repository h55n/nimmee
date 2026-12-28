import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { RoutineScheduler, type Authority, type RoutineSpec } from './index.ts';

const owner:Authority=Object.freeze({workspaceId:'fixture-schedule-workspace',subjectId:'fixture-schedule-owner',role:'owner',revision:1});
const initialNow=Date.parse('2026-12-28T00:00:00.000Z'),date='2027-01-02',routineId='fixture-paused-routine';
const invalidMessage='Unsupported or invalid calendar preview input';
const skip=Object.freeze({kind:'skip'}),catchUp=Object.freeze({kind:'catch-up',graceSeconds:60,limit:2});
const spec=(rule:unknown,missed:unknown=skip):RoutineSpec=>({rule,timeZone:'UTC',missed});
const computed=(nextRead:()=>number)=>{const rule={kind:'once',date,time:'09:00'};Object.defineProperty(rule,'time',{enumerable:true,get(){return nextRead()===1?'09:00':'11:00';}});return rule;};
function fixture(){
  const path=join(mkdtempSync(join(tmpdir(),'nimmee-schedule-rule-observation-')),'routine.sqlite');let now=initialNow;
  const open=()=>new RoutineScheduler(path,{clock:()=>now,authorize:s=>s.role==='owner'&&s.workspaceId===owner.workspaceId&&s.subjectId===owner.subjectId&&s.revision===owner.revision});
  let service:RoutineScheduler|null=open();function close(){const prior=service;service=null;prior?.close();}
  function evidence(){const db=new DatabaseSync(path,{readOnly:true});try{
    const rows=[db.prepare('SELECT * FROM workspace_clock ORDER BY workspace').all(),db.prepare('SELECT * FROM routine ORDER BY workspace,id').all(),db.prepare('SELECT * FROM revision ORDER BY workspace,routine,number').all(),db.prepare('SELECT * FROM occurrence ORDER BY number').all(),db.prepare('SELECT * FROM outbox ORDER BY number').all()];
    return {counts:rows.map(list=>list.length),floor:db.prepare('SELECT floor_ms FROM workspace_clock WHERE workspace=?').get(owner.workspaceId)?.floor_ms??null,digest:createHash('sha256').update(JSON.stringify(rows)).digest('hex')};
  }finally{db.close();}}
  return {get service(){if(!service)throw new Error('Fixture closed');return service;},setNow(value:number){now=value;},reopen(){close();service=open();},evidence,close};
}

test('computed rule cannot return a reviewed occurrence from a different observation',()=>{
  const f=fixture();try{const before=f.evidence();let reads=0,outcome='accepted',firstOccurrence=false;
    try{const preview=f.service.preview(owner,spec(computed(()=>++reads)));firstOccurrence=preview.occurrences[0]?.utc==='2027-01-02T09:00:00.000Z';}catch(error){outcome=error instanceof RangeError?error.message:'unexpected-error';}
    assert.equal(outcome,invalidMessage,`Computed rule must reject; reads ${reads}, returned first observed occurrence ${firstOccurrence}`);assert.equal(reads,0);assert.deepEqual(f.evidence(),before);assert.deepEqual(before.counts,[0,0,0,0,0]);
  }finally{f.close();}
});

for(const [name,make] of [
  ['non-enumerable rule field',()=>{const rule={kind:'once',date,time:'09:00'};Object.defineProperty(rule,'time',{value:'09:00',enumerable:false});return rule;}],
  ['proxy rule wrapper',()=>new Proxy({kind:'once',date,time:'09:00'},{})],
] as const)test('malformed '+name+' is not a calendar observation',()=>{
  const f=fixture();try{const before=f.evidence();assert.throws(()=>f.service.preview(owner,spec(make())),{name:'RangeError',message:invalidMessage});assert.deepEqual(f.evidence(),before);}finally{f.close();}
});

test('computed edit cannot replace a paused synthetic revision or clock floor; valid exact edit remains available',()=>{
  const f=fixture();try{
    const initialRule=Object.freeze({kind:'once',date,time:'08:00'}),saved=f.service.save(owner,routineId,null,spec(initialRule),false);assert.equal(saved.revision,1);assert.equal(saved.enabled,false);assert.equal(saved.nextDue,null);const before=f.evidence();assert.deepEqual(before.counts,[1,1,1,0,0]);assert.equal(before.floor,initialNow);
    f.setNow(initialNow+60_000);let reads=0,outcome='saved';try{f.service.save(owner,routineId,1,spec(computed(()=>++reads),catchUp),false);}catch(error){outcome=error instanceof RangeError?error.message:'unexpected-error';}
    const observed=f.service.get(owner,routineId),later=observed.schedule.rule.kind==='once'&&observed.schedule.rule.time==='11:00';
    assert.equal(outcome,invalidMessage,`Computed replacement must reject; reads ${reads}, observed revision ${observed.revision}, stored later valid time ${later}`);assert.equal(reads,0);assert.deepEqual(observed,saved);assert.equal(observed.enabled,false);assert.equal(observed.nextDue,null);assert.deepEqual(f.evidence(),before);
    f.reopen();assert.deepEqual(f.service.get(owner,routineId),saved);assert.deepEqual(f.evidence(),before);
    const rule=Object.freeze(Object.assign(Object.create(null),{kind:'once',date,time:'11:00'})),good=spec(rule,catchUp);
    const preview=f.service.preview(owner,good);assert.equal(preview.occurrences[0]?.utc,'2027-01-02T11:00:00.000Z');assert.deepEqual(f.evidence(),before);
    const next=f.service.save(owner,routineId,1,good,false);assert.equal(next.revision,2);assert.equal(next.enabled,false);assert.equal(next.nextDue,null);assert.deepEqual(next.schedule,{rule:{kind:'once',date,time:'11:00'},timeZone:'UTC',missed:catchUp});
    const after=f.evidence();assert.deepEqual(after.counts,[1,1,2,0,0]);assert.equal(after.floor,initialNow+60_000);f.reopen();assert.deepEqual(f.service.get(owner,routineId),next);assert.deepEqual(f.service.preview(owner,next.schedule),preview);assert.deepEqual(f.service.history(owner,routineId),[]);assert.deepEqual(f.evidence(),after);
    assert.throws(()=>f.service.save(owner,routineId,1,good,false),/stale_revision/);assert.deepEqual(f.evidence(),after);
  }finally{f.close();}
});

test('all six existing owned plain or frozen rule variants retain exact paused preview and storage',()=>{
  const f=fixture();try{
    const rules=[{kind:'once',date,time:'09:00'},{kind:'interval',anchorUtc:'2026-12-28T00:00:00.000Z',everySeconds:60},{kind:'weekly',isoWeekday:1,time:'09:00'},{kind:'monthly',day:31,time:'09:00'},{kind:'last-day',time:'09:00'},{kind:'annual',month:2,day:29,time:'09:00'}];
    const policies=[skip,Object.freeze({kind:'latest',graceSeconds:45}),catchUp];
    for(const [index,value] of rules.entries()){
      const rule=index%2===0?Object.freeze(value):Object.freeze(Object.assign(Object.create(null),value)),missed=policies[index%policies.length],input=spec(rule,missed),id='fixture-rule-'+index;
      const preview=f.service.preview(owner,input);assert.ok(preview.occurrences.length>0);const saved=f.service.save(owner,id,null,input,false);assert.equal(saved.enabled,false);assert.equal(saved.nextDue,null);assert.deepEqual(saved.schedule.rule,value);assert.deepEqual(saved.schedule.missed,missed);assert.deepEqual(f.service.preview(owner,saved.schedule),preview);
    }
    const after=f.evidence();assert.deepEqual(after.counts,[1,6,6,0,0]);f.reopen();for(let i=0;i<rules.length;i++){const saved=f.service.get(owner,'fixture-rule-'+i);assert.equal(saved.enabled,false);assert.equal(saved.nextDue,null);assert.deepEqual(saved.schedule.rule,rules[i]);assert.deepEqual(f.service.history(owner,'fixture-rule-'+i),[]);}assert.deepEqual(f.evidence(),after);
  }finally{f.close();}
});
