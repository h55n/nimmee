import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runScheduled,recoverScheduled,SerializationAbort,type Scheduler} from '../../../apps/api/billing/scheduler.ts';
import {fixture,command} from '../../../apps/api/billing/scheduler-fixture.ts';

function setup() {
  const calls:string[]=[];
  const ports:Scheduler={
    async lookup(){calls.push('lookup');return null;},
    async refresh(){calls.push('refresh');return fixture();},
    async commit(c,p,slots){
      calls.push('commit');
      assert.equal(slots,1);
      assert.deepEqual(p.reserve,['hold','run','plan',1,'r','v1','synthetic','account0','12']);
      return {...c,dispatch:true,state:'unknown',model:'m0',bindingRevision:'r1',provider:'synthetic',account:'account0',route:'r',revision:'v1',maximum:'12'};
    },
    async executeSynthetic(){calls.push('effect');},
    async recoverOne(){calls.push('recover');return false;}
  };
  return {calls,ports};
}
test('scheduler checks for a durable replay before authority changes',async()=>{
  const {calls,ports}=setup();
  ports.lookup=async()=>({dispatch:false,state:'settled'});
  assert.equal(await runScheduled(command,ports),'settled');
  assert.deepEqual(calls,[]);
});
test('fresh grant, due time and budget gate new attempts',async()=>{
  const {calls,ports}=setup();
  ports.refresh=async()=>null;
  assert.equal(await runScheduled(command,ports),'denied');
  ports.refresh=async()=>({...fixture(),due:Number.MAX_SAFE_INTEGER});
  assert.equal(await runScheduled(command,ports),'not_due');
  const f=fixture();
  ports.refresh=async()=>({...f,usage:{...f.usage,week:{...f.usage.week,used:100}}});
  assert.equal(await runScheduled(command,ports),'budget');
  assert.deepEqual(calls,['lookup','lookup','lookup']);
});
test('serialization retries refresh authority and execute once',async()=>{
  const {calls,ports}=setup();
  const commit=ports.commit;
  let attempts=0;
  ports.commit=async(...args)=>{if (++attempts<3) throw new SerializationAbort();return commit(...args);};
  assert.equal(await runScheduled(command,ports),'awaiting_receipt');
  assert.deepEqual(calls,['lookup','refresh','lookup','refresh','lookup','refresh','commit','effect']);
});
test('ambiguous commits and effect failures cannot retry dispatch',async()=>{
  const {calls,ports}=setup();
  ports.executeSynthetic=async()=>{calls.push('lost');throw new SerializationAbort();};
  assert.equal(await runScheduled(command,ports),'unknown');
  ports.commit=async()=>{throw new Error('ack lost');};
  await assert.rejects(runScheduled(command,ports),/ack lost/);
  assert.deepEqual(calls,['lookup','refresh','commit','lost','lookup','refresh']);
});
test('mismatched ticket blocks execution and retries are bounded',async()=>{
  const {calls,ports}=setup();
  const commit=ports.commit;
  ports.commit=async(...args)=>({...await commit(...args),account:'changed'});
  assert.equal(await runScheduled(command,ports),'unknown');
  ports.commit=async()=>{throw new SerializationAbort();};
  await assert.rejects(runScheduled(command,ports),SerializationAbort);
  assert.equal(calls.filter(x=>x==='refresh').length,4);
  assert.ok(!calls.includes('effect'));
  assert.equal(await recoverScheduled('scheduled',{async recoverOne(){return true;}}),16);
});
test('same price revision cannot substitute a model or binding revision',async()=>{
  for (const patch of [{model:'m1'},{bindingRevision:'r2'}]) {
    const {ports,calls}=setup();
    const commit=ports.commit;
    ports.commit=async(...args)=>({...await commit(...args),...patch});
    assert.equal(await runScheduled(command,ports),'unknown');
    assert.ok(!calls.includes('effect'));
  }
});
