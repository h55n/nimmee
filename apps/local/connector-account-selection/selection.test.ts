import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import type {DisplayResult} from '../connector-accounts/index.ts';
import {refresh,choose} from '../connector-accounts/test/fixture.ts';
import {createSelectionFixture,scope,snapshot,accounts,account} from './fixture.ts';
const linux={skip:process.platform!=='linux'};
function fixture(t:TestContext){const f=createSelectionFixture();t.after(()=>f.close());return f;}
function observed(value:DisplayResult){assert.equal(value.status,'snapshot');if(value.status!=='snapshot')throw new Error('Expected current synthetic snapshot');return value;}
const selected=(id:string)=>({state:'selected',accountId:id,accountRevision:1,statusRevision:1});
test('explicit choice persists and native exact replay does not create another durable receipt',linux,t=>{
  const f=fixture(t);
  assert.deepEqual(f.read(),{status:'refresh-required',localRevision:0,brokerRevision:1});
  assert.equal(f.counts().receipts,0);
  const sync=f.refresh(refresh());assert.equal(sync.outcome,'confirmed');if(sync.outcome!=='confirmed')return assert.fail();
  assert.deepEqual(sync.view.choice,{state:'requires-choice'});assert.equal(sync.view.accounts.length,accounts.length);assert.equal(f.counts().receipts,1);
  for(const id of ['pending','expired','offline','revoked','unknown'])assert.deepEqual(f.select(choose(id)),{outcome:'rejected'});
  assert.equal(f.counts().receipts,1);
  const request=choose('beta'),first=f.select(request);assert.equal(first.outcome,'confirmed');if(first.outcome!=='confirmed')return assert.fail();
  assert.deepEqual(first.view.choice,selected('beta'));assert.deepEqual(f.select(request),first);assert.equal(f.counts().receipts,2);
  f.reopen();assert.deepEqual(observed(f.read()).choice,selected('beta'));assert.deepEqual(f.select(request),first);assert.equal(f.counts().receipts,2);
  assert.deepEqual(f.select(choose('alpha')),{outcome:'rejected'});
});
test('single available is suggestion only; competing authorized edits cannot silently substitute a choice',linux,t=>{
  const f=fixture(t);f.setReply({status:'current',snapshot:snapshot(1,[account('alpha')])});
  assert.equal(f.refresh(refresh()).outcome,'confirmed');assert.deepEqual(observed(f.read()).choice,{state:'single-available',accountId:'alpha'});
  assert.equal(f.counts().receipts,1);
  const other=f.competing();t.after(()=>other.close());
  const second=other.port.refresh(refresh('other-refresh',1,1));assert.equal(second.outcome,'confirmed');
  assert.deepEqual(f.select(choose('alpha')),{outcome:'changed'});assert.equal(observed(f.read()).choice.state,'single-available');
  const choice=other.port.select(choose('alpha',2,'explicit'));assert.equal(choice.outcome,'confirmed');assert.deepEqual(observed(f.read()).choice,selected('alpha'));
  assert.equal(f.counts().receipts,3);
});
test('broker change invalidates the old choice; denied, hidden or foreign scope releases no labels',linux,t=>{
  const f=fixture(t);assert.equal(f.refresh(refresh()).outcome,'confirmed');assert.equal(f.select(choose()).outcome,'confirmed');
  const only=[account('beta')];f.setReply({status:'current',snapshot:snapshot(2,only)});
  assert.deepEqual(f.read(),{status:'refresh-required',localRevision:2,brokerRevision:2});
  assert.deepEqual(f.select(choose('alpha',2,'stale')),{outcome:'changed'});
  const fresh=f.refresh(refresh('new-broker',2,2));assert.equal(fresh.outcome,'confirmed');if(fresh.outcome!=='confirmed')return assert.fail();
  assert.equal(fresh.view.choice.state,'invalidated');assert.equal(JSON.stringify(fresh).includes('alpha'),false);assert.equal(f.counts().receipts,3);
  assert.equal(f.borrow({...scope,actorId:'foreign'}).read().status,'denied');
  f.setReply({status:'denied'});assert.deepEqual(f.read(),{status:'denied'});
  assert.deepEqual(f.select(choose('beta',3,'denied',2)),{outcome:'unknown'});assert.equal(f.counts().receipts,3);
  f.setReply({status:'unavailable'});assert.deepEqual(f.read(),{status:'unavailable'});
  f.setReply({status:'current',snapshot:snapshot(2,only)});f.reopen();assert.equal(observed(f.read()).choice.state,'invalidated');
  assert.equal(f.select(choose('beta',3,'explicit-new',2)).outcome,'confirmed');assert.deepEqual(observed(f.read()).choice,selected('beta'));
});
test('fresh disclosure fails after real commit, requiring explicit inspection not repeated mutation',linux,t=>{
  const f=fixture(t);assert.equal(f.refresh(refresh()).outcome,'confirmed');
  let calls=0;f.broker.onResolve(()=>++calls>=5?{status:'denied'}:f.broker.reply);
  assert.deepEqual(f.select(choose()),{outcome:'unknown'});assert.equal(calls,5);
  assert.equal(f.counts().receipts,2);f.broker.onResolve(()=>f.broker.reply);f.reopen();
  assert.deepEqual(observed(f.read()).choice,selected('alpha'));assert.equal(f.counts().receipts,2);
  assert.deepEqual(f.select({...choose('beta',2,'bad'),actorId:'forged'}),{outcome:'rejected'});
  assert.equal(f.counts().receipts,2);
});

if(process.platform!=='linux')test('existing dedicated account store is unsupported on this platform',()=>{
  assert.throws(()=>createSelectionFixture(),/Dedicated private connector account metadata database required/);
});
