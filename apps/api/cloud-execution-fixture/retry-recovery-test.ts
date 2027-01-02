import assert from 'node:assert/strict';
import {test} from 'node:test';
import {now as base} from '../billing/scheduler-fixture.ts';
import {A,B,scopeB,scopeC,socketDirectory,psql,query,tx,data} from './private-ledger.ts';
import {startCloudExecutionFixture,type Scope} from './server.ts';
import {startRetryRecoveryWorker} from './retry-worker.ts';

test('retry recovery requires a scoped grant and independently verified charge',async t=>{
  assert.equal(process.env.NIMMEE_PENDING_RESTART,'1');
  assert.equal(query('SHOW listen_addresses'),'');
  assert.equal(query('SHOW unix_socket_permissions'),'0700');
  const cold=process.env.NIMMEE_RETRY_SETTLED==='1';
  const clock=base+400000;
  const [parent,child]=query(`SELECT parent,child FROM fixture_result.retry WHERE workspace='${B}'`).split('|');
  for(const id of [parent,child])assert.match(id,/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.notEqual(child,parent);
  const hold='retry-'+child;
  const receipt='synthetic-independent-retry-receipt';
  const pending={
    occurrences:1,accepted:1,commands:1,holds:2,unknown:1,outbox:2,receipts:1,settlements:1,
    weekUsed:5,weekHeld:8,monthUsed:5,monthHeld:8,prepaid:7,prepaidHeld:4
  };
  const settled={...pending,unknown:0,receipts:2,settlements:2,
    weekUsed:13,weekHeld:0,monthUsed:13,monthHeld:0,prepaid:5,prepaidHeld:0};
  const untouched=data(A);
  const parentState=()=>query(`SELECT json_build_object(
    'routine',(SELECT row_to_json(r) FROM cloud_queue.routine r WHERE workspace='${B}'),
    'occurrence',(SELECT row_to_json(o) FROM cloud_queue.occurrence o WHERE workspace='${B}' AND run_id='${parent}'),
    'hold',(SELECT row_to_json(h) FROM nimmee_billing.usage_hold h WHERE workspace_id='${B}' AND id='fixture-hold-b'),
    'settlement',(SELECT row_to_json(s) FROM nimmee_billing.settlement s WHERE workspace_id='${B}' AND hold_id='fixture-hold-b'),
    'outcome',(SELECT row_to_json(o) FROM fixture_result.outcome o WHERE workspace='${B}' AND run_id='${parent}'),
    'originDelivery',(SELECT row_to_json(o) FROM fixture_result.outbox o WHERE workspace='${B}' AND run_id='${parent}'),
    'retry',(SELECT row_to_json(r) FROM fixture_result.retry r WHERE workspace='${B}' AND parent='${parent}')
  )`);
  const originalParent=parentState();
  let unexpectedWork=0;
  const blocked=():never=>{unexpectedWork++;throw Error('Retry reconciliation must not schedule or refresh');};
  type Host=Awaited<ReturnType<typeof startCloudExecutionFixture>>;
  async function open(scope:Scope,deviceRevision:number,canReconcile:boolean,canRead=false){
    const host=await startCloudExecutionFixture({psql,socketDirectory,scope,now:()=>clock,schedule:blocked,refresh:blocked,
      enrollment:{device:1,memberRevision:1,deviceRevision},
      grant:()=>({...scope,expiresAtMs:clock+60000,canWake:false,canAdmit:false,canRead,canReconcile})});
    t.after(()=>host.close());
    return host;
  }
  async function reconcile(host:Host,status:number|'race'){
    const response=await fetch(host.url+'/fixture/retryReconcile',{method:'POST',headers:{
      'x-nimmee-fixture-session':host.session,origin:host.url,'content-type':'application/json; charset=utf-8'
    },body:JSON.stringify({child}),redirect:'error',signal:AbortSignal.timeout(15000)});
    if(status==='race'&&response.status===409){
      assert.deepEqual(await response.json(),{code:'conflict'});
      return {state:'conflict'};
    }
    assert.equal(response.status,status==='race'?200:status);
    return response.json();
  }
  assert.deepEqual(data(B),cold?settled:pending);
  const recovery=await open(scopeB,2,true);
  const excluded=await open(scopeC,1,true);
  const denied=await open(scopeB,2,false);
  const reader=await open(scopeB,2,false,true);
  const foreign=await open(scopeC,1,false,true);
  async function history(host:Host,status=200){
    const response=await fetch(host.url+'/fixture/retryHistory',{method:'POST',headers:{
      'x-nimmee-fixture-session':host.session,origin:host.url,'content-type':'application/json; charset=utf-8'
    },body:JSON.stringify({cursor:null,limit:20}),redirect:'error',signal:AbortSignal.timeout(15000)});
    assert.equal(response.status,status);
    return response.json();
  }
  const empty={settled:0,replayed:0,pending:0,more:false};
  async function startup(){
    const worker=await startRetryRecoveryWorker({psql,socketDirectory,scope:scopeB,now:()=>clock,
      enrollment:{device:1,memberRevision:1,deviceRevision:2},schedule:blocked,refresh:blocked,
      grant:()=>({...scopeB,expiresAtMs:clock+60000,canWake:false,canAdmit:false,canRead:true,canReconcile:true})});
    t.after(()=>worker.close());
    return worker;
  }
  assert.deepEqual(await history(recovery,403),{code:'unavailable'});
  assert.deepEqual(await history(foreign),{rows:[],next:null});
  assert.deepEqual(await history(reader),{rows:[{child,parent,status:cold?'settled':'reconciling'}],next:null});
  assert.deepEqual((await startup()).initial,{...empty,pending:cold?0:1});
  assert.deepEqual(await reconcile(excluded,403),{code:'unavailable'});
  assert.deepEqual(await reconcile(denied,403),{code:'unavailable'});
  const rights={canRead:true,canReconcile:true};
  let currentScope=scopeB,expiry=clock+60000;
  const changing=await startCloudExecutionFixture({psql,socketDirectory,scope:scopeB,now:()=>clock,
    schedule:blocked,refresh:blocked,enrollment:{device:1,memberRevision:1,deviceRevision:2},
    grant:()=>({...currentScope,expiresAtMs:expiry,canWake:false,canAdmit:false,...rights})});
  t.after(()=>changing.close());
  assert.deepEqual(await history(changing),await history(reader));
  assert.deepEqual(await reconcile(changing,cold?200:409),cold?{state:'settled',replay:true}:{code:'conflict'});
  rights.canReconcile=false;
  async function verifyOriginalDeadline(){
    const before=data(B);
    let time=clock;
    let renew=false;
    const host=await startCloudExecutionFixture({psql,socketDirectory,scope:scopeB,now:()=>time,
      schedule:blocked,refresh:blocked,enrollment:{device:1,memberRevision:1,deviceRevision:2},
      grant:()=>{
        const expiresAtMs=time+(renew?1:60000);
        if(renew){time=expiresAtMs;renew=false;}
        return {...scopeB,expiresAtMs,canRead:true,canReconcile:true,canWake:false,canAdmit:false};
      }});
    try{
      renew=true;
      assert.deepEqual(await history(host,403),{code:'unavailable'});
      assert.deepEqual(await history(host),await history(reader));
      renew=true;
      assert.deepEqual(await reconcile(host,403),{code:'unavailable'});
      assert.deepEqual(data(B),before);
    }finally{await host.close();}
  }
  async function verifyCommitRefusal(mode:"withdraw"|"expire"){
    const before=data(B);
    let observed=false,time=clock;
    const host=await startCloudExecutionFixture({psql,socketDirectory,scope:scopeB,now:()=>time,
      schedule:blocked,refresh:blocked,enrollment:{device:1,memberRevision:1,deviceRevision:2},
      grant:()=>{
        const staged=query("SELECT EXISTS(SELECT FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND datname=current_database() AND state='idle in transaction' AND position('nimmee_ready_' in query)>0)")==='t';
        if(staged){observed=true;if(mode==="expire")time=clock+60000;}
        return {...scopeB,expiresAtMs:clock+60000,canWake:false,canRead:false,canAdmit:false,canReconcile:mode==="expire"||!observed};
      }});
    try{
      assert.deepEqual(await reconcile(host,403),{code:'unavailable'});
      assert.equal(observed,true);
      assert.deepEqual(data(B),before);
      assert.equal(parentState(),originalParent);
    }finally{await host.close();}
  }
  async function verifyWithdrawal(){
    await verifyCommitRefusal("withdraw");
    await verifyCommitRefusal("expire");
    await verifyOriginalDeadline();
    const before=data(B);
    rights.canReconcile=true;
    const replacements:Scope={
      workspace:A,owner:scopeC.owner,routine:scopeC.routine,worker:scopeC.owner,
      epoch:String(BigInt(scopeB.epoch)+1n),revision:String(BigInt(scopeB.revision)+1n),
      grantRevision:String(BigInt(scopeB.grantRevision)+1n),generation:scopeC.generation
    };
    async function deniedBoth(reason:string){
      assert.deepEqual(await history(changing,403),{code:'unavailable'},reason);
      assert.deepEqual(await reconcile(changing,403),{code:'unavailable'},reason);
    }
    for(const key of Object.keys(replacements) as (keyof Scope)[]){
      assert.notEqual(scopeB[key],replacements[key]);
      currentScope={...scopeB,[key]:replacements[key]};
      await deniedBoth(key);
    }
    currentScope=scopeB;
    expiry=clock;
    await deniedBoth('expiry boundary');
    expiry=clock+60000;
    rights.canReconcile=false;
    assert.deepEqual(data(B),before);
    assert.deepEqual(await reconcile(changing,403),{code:'unavailable'});
    assert.deepEqual(await history(changing),await history(reader));
    rights.canRead=false;
    assert.deepEqual(await history(changing,403),{code:'unavailable'});
    rights.canRead=true;
  }
  if(!cold){
    assert.deepEqual(await reconcile(recovery,409),{code:'conflict'});
    assert.deepEqual(data(B),pending);
    const bind=(workspace:string,account:string)=>tx(workspace,
      `SELECT nimmee_billing.bind_charge('${hold}','synthetic','${account}','${receipt}',10)`,'receipt_verifier');
    query(bind(A,'account0'),'charge_binding_rejected');
    query(bind(B,'wrong-account'),'charge_binding_rejected');
    assert.deepEqual(data(B),pending);
    query(bind(B,'account0'));
    await verifyWithdrawal();
    assert.deepEqual(data(B),{...pending,receipts:2});
    assert.deepEqual(await reconcile(denied,403),{code:'unavailable'});
    assert.deepEqual(data(B),{...pending,receipts:2});
    if(process.env.NIMMEE_AUTOMATIC_RECOVERY==='1'){
      const worker=await startup();
      assert.deepEqual(worker.initial,{...empty,settled:1});
      assert.deepEqual(await worker.sweep(),empty);
    }else{
    const peer=await open(scopeB,2,true);
    const results=await Promise.all([reconcile(recovery,'race'),reconcile(peer,'race')]);
    assert.equal(results.filter(row=>row.state==='settled'&&row.replay===false).length,1);
    for(const row of results){
      if(row.state==='conflict')assert.deepEqual(await reconcile(peer,200),{state:'settled',replay:true});
      else assert.deepEqual(row,{state:'settled',replay:Boolean(row.replay)});
    }
    }
  }
  assert.deepEqual(await history(reader),{rows:[{child,parent,status:'settled'}],next:null});
  assert.deepEqual(await reconcile(recovery,200),{state:'settled',replay:true});
  await verifyWithdrawal();
  assert.deepEqual(data(B),settled);
  rights.canRead=false;
  rights.canReconcile=true;
  assert.deepEqual(await reconcile(changing,200),{state:'settled',replay:true});
  assert.deepEqual(await history(changing,403),{code:'unavailable'});
  assert.deepEqual(data(B),settled);
  assert.equal(query(`SELECT reported,included,prepaid,operator_risk FROM nimmee_billing.settlement
    WHERE workspace_id='${B}' AND hold_id='${hold}'`),'10|8|2|0');
  assert.equal(query(`SELECT prepaid_used,prepaid_held FROM nimmee_billing.allowance
    WHERE workspace_id='${B}' AND kind='month'`),'5|0');
  assert.equal(query(`SELECT count(*) FROM fixture_result.outcome WHERE workspace='${B}' AND run_id='${child}'`),'0');
  assert.equal(parentState(),originalParent);
  assert.deepEqual(data(A),untouched);
  assert.equal(unexpectedWork,0);
});
