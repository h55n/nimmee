import assert from 'node:assert/strict';
import {fixture,now} from '../billing/scheduler-fixture.ts';
import {planCloudAttempt,recheckCloudEstimate} from '../cloud-admission/plan.ts';
import {B,data,query} from './private-ledger.ts';

export function verifyRetryFunding(child:string){
  assert.match(child,/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
  const before=data(B);
  const allowances=()=>query(`SELECT row_to_json(a) FROM nimmee_billing.allowance a
    WHERE workspace_id='${B}' ORDER BY kind,id`);
  const original=allowances();
  assert.ok(original);
  const at=now+180000;
  const hold='retry-'+child;
  const command={workspace:B,run:child,step:'plan',attempt:1,hold,request:child,intentDigest:'a'.repeat(64)};
  const source=fixture(B);
  const request={...source.request,request:child};
  const registry={...source.registry,expires:at+50000,routes:source.registry.routes.map(route=>({...route,
    quote:route.quote&&{...route.quote,request:child,starts:at,expires:at+30000},
    measurement:route.measurement&&{...route.measurement,expires:at+20000}}))};
  const usage=(limit:number)=>({...source.usage,expires:at+60000,activeRuns:before.unknown,
    week:{...source.usage.week,limit,used:before.weekUsed,held:before.weekHeld},
    month:{...source.usage.month,limit,used:before.monthUsed,held:before.monthHeld},
    wallet:{consent:true,balance:before.prepaid,held:before.prepaidHeld,monthCap:7,monthUsed:3,monthHeld:0}});
  assert.deepEqual(planCloudAttempt(command,usage(5),request,registry,at),{kind:'blocked',reason:'budget'});
  const plan=planCloudAttempt(command,usage(13),request,registry,at);
  assert.equal(plan.kind,'estimate');
  assert.deepEqual(plan.reserve,[hold,child,'plan',1,'r','v1','synthetic','account0','12']);
  assert.deepEqual([plan.includedMicroUsd,plan.prepaidMicroUsd],[8,4]);
  assert.deepEqual(recheckCloudEstimate(plan,command,usage(5),request,registry,at+1),{kind:'blocked',reason:'budget'});
  assert.deepEqual(recheckCloudEstimate(plan,command,usage(13),request,registry,plan.expires),{kind:'blocked',reason:'expired'});
  const exercise=(limit:number,id=hold,run=child)=>{
    const statement=`SELECT nimmee_billing.reserve('${id}','${run}','plan',1,'r','v1',
      'synthetic','account0',${plan.maximumMicroUsd},'${new Date(at).toISOString()}');`;
    return `BEGIN ISOLATION LEVEL SERIALIZABLE;
    SET LOCAL ROLE ledger_worker;
    SET LOCAL nimmee.workspace_id='${B}';
    UPDATE nimmee_billing.allowance SET included_limit=${limit} WHERE workspace_id='${B}' AND id IN ('w2','m2');
    ${statement}
    ${statement}
    SELECT count(*) FROM nimmee_billing.dispatch_outbox WHERE workspace_id='${B}' AND hold_id='${id}';
    SELECT included_held,prepaid_held FROM nimmee_billing.allowance WHERE workspace_id='${B}' AND id='m2';
    ROLLBACK;`;
  };
  query(exercise(12),'insufficient_funds');
  assert.equal(allowances(),original);
  assert.deepEqual(data(B),before);
  query(exercise(13),'scheduler_conflict');
  query(exercise(13,'other-hold'),'scheduler_conflict');
  query(exercise(13,hold,'other-run'),'scheduler_conflict');
  const rows=query(exercise(13,'control-hold','control-run')).split(/\r?\n/);
  const receipt={id:'control-hold',state:'held',included:'8',prepaid:'4'};
  assert.deepEqual(JSON.parse(rows[0]),{...receipt,replay:false});
  assert.deepEqual(JSON.parse(rows[1]),{...receipt,replay:true});
  assert.deepEqual(rows.slice(2),['1','8|4']);
  assert.equal(allowances(),original);
  assert.deepEqual(data(B),before);
}
