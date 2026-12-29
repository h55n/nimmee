import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createFixture,launchFixture} from './runner.ts';
import type {FixtureSnapshot} from './host.ts';

test('concurrent append and decision retries survive restart without repeating effects',{timeout:30000},async t=>{
  const config=createFixture();
  let host=await launchFixture(config);
  t.after(()=>host.close());
  const restart=async()=>{
    const previous=host.pid;
    await host.close();
    host=await launchFixture(config);
    assert.notEqual(host.pid,previous);
  };
  const client=await host.request('a','/client.ts');
  assert.match(await client.text(),/from ['"]\.\/selection\.ts['"]/);
  const module=await host.request('a','/selection.ts');
  assert.equal(module.status,200);
  assert.match(module.headers.get('content-type')??'',/javascript/);
  assert.match(await module.text(),/export function createRunSelection/);
  const append=async()=>{
    const response=await host.request('a','/fixture/append',{
      method:'POST',headers:{'idempotency-key':'replay-append'},
      body:JSON.stringify({id:'retry-note',parts:[{kind:'text',text:'Fictional reminder'}],mentions:['fixture-agent-a']})
    });
    assert.equal(response.status,202);
    return await response.json() as {runId:string};
  };
  const [first,second]=await Promise.all([append(),append()]);
  assert.deepEqual(first,second);
  const id=first.runId,path='/fixture/run/'+id;
  await restart();
  assert.deepEqual(await append(),first);
  assert.equal((await host.evidence('a',id)).queued.length,1);
  await host.advance('a',id);
  const waiting=await (await host.request('a',path)).json() as FixtureSnapshot;
  const approval=waiting.approval;
  assert.ok(approval);
  const decide=(choice:string,key='replay-decision')=>host.request('a',path+'/approval/'+approval.id,{
    method:'POST',headers:{'idempotency-key':key,'if-match':'"'+waiting.version+'"'},
    body:JSON.stringify({decision:choice,intentDigest:approval.effect.intentDigest})
  });
  const [one,two]=await Promise.all([decide('approve_once'),decide('approve_once')]);
  assert.equal(one.status,200);
  assert.equal(two.status,200);
  const accepted=await one.json();
  assert.deepEqual(await two.json(),accepted);
  await restart();
  assert.deepEqual(await (await decide('approve_once')).json(),accepted);
  assert.equal((await decide('deny')).status,409);
  assert.equal((await decide('deny','fresh-decision')).status,412);
  assert.equal((await host.evidence('a',id)).providerCount,0);
  await host.advance('a',id);
  const final=await (await host.request('a',path)).json() as FixtureSnapshot;
  assert.equal(final.state,'succeeded');
  assert.ok(final.receipt);
  await restart();
  assert.deepEqual(await (await decide('approve_once')).json(),accepted);
  await host.advance('a',id);
  assert.deepEqual(await (await host.request('a',path)).json(),final);
  assert.equal((await host.evidence('a',id)).providerCount,1);
  assert.equal((await host.request('b',path)).status,404);
});
