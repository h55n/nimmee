import assert from 'node:assert/strict';
import {test} from 'node:test';
import {now} from '../billing/scheduler-fixture.ts';
import {B,scopeB,query,psql,socketDirectory} from './private-ledger.ts';
import {startCloudExecutionFixture} from './server.ts';
import {startRetryRecoveryWorker} from './retry-worker.ts';

test('private retry pagination binds cursors and resumes beyond the startup bound',async t=>{
  assert.equal(process.env.NIMMEE_PENDING_RESTART,'1');
  assert.equal(query('SHOW listen_addresses'),'');
  assert.equal(query('SHOW unix_socket_permissions'),'0700');
  assert.equal(query(`SELECT has_table_privilege('history_reader','fixture_result.retry','SELECT'),
    has_table_privilege('history_reader','fixture_result.retry_claim','SELECT'),
    has_function_privilege('ledger_worker','fixture_result.retry_history(uuid,bigint,bigint,bigint,uuid,integer,bigint)','EXECUTE')`),'f|f|f');
  query(`BEGIN;
    INSERT INTO cloud_queue.occurrence
      SELECT workspace,routine_id,due-i*interval '1 day',NULL,gen_random_uuid(),owner_id,revision,
        grant_revision,authority_epoch,generation,worker,lease_end-i*interval '1 day',accepted_at-i*interval '1 day'
      FROM cloud_queue.occurrence CROSS JOIN generate_series(1,101) i WHERE workspace='${B}';
    INSERT INTO fixture_result.origin
      SELECT workspace,run_id,owner_id,gen_random_uuid(),'full' FROM cloud_queue.occurrence
      WHERE workspace='${B}' ON CONFLICT DO NOTHING;
    INSERT INTO fixture_result.outcome
      SELECT workspace,run_id,'failed','Page fixture' FROM fixture_result.origin
      WHERE workspace='${B}' ON CONFLICT DO NOTHING;
    INSERT INTO fixture_result.permission
      SELECT workspace,run_id,owner_id,1,1,2,gen_random_uuid(),1,gen_random_uuid(),200,false,
        'duplicate-effects-v1',1,1,1 FROM fixture_result.origin o WHERE workspace='${B}'
        AND NOT EXISTS(SELECT FROM fixture_result.retry l WHERE l.workspace=o.workspace AND l.parent=o.run_id);
    INSERT INTO fixture_result.retry(workspace,parent,principal,request_id,review_id,effect_id)
      SELECT workspace,run_id,principal,gen_random_uuid(),review_id,effect_id FROM fixture_result.permission p
      WHERE workspace='${B}' AND NOT EXISTS(SELECT FROM fixture_result.retry l
        WHERE l.workspace=p.workspace AND l.parent=p.run_id);
    COMMIT;`);
  let clock=now+500000;
  const blocked=():never=>{throw Error('Unexpected scheduling');};
  const options={psql,socketDirectory,scope:scopeB,now:()=>clock,schedule:blocked,refresh:blocked,
    enrollment:{device:1,memberRevision:1,deviceRevision:2},
    grant:()=>({...scopeB,expiresAtMs:now+600000,canRead:true,canReconcile:true,canWake:false,canAdmit:false})};
  const host=await startCloudExecutionFixture(options),other=await startCloudExecutionFixture(options);
  t.after(()=>host.close());t.after(()=>other.close());
  async function page(cursor:string|null,limit=50,status=200,path='retryHistory',target=host){
    const response=await fetch(target.url+'/fixture/'+path,{method:'POST',headers:{
      'x-nimmee-fixture-session':target.session,origin:target.url,'content-type':'application/json; charset=utf-8'
    },body:JSON.stringify({cursor,limit}),redirect:'error',signal:AbortSignal.timeout(15000)});
    assert.equal(response.status,status);
    return response.json();
  }
  const first=await page(null);
  assert.match(first.next,/^[a-f0-9]{64}$/);
  await page(first.next,49,409);
  await page(first.next,50,409,'history');
  await page(first.next,50,409,'retryHistory',other);
  const second=await page(first.next),last=await page(second.next);
  assert.equal(last.next,null);
  const rows=[...first.rows,...second.rows,...last.rows];
  assert.equal(rows.length,102);
  assert.deepEqual(rows.map(row=>row.child),query(`SELECT child FROM fixture_result.retry WHERE workspace='${B}' ORDER BY child DESC`).split('\n'));
  assert.equal(rows.filter(row=>row.status==='waiting').length,101);
  clock+=30000;
  await page(first.next,50,409);
  const worker=await startRetryRecoveryWorker(options);
  t.after(()=>worker.close());
  assert.deepEqual(worker.initial,{pending:0,replayed:0,settled:0,more:true});
  assert.deepEqual(await worker.sweep(),{pending:0,replayed:0,settled:0,more:false});
  query(`UPDATE fixture_access.device SET active=false
    WHERE workspace='${B}' AND subject='${scopeB.owner}' AND device=1`);
  assert.deepEqual(await page(null,20,403),{code:'unavailable'});
  await assert.rejects(worker.sweep());
});
