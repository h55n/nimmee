import {planCloudAttempt} from '../cloud-admission/plan.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {runScheduled,recoverScheduled,SerializationAbort,type Scheduler} from './scheduler.ts';
import {fixture,command,now} from './scheduler-fixture.ts';

if (process.env.NIMMEE_DISPOSABLE!=='scheduled'||!process.env.PGHOST?.startsWith('/')) throw new Error('Private harness only');
const at="'"+new Date(now).toISOString()+"'::timestamptz";
const json=(v:unknown)=>"convert_from(decode('"+Buffer.from(JSON.stringify(v)).toString('hex')+"','hex'),'UTF8')::jsonb";
function sql(statement:string) {
  const result=spawnSync('psql',['-X','-qAt','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'],{
    input:"BEGIN ISOLATION LEVEL SERIALIZABLE; SET LOCAL ROLE ledger_worker; SET LOCAL nimmee.workspace_id='scheduled'; "+
      "SET LOCAL search_path=nimmee_billing,pg_catalog; SET LOCAL statement_timeout='4s'; SELECT "+statement+"; COMMIT;",
    encoding:'utf8',timeout:8000
  });
  if (result.status!==0) {
    if (/ERROR:\s+40001:/.test(result.stderr??'')) throw new SerializationAbort();
    throw new Error(result.stderr?.match(/scheduler_[a-z_]+/)?.[0]??'transaction failed');
  }
  return JSON.parse(result.stdout);
}

const ports:Scheduler={
  async lookup(c){return sql('scheduled_status('+json(c)+')');},
  async refresh(){
    const f=fixture();
    const counts=sql("jsonb_build_object('active',(SELECT count(*) FROM usage_hold WHERE state IN ('held','unknown')),"+
      "'week',(SELECT included_used+included_held FROM allowance WHERE id='w2'),"+
      "'month',(SELECT included_used+included_held FROM allowance WHERE id='m2'))");
    return {...f,usage:{...f.usage,activeRuns:counts.active,week:{...f.usage.week,used:counts.week},
      month:{...f.usage.month,used:counts.month}}};
  },
  async commit(c,p,slots){return sql('schedule_synthetic('+json(c)+','+json(p)+','+slots+','+at+')');},
  async executeSynthetic(ticket){
    const values=[2,4,6];
    writeFileSync('scheduled.json',JSON.stringify({hold:ticket.hold,account:ticket.account,
      receipt:'scheduled-receipt',actual:values.length,output:values.reduce((a,b)=>a+b,0)}),{flag:'wx'});
  },
  async recoverOne(workspace){
    assert.equal(workspace,command.workspace);
    return sql('reconcile_next('+at+')').recovered;
  }
};

if (process.argv[2]==='deliver') {
  const f=fixture();
  const estimate=planCloudAttempt(command,f.usage,f.request,f.registry,now);
  assert.equal(estimate.kind,'estimate');
  const submit=(p:unknown,instant:string)=>sql('schedule_synthetic('+json(command)+','+json(p)+',1,'+instant+')');
  assert.throws(()=>submit(estimate,at+" + interval '20 seconds'"),/scheduler_scope/);
  assert.throws(()=>submit({...estimate,workspace:'other'},at),/scheduler_scope/);
  assert.throws(()=>submit({...estimate,binding:{...estimate.binding,account:'other'}},at),/scheduler_scope/);
  assert.throws(()=>submit({...estimate,includedMicroUsd:10,prepaidMicroUsd:2},at),/scheduler_funding_changed/);
  assert.equal(sql("count(*) FROM usage_hold"),0);
  assert.equal(sql("count(*) FROM dispatch_outbox"),0);
  assert.equal(sql("included_held FROM allowance WHERE id='w2'"),0);
  assert.equal(await runScheduled(command,ports),'awaiting_receipt');
  assert.equal(await runScheduled(command,ports),'unknown');
  assert.deepEqual(submit(estimate,at+" + interval '1 day'"),{dispatch:false,state:'unknown'});
  await assert.rejects(runScheduled({...command,attempt:2},ports),/scheduler_conflict/);
  await assert.rejects(runScheduled({...command,intentDigest:'b'.repeat(64)},ports),/scheduler_conflict/);
  const second={...command,run:'second',hold:'next'};
  assert.equal(await runScheduled(second,ports),'capacity');
  await assert.rejects(runScheduled(second,{...ports,async refresh(){return fixture();}}),/scheduler_capacity/);
  assert.equal(await recoverScheduled(command.workspace,ports),0);
} else if (process.argv[2]==='recover') {
  assert.equal(await recoverScheduled(command.workspace,ports),1);
  assert.equal(await recoverScheduled(command.workspace,ports),0);
  assert.equal(await runScheduled(command,{...ports,async refresh(){return null;}}),'settled');
} else throw new Error('Unknown test phase');
