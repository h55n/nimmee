import {verifyFailure} from './outcome-proof.ts';
import {prepareRetry,verifyRetry} from './retry-proof.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {now as base} from '../billing/scheduler-fixture.ts';
import {A,B,scopeB,socketDirectory,psql,query,tx,data} from './private-ledger.ts';
import {signedAttempt} from './issuer-peer.ts';
import {recoverPending} from './recover.ts';
import {startCloudExecutionFixture,startDelegatedFixture} from './server.ts';

test('fresh process recovers a persisted split hold only after independent verification',async t=>{
  assert.equal(process.env.NIMMEE_PENDING_RESTART,'1');
  assert.equal(query('SHOW listen_addresses'),'');
  assert.equal(query('SHOW unix_socket_permissions'),'0700');
  verifyFailure();
  prepareRetry();
  const untouched=data(A);
  const pending={
    occurrences:1,accepted:1,commands:1,holds:1,unknown:1,outbox:1,receipts:0,settlements:0,
    weekUsed:0,weekHeld:5,monthUsed:0,monthHeld:5,prepaid:10,prepaidHeld:7
  };
  assert.deepEqual(data(B),pending);
  const lease=()=>query(`SELECT row_to_json(o) FROM cloud_queue.occurrence o WHERE workspace='${B}'`);
  const accepted=lease();
  assert.ok(accepted);
  const clock=base+180000;
  const blocked=():never=>{throw Error('Unexpected scheduling or route refresh during recovery');};
  const options={psql,socketDirectory,scope:scopeB,now:()=>clock,schedule:blocked,refresh:blocked};
  await assert.rejects(startDelegatedFixture(options,1,await signedAttempt('Agent-B')),{status:403});
  const open=async(canReconcile:boolean)=>{
    const host=await startCloudExecutionFixture({...options,enrollment:{device:1,memberRevision:1,deviceRevision:2},
      grant:()=>({...scopeB,expiresAtMs:clock+60000,canWake:false,canAdmit:false,canRead:true,canReconcile})});
    t.after(()=>host.close());
    return host;
  };
  const recovery=await open(true);
  assert.deepEqual(await recoverPending(recovery),{settled:0,replayed:0,pending:1,more:false});
  assert.deepEqual(data(B),pending);
  query(tx(B,"SELECT nimmee_billing.bind_charge('fixture-hold-b','synthetic','account0','synthetic-split-receipt',8)",'receipt_verifier'));
  await assert.rejects(recoverPending(await open(false)));
  assert.deepEqual(data(B),{...pending,receipts:1});
  assert.deepEqual(await recoverPending(recovery),{settled:1,replayed:0,pending:0,more:false});
  assert.deepEqual(await recoverPending(await open(true)),{settled:0,replayed:0,pending:0,more:false});
  assert.deepEqual(data(B),{...pending,unknown:0,receipts:1,settlements:1,weekUsed:5,weekHeld:0,monthUsed:5,monthHeld:0,prepaid:7,prepaidHeld:0});
  assert.equal(query(`SELECT prepaid_used,prepaid_held FROM nimmee_billing.allowance WHERE workspace_id='${B}' AND kind='month'`),'3|0');
  await verifyRetry();
  verifyFailure();
  assert.equal(lease(),accepted);
  assert.deepEqual(data(A),untouched);
});
