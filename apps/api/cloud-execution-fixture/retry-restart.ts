import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {A,B,ownerB,query,data} from './private-ledger.ts';

test('cold retry replay preserves one waiting child and requires current permission',()=>{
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
  query(replay(randomUUID()),'retry_unresolved');
  query(`UPDATE fixture_result.permission SET enabled=false WHERE workspace='${B}' AND review_id='${review}'`);
  query(replay(),'retry_denied');
  assert.equal(query('SELECT count(*) FROM fixture_result.retry'),'1');
  assert.deepEqual(snapshot(),before);
});
