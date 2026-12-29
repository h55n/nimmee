import {planCloudAttempt} from '../cloud-admission/plan.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {runScheduled,recoverScheduled,SerializationAbort,type Scheduler} from './scheduler.ts';
import {fixture,command,now} from './scheduler-fixture.ts';

if (process.env.NIMMEE_DISPOSABLE!=='scheduled'||!process.env.PGHOST?.startsWith('/')) throw new Error('Private harness only');
const queued=process.argv[2]==='queue-plan'||process.argv[2]==='queue'||process.argv[2]==='queue-recover';
const workspace=queued?'aaaaaaaa-0000-4000-8000-000000000001':'scheduled';
const worker='aaaaaaaa-0000-4000-8000-000000000002';
const at="'"+new Date(now).toISOString()+"'::timestamptz";
const json=(v:unknown)=>"convert_from(decode('"+Buffer.from(JSON.stringify(v)).toString('hex')+"','hex'),'UTF8')::jsonb";
function sql(statement:string) {
  const result=spawnSync('psql',['-X','-qAt','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose'],{
    input:"BEGIN ISOLATION LEVEL SERIALIZABLE; SET LOCAL ROLE ledger_worker; SET LOCAL nimmee.workspace_id='"+workspace+"'; "+
      "SET LOCAL search_path=nimmee_billing,pg_catalog; SET LOCAL statement_timeout='4s'; SELECT "+statement+"; COMMIT;",
    encoding:'utf8',timeout:8000
  });
  if (result.status!==0) {
    if (/ERROR:\s+40001:/.test(result.stderr??'')) throw new SerializationAbort();
    throw new Error(result.stderr?.match(/scheduler_[a-z_]+|delivery_bridge_required|delivery_scope|stale_delivery|insufficient_funds/)?.[0]??'transaction failed');
  }
  return JSON.parse(result.stdout);
}

const job=process.argv[3];
const generation=Number(process.argv[4]);
if(queued&&(!Number.isSafeInteger(generation)||generation<1||generation>5)) throw new Error('Invalid lease');
if(queued&&!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(job)) throw new Error('Invalid occurrence');
const queuedCommand=queued?sql("command FROM delivery_command WHERE job='"+job+"'"):command;
const ports:Scheduler={
  async lookup(c){return sql('scheduled_status('+json(c)+')');},
  async refresh(){
    const f=fixture(workspace);
    const counts=sql("jsonb_build_object('active',(SELECT count(*) FROM usage_hold WHERE state IN ('held','unknown')),"+
      "'week',(SELECT included_used+included_held FROM allowance WHERE id='w2'),"+
      "'month',(SELECT included_used+included_held FROM allowance WHERE id='m2'))");
    return {...f,usage:{...f.usage,activeRuns:counts.active,week:{...f.usage.week,used:counts.week},
      month:{...f.usage.month,used:counts.month}}};
  },
  async commit(c,p,slots){
    if(queued) return sql("admit_delivery('"+job+"','"+worker+"',"+generation+","+json(c)+","+json(p)+","+slots+","+at+")");
    return sql('schedule_synthetic('+json(c)+','+json(p)+','+slots+','+at+')');},
  async executeSynthetic(ticket){
    const values=[2,4,6];
    writeFileSync(queued?'queued.json':'scheduled.json',JSON.stringify({hold:ticket.hold,account:ticket.account,
      receipt:queued?'queue-receipt':'scheduled-receipt',actual:values.length,output:values.reduce((a,b)=>a+b,0)}),{flag:'wx'});
  },
  async recoverOne(workspace){
    assert.equal(workspace,queued?queuedCommand.workspace:command.workspace);
    return sql('reconcile_next('+at+')').recovered;
  }
};

if (queued) {
  const c=queuedCommand;
  if(process.argv[2]==='queue-plan'){
    const f=await ports.refresh(c);
    assert.ok(f);
    const estimate=planCloudAttempt(c,f.usage,f.request,f.registry,f.now);
    assert.equal(estimate.kind,'estimate');
    writeFileSync(job+'.json',JSON.stringify(estimate),{flag:'wx'});
  } else if(process.argv[2]==='queue'){
    const f=fixture(workspace);
    const p=planCloudAttempt(c,f.usage,f.request,f.registry,now);
    assert.equal(p.kind,'estimate');
    const admit=(cmd:unknown,estimate:unknown,lease=generation,clock=at)=>
      sql("admit_delivery('"+job+"','"+worker+"',"+lease+","+json(cmd)+","+json(estimate)+",1,"+clock+")");
    assert.throws(()=>sql('schedule_synthetic('+json(c)+','+json(p)+',1,'+at+')'),/delivery_bridge_required/);
    assert.throws(()=>admit({...c,step:'other'},p),/delivery_scope/);
    assert.throws(()=>admit(c,p,generation-1),/stale_delivery/);
    assert.throws(()=>admit(c,p,generation,at+" + interval '30 seconds'"),/stale_delivery/);
    assert.throws(()=>admit(c,{...p,includedMicroUsd:1}),/scheduler_funding_changed/);
    assert.equal(sql("count(*) FROM cloud_queue.occurrence WHERE accepted_at IS NOT NULL"),0);
    assert.equal(sql("count(*) FROM usage_hold"),0);
    assert.equal(sql("count(*) FROM dispatch_outbox"),0);
    assert.equal(sql("included_held FROM allowance WHERE id='w2'"),0);
    assert.equal(await runScheduled(c,ports),'awaiting_receipt');
    assert.deepEqual(admit(c,p,generation,at+" + interval '1 day'"),{dispatch:false,state:'unknown'});
    assert.equal(await runScheduled(c,ports),'unknown');
  } else {
    assert.equal(await recoverScheduled(workspace,ports),1);
    assert.equal(await recoverScheduled(workspace,ports),0);
    assert.equal(await runScheduled(c,ports),'settled');
  }
} else if (process.argv[2]==='deliver') {
  const f=fixture(workspace);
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
