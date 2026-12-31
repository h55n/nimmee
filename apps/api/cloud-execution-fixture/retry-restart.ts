import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {A,B,ownerB,query,data,tx,scopeB,psql,socketDirectory} from './private-ledger.ts';
import {startCloudExecutionFixture} from './server.ts';
import {now} from '../billing/scheduler-fixture.ts';

test('cold retry replay preserves one waiting child and requires current permission',async t=>{
  assert.equal(process.env.NIMMEE_PENDING_RESTART,'1');
  assert.equal(query('SHOW listen_addresses'),'');
  assert.equal(query('SHOW unix_socket_permissions'),'0700');
  const receipt=query(`SELECT r.parent,r.request_id,r.review_id,r.child
    FROM fixture_result.retry r
    JOIN fixture_result.permission p USING(workspace,review_id,principal,effect_id)
    JOIN fixture_result.effect_review e USING(workspace,run_id,effect_id)
    WHERE r.workspace='${B}' AND r.principal='${ownerB}' AND r.parent=p.run_id
      AND r.state='awaiting_admission' AND p.effect_revision=2 AND e.revision=3`);
  const ids=receipt.split('|');
  assert.equal(ids.length,4);
  for(const id of ids)assert.match(id,/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  const [parent,key,review,child]=ids;
  const replay=(request=key)=>`BEGIN ISOLATION LEVEL SERIALIZABLE;
    SELECT fixture_result.request_retry('${B}','${ownerB}','${parent}','${request}','${review}','duplicate-effects-v1',100);
    COMMIT;`;
  const snapshot=()=>[data(A),data(B),query(`SELECT next_due FROM cloud_queue.routine WHERE workspace='${B}'`),
    query('SELECT * FROM fixture_result.retry'),query('SELECT * FROM fixture_result.outcome ORDER BY workspace,run_id'),
    query('SELECT * FROM fixture_result.outbox ORDER BY workspace,run_id')];
  const before=snapshot();
  assert.equal(query(replay()),child);
  const at=now+180000;
  let attempted=0;
  const blocked=():never=>{attempted++;throw Error('Unexpected work for a waiting retry');};
  const host=await startCloudExecutionFixture({psql,socketDirectory,scope:scopeB,now:()=>at,
    enrollment:{device:1,memberRevision:1,deviceRevision:2},schedule:blocked,refresh:blocked,
    grant:()=>({...scopeB,expiresAtMs:at+60000,canWake:false,canAdmit:true,canRead:false,canReconcile:false})});
  t.after(()=>host.close());
  const generation=Number(query(`SELECT generation FROM cloud_queue.occurrence WHERE workspace='${B}' AND run_id='${parent}'`));
  async function admit(run:string,status:number){
    const response=await fetch(host.url+'/fixture/admit',{method:'POST',headers:{
      'x-nimmee-fixture-session':host.session,origin:host.url,'content-type':'application/json; charset=utf-8'
    },body:JSON.stringify({run,generation}),redirect:'error',signal:AbortSignal.timeout(15000)});
    assert.equal(response.status,status);
    return response.json();
  }
  assert.deepEqual(await admit(parent,200),{state:'settled',dispatch:false});
  assert.deepEqual(await admit(child,409),{code:'conflict'});
  assert.equal(attempted,0);
  const reserve=(hold:string)=>tx(B,`SELECT nimmee_billing.reserve('${hold}','${child}','plan',1,
    'r','v1','synthetic','account0',12,'${new Date(at).toISOString()}')`).replace('COMMIT;','ROLLBACK;');
  query(reserve('fixture-hold-b'),'key_reused');
  query(reserve('retry-'+child),'insufficient_funds');
  query(replay(randomUUID()),'retry_unresolved');
  query(`UPDATE fixture_result.permission SET enabled=false WHERE workspace='${B}' AND review_id='${review}'`);
  query(replay(),'retry_denied');
  assert.equal(query('SELECT count(*) FROM fixture_result.retry'),'1');
  assert.deepEqual(snapshot(),before);
});
