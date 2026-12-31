import assert from 'node:assert/strict';
import {A,B,ownerA,ownerB,query} from './private-ledger.ts';

const conversation='aaaaaaaa-0000-4000-8000-000000000141';
const failureDetail='Synthetic failure';
const successDetail='Synthetic success';
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

function transaction(sql:string,end:'COMMIT'|'ROLLBACK'='COMMIT'){
  return `BEGIN ISOLATION LEVEL SERIALIZABLE; ${sql}; ${end};`;
}

function acceptedRun(){
  const run=query(transaction(`SELECT run_id FROM cloud_queue.occurrence
    WHERE workspace='${B}' AND owner_id='${ownerB}' AND accepted_at IS NOT NULL`));
  assert.match(run,uuid,'Expected exactly one accepted run in the B fixture');
  return run;
}

function finish(run:string,status:'failed'|'succeeded',detail:string,principal:string=ownerB){
  return `SELECT fixture_result.finish('${B}','${principal}','${run}','${status}','${detail}')`;
}

function resultRows(workspace:string){
  return `json_build_object(
    'outcome',(SELECT coalesce(json_agg(json_build_array(workspace,run_id,status,summary)),'[]'::json)
      FROM fixture_result.outcome WHERE workspace='${workspace}'),
    'outbox',(SELECT coalesce(json_agg(json_build_array(workspace,run_id,conversation,message_id)),'[]'::json)
      FROM fixture_result.outbox WHERE workspace='${workspace}'))`;
}

function snapshot(workspace:string){
  return JSON.parse(query(transaction(`SELECT ${resultRows(workspace)}`)));
}

function checkFailure(run:string){
  const result=snapshot(B);
  assert.deepEqual(result.outcome,[[B,run,'failed',failureDetail]]);
  assert.equal(result.outbox.length,1);
  const [row]=result.outbox;
  assert.deepEqual(row,[B,run,conversation,row[3]]);
  assert.equal(typeof row[3],'string');
  assert.match(row[3],uuid);
  assert.deepEqual(snapshot(A),{outcome:[],outbox:[]});
  return result;
}

export function bindOrigin(run:string){
  assert.match(run,uuid);
  query(transaction(`INSERT INTO fixture_result.origin(workspace,run_id,owner_id,conversation,mode)
    VALUES ('${B}','${run}','${ownerB}','${conversation}','silent-success')`));

  query(transaction(finish(run,'failed',failureDetail)),'fixture_outcome_denied');
}

export function recordFailure(){
  const run=acceptedRun();
  const [successId,successRows]=query(transaction(
    `${finish(run,'succeeded',successDetail)}; SELECT ${resultRows(B)}`,'ROLLBACK')).split('\n');
  assert.equal(successId,run);
  assert.deepEqual(JSON.parse(successRows),{outcome:[[B,run,'succeeded',successDetail]],outbox:[]});
  assert.deepEqual(snapshot(B),{outcome:[],outbox:[]});

  const [fullId,fullRows]=query(transaction(
    `UPDATE fixture_result.origin SET mode='full'; ${finish(run,'succeeded',successDetail)}; SELECT ${resultRows(B)}`,'ROLLBACK')).split('\n');
  assert.equal(fullId,run);
  const full=JSON.parse(fullRows);
  assert.deepEqual(full.outcome,[[B,run,'succeeded',successDetail]]);
  assert.deepEqual(full.outbox[0].slice(0,3),[B,run,conversation]);
  assert.equal(full.outbox.length,1);
  assert.deepEqual(snapshot(B),{outcome:[],outbox:[]});
  const failed=finish(run,'failed',failureDetail);
  query(transaction(`UPDATE cloud_queue.routine SET enabled=false WHERE workspace='${B}'; ${failed}`),'fixture_outcome_denied');
  const [rolledBackId,rolledBackRows]=query(transaction(
    `${failed}; SELECT ${resultRows(B)}`,'ROLLBACK')).split('\n');
  assert.equal(rolledBackId,run);
  const rolledBack=JSON.parse(rolledBackRows);
  assert.deepEqual(rolledBack.outcome,[[B,run,'failed',failureDetail]]);
  assert.equal(rolledBack.outbox.length,1);
  assert.deepEqual(snapshot(B),{outcome:[],outbox:[]});

  query(transaction(finish(run,'failed',failureDetail,ownerA)),'fixture_outcome_denied');
  assert.deepEqual(snapshot(B),{outcome:[],outbox:[]});
  assert.equal(query(transaction(failed)),run);
  const committed=checkFailure(run);
  assert.equal(query(transaction(failed)),run);
  query(transaction(finish(run,'succeeded',successDetail)),'fixture_outcome_conflict');
  query(transaction(finish(run,'failed',failureDetail,ownerA)),'fixture_outcome_denied');
  assert.deepEqual(checkFailure(run),committed);
}

export function verifyFailure(){
  const run=acceptedRun();
  const persisted=checkFailure(run);
  assert.equal(query(transaction(finish(run,'failed',failureDetail))),run);
  assert.deepEqual(checkFailure(run),persisted);
}
