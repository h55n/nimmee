import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {raceRetry} from './retry-race.ts';
import {verifyRetryFunding} from './retry-funding.ts';
import {B,ownerB,ownerA,query,data} from './private-ledger.ts';

const stale=randomUUID(),review=randomUUID(),otherReview=randomUUID(),key=randomUUID(),effect=randomUUID();
const run=()=>query(`SELECT run_id FROM fixture_result.outcome WHERE workspace='${B}'`);
function request(requestKey=key,reviewKey=review,actor=ownerB,warning='duplicate-effects-v1',at=100){
  return `BEGIN ISOLATION LEVEL SERIALIZABLE;
    SELECT fixture_result.request_retry('${B}','${actor}','${run()}','${requestKey}','${reviewKey}','${warning}',${at}); COMMIT;`;
}

export function prepareRetry(){
  const parent=run();
  assert.match(parent,/^[a-f0-9-]{36}$/);
  query(`INSERT INTO fixture_result.effect_review VALUES ('${B}','${parent}','${effect}',1,true);
    INSERT INTO fixture_result.permission VALUES
    ('${B}','${parent}','${ownerB}',1,1,2,'${stale}',1,'${effect}',200,true,'duplicate-effects-v1',1,1,1);`);
  query(request(key,stale),'retry_unresolved');
  assert.equal(query('SELECT count(*) FROM fixture_result.retry'),'0');
}

export async function verifyRetry(){
  const before=data(B);
  const cadence=()=>query(`SELECT next_due FROM cloud_queue.routine WHERE workspace='${B}'`);
  const original=cadence();
  const parent=run();
  query(request(key,stale,ownerA),'retry_denied');
  query(request(key,stale,ownerB,'cancel'),'retry_denied');
  query(request(key,stale,ownerB,'duplicate-effects-v1',200),'retry_denied');
  query('UPDATE fixture_result.effect_review SET resolved=false');
  query(request(key,stale),'retry_unresolved');
  query('UPDATE fixture_result.effect_review SET resolved=true,revision=2');
  query(request(key,stale),'retry_unresolved');
  query(`INSERT INTO fixture_result.permission VALUES
    ('${B}','${parent}','${ownerB}',1,1,2,'${review}',2,'${effect}',200,true,'duplicate-effects-v1',1,1,1),
    ('${B}','${parent}','${ownerB}',1,1,2,'${otherReview}',2,'${effect}',200,true,'duplicate-effects-v1',1,1,1);`);
  query(request(key,stale),'retry_unresolved');
  assert.equal(query('SELECT count(*) FROM fixture_result.retry'),'0');
  for(const [condition,reason] of [
    ["UPDATE fixture_result.permission SET warning_version='retired'",'retry_denied'],
    ['UPDATE fixture_result.permission SET grant_revision=2','retry_denied'],
    ['UPDATE fixture_result.permission SET authority_epoch=2','retry_denied'],
    ["UPDATE fixture_access.device SET active=false",'fixture_authority_denied']
  ]){
    query(request().replace('SELECT fixture_result',condition+'; SELECT fixture_result'),reason);
  }
  const child=await raceRetry(request());
  assert.match(child,/^[a-f0-9-]{36}$/);
  assert.notEqual(child,run());
  assert.equal(query('SELECT state,effect_id FROM fixture_result.retry'),'awaiting_admission|'+effect);
  verifyRetryFunding(child);
  query(request(randomUUID()),'retry_conflict');
  query(request(key,otherReview),'key_reused');
  query('UPDATE fixture_result.effect_review SET revision=3');
  assert.equal(query(request()),child);
  query(request().replace('SELECT fixture_result','UPDATE fixture_result.permission SET enabled=false; SELECT fixture_result'),'retry_denied');
  assert.equal(query('SELECT count(*) FROM fixture_result.retry'),'1');
  assert.equal(cadence(),original);
  assert.deepEqual(data(B),before);
}
