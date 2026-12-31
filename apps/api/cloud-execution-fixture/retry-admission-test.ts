import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fixture as nativeFixture,now as base} from '../billing/scheduler-fixture.ts';
import type {CloudAttempt} from '../cloud-admission/plan.ts';
import {signedAttempt} from './issuer-peer.ts';
import {A,B,scopeB,psql,socketDirectory,query,data,tx} from './private-ledger.ts';
import {startDelegatedFixture} from './server.ts';

test('delegated retry admission meters one child and replays it after a cold restart',async t=>{
  assert.equal(process.env.NIMMEE_PENDING_RESTART,'1');
  assert.equal(query('SHOW listen_addresses'),'');
  assert.equal(query('SHOW unix_socket_permissions'),'0700');
  const cold=process.env.NIMMEE_RETRY_REPLAY==='1';
  let clock=base+(cold?300000:180000);
  const expires=base+600000;
  const [child,review]=query(`SELECT child,review_id FROM fixture_result.retry WHERE workspace='${B}'`).split('|');
  for(const id of [child,review])assert.match(id,/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  const hold='retry-'+child;
  const delegation=`workspace='${B}' AND subject='${scopeB.owner}' AND routine='${scopeB.routine}'
    AND worker='${scopeB.worker}' AND device=1`;
  const untouched=data(A);
  const routine=()=>query(`SELECT row_to_json(r) FROM cloud_queue.routine r WHERE workspace='${B}'`);
  const link=()=>query(`SELECT row_to_json(r) FROM fixture_result.retry r WHERE workspace='${B}'`);
  const originalRoutine=routine(),originalLink=link();
  const claim=()=>query(`SELECT row_to_json(c) FROM fixture_result.retry_claim c WHERE workspace='${B}' AND child='${child}'`);
  const billed=()=>query(`SELECT run_id,attempt,provider_id,account_id,max_cost,included,prepaid,state
    FROM nimmee_billing.usage_hold WHERE workspace_id='${B}' AND id='${hold}'`);
  const dispatched=()=>query(`SELECT hold_id FROM nimmee_billing.dispatch_outbox WHERE workspace_id='${B}' AND hold_id='${hold}'`);
  const original={
    occurrences:1,accepted:1,commands:1,holds:1,unknown:0,outbox:1,receipts:1,settlements:1,
    weekUsed:5,weekHeld:0,monthUsed:5,monthHeld:0,prepaid:7,prepaidHeld:0
  };
  const reserved={...original,holds:2,unknown:1,outbox:2,weekHeld:8,monthHeld:8,prepaidHeld:4};
  let refreshes=0;
  let includedLimit=5;
  function refresh(command:CloudAttempt,at:number){
    refreshes++;
    assert.equal(cold,false,'Cold replay must use the persisted admission');
    assert.equal(command.workspace,B);
    assert.equal(command.run,child);
    assert.equal(command.hold,hold);
    assert.equal(command.attempt,1);
    const {usage,request,registry}=nativeFixture(B);
    const primary=registry.routes[0];
    assert.ok(primary?.quote&&primary.measurement);
    return {
      usage:{...usage,expires:at+60000,week:{...usage.week,limit:includedLimit,used:5},
        month:{...usage.month,limit:includedLimit,used:5},
        wallet:{consent:true,balance:7,held:0,monthCap:7,monthUsed:3,monthHeld:0}},
      request:{...request,request:command.request,intentDigest:command.intentDigest,approved:[primary.binding]},
      registry:{...registry,expires:at+50000,routes:[{...primary,
        quote:{...primary.quote,request:command.request,intentDigest:command.intentDigest,starts:at,expires:at+30000},
        measurement:{...primary.measurement,expires:at+20000}}]}
    };
  }
  let racing=false,arrivals=0;
  let release!:()=>void;
  const barrier=new Promise<void>(resolve=>{release=resolve;});
  const options={psql,socketDirectory,scope:scopeB,now:()=>clock,refresh:async(command:CloudAttempt,at:number)=>{
    const observed=refresh(command,at);
    if(racing){
      if(++arrivals===2)release();
      await barrier;
    }
    return observed;
  },
    schedule:():never=>{throw Error('Retry must preserve the routine schedule');}};
  const start=async()=>startDelegatedFixture(options,1,await signedAttempt('Agent-B'));
  const admitted={state:'unknown',dispatch:false};
  const admission={child,generation:cold?3:2};
  function checkPreserved(){
    assert.equal(routine(),originalRoutine);
    assert.equal(link(),originalLink);
    assert.deepEqual(data(A),untouched);
  }
  type Host=Awaited<ReturnType<typeof startDelegatedFixture>>;
  async function post(host:Host,path:'retryClaim'|'retryAdmit'|'retryReconcile',body:object,status:number){
    const response=await fetch(host.url+'/fixture/'+path,{method:'POST',headers:{
      'x-nimmee-fixture-session':host.session,origin:host.url,'content-type':'application/json; charset=utf-8'
    },body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000)});
    assert.equal(response.status,status,path);
    return response.json();
  }
  if(!cold){
    assert.deepEqual(data(B),original);
    assert.equal(claim(),'');
    await assert.rejects(start(),{status:403});
    assert.equal(query(`UPDATE fixture_access.delegation SET enabled=true,revision=revision+1,
      maximum=11,expires_ms=${expires} WHERE ${delegation} RETURNING device`),'1');
    assert.equal(query(`UPDATE fixture_result.permission SET enabled=true,effect_revision=3,expires_ms=${expires}
      WHERE workspace='${B}' AND review_id='${review}' AND NOT enabled RETURNING review_id`),review);
  }
  const host=await start();
  t.after(()=>host.close());
  assert.deepEqual(await post(host,'retryReconcile',{child},403),{code:'unavailable'});
  if(!cold){
    query(tx(B,`SELECT nimmee_billing.enqueue_delivery('${scopeB.routine}',1,1,
      '2027-02-01T00:01:00Z',NULL,'2027-02-01T00:03:00Z','plan','${hold}','next','${'a'.repeat(64)}')`,
      'queue_producer').replace('COMMIT;','ROLLBACK;'),'scheduler_conflict');
    checkPreserved();
    assert.deepEqual(await post(host,'retryClaim',{child},200),{generation:1});
    const leased=claim();
    assert.ok(leased);
    assert.deepEqual(await post(host,'retryClaim',{child},200),{generation:1});
    assert.equal(claim(),leased);
    assert.deepEqual(await post(host,'retryAdmit',{child,generation:2},409),{code:'conflict'});
    clock+=30000;
    assert.deepEqual(await post(host,'retryAdmit',{child,generation:1},409),{code:'conflict'});
    assert.deepEqual(await post(host,'retryClaim',{child},200),{generation:2});
    assert.deepEqual(await post(host,'retryAdmit',{child,generation:1},409),{code:'conflict'});
    const renewed=claim();
    assert.notEqual(leased,renewed);
    assert.deepEqual(await post(host,'retryAdmit',admission,409),{code:'conflict'});
    assert.equal(refreshes,1);
    assert.equal(query(`UPDATE nimmee_billing.allowance SET included_limit=13 WHERE workspace_id='${B}'
      RETURNING kind`).split('\n').sort().join(','),'month,week');
    includedLimit=13;
    assert.deepEqual(await post(host,'retryAdmit',admission,403),{code:'unavailable'});
    assert.equal(refreshes,2);
    assert.equal(claim(),renewed);
    assert.deepEqual(data(B),original);
    assert.equal(billed(),'');
    assert.equal(dispatched(),'');
    checkPreserved();
    assert.equal(query(`UPDATE fixture_access.delegation SET maximum=12 WHERE ${delegation} RETURNING device`),'1');
    query(`UPDATE fixture_result.effect_review SET revision=4 WHERE workspace='${B}'`);
    assert.deepEqual(await post(host,'retryAdmit',admission,409),{code:'conflict'});
    assert.equal(claim(),renewed);
    query(`UPDATE fixture_result.permission SET effect_revision=4 WHERE workspace='${B}' AND review_id='${review}'`);
    assert.deepEqual(await post(host,'retryAdmit',admission,409),{code:'conflict'});
    clock+=30000;
    assert.deepEqual(await post(host,'retryClaim',{child},200),{generation:3});
    admission.generation=3;
    const peer=await start();
    t.after(()=>peer.close());
    racing=true;
    async function contend(worker:Host){
      worker.loseNextAdmissionResponse();
      let response:Response;
      try{
        response=await fetch(worker.url+'/fixture/retryAdmit',{method:'POST',headers:{
          'x-nimmee-fixture-session':worker.session,origin:worker.url,'content-type':'application/json; charset=utf-8'
        },body:JSON.stringify(admission),redirect:'error',signal:AbortSignal.timeout(15000)});
      }catch(error){
        assert.ok(error instanceof TypeError&&error.cause instanceof Error);
        assert.ok('code' in error.cause&&['UND_ERR_SOCKET','ECONNRESET'].includes(String(error.cause.code)));
        return 'lost';
      }
      if(response.status===409){
        assert.deepEqual(await response.json(),{code:'conflict'});
        return 'conflict';
      }
      assert.equal(response.status,200);
      assert.deepEqual(await response.json(),admitted);
      return 'replay';
    }
    const outcomes=await Promise.all([contend(host),contend(peer)]);
    racing=false;
    assert.equal(arrivals,2);
    assert.equal(outcomes.filter(value=>value==='lost').length,1);
    assert.equal(refreshes,4);
  }
  const committed=claim();
  assert.equal(JSON.parse(committed).admitted,true);
  assert.equal(billed(),[child,1,'synthetic','account0',12,8,4,'unknown'].join('|'));
  assert.equal(dispatched(),hold);
  assert.deepEqual(data(B),reserved);
  checkPreserved();
  const beforeReplay=refreshes;
  assert.deepEqual(await post(host,'retryAdmit',admission,200),admitted);
  assert.equal(refreshes,beforeReplay);
  assert.equal(claim(),committed);
  if(cold){
    assert.equal(query(`UPDATE fixture_access.delegation SET enabled=false,revision=revision+1
      WHERE ${delegation} RETURNING device`),'1');
    assert.deepEqual(await post(host,'retryAdmit',admission,403),{code:'unavailable'});
    await assert.rejects(start(),{status:403});
    assert.equal(refreshes,0);
  }
  assert.equal(claim(),committed);
  assert.equal(billed(),[child,1,'synthetic','account0',12,8,4,'unknown'].join('|'));
  assert.equal(dispatched(),hold);
  assert.deepEqual(data(B),reserved);
  checkPreserved();
});
