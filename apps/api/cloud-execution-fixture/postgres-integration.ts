import {signedAttempt} from './issuer-peer.ts';
import {recoverPending} from './recover.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {statSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {test} from 'node:test';
import {fixture as nativeFixture,now as base} from '../billing/scheduler-fixture.ts';
import type {CloudAttempt} from '../cloud-admission/plan.ts';
import {startDelegatedFixture,startCloudExecutionFixture,type Scope,type Grant,type Schedule,type FixtureOptions} from './server.ts';

const A='aaaaaaaa-0000-4000-8000-000000000101',B='aaaaaaaa-0000-4000-8000-000000000102';
const ownerA='aaaaaaaa-0000-4000-8000-000000000111',ownerB='aaaaaaaa-0000-4000-8000-000000000112',ownerC='aaaaaaaa-0000-4000-8000-000000000113';
const routineA='aaaaaaaa-0000-4000-8000-000000000121',routineB='aaaaaaaa-0000-4000-8000-000000000122',routineC='aaaaaaaa-0000-4000-8000-000000000123';
const worker='aaaaaaaa-0000-4000-8000-000000000131';
const scopeA:Scope={workspace:A,owner:ownerA,routine:routineA,worker,epoch:'1',revision:'1',grantRevision:'1',generation:'fixture-grant-a'};
const scopeB:Scope={...scopeA,workspace:B,owner:ownerB,routine:routineB,generation:'fixture-grant-b'};
const scopeC:Scope={...scopeA,owner:ownerC,routine:routineC,generation:'fixture-grant-c'};
const socketDirectory=process.env.PGHOST??'',dir=process.env.PG_BINDIR??'';
if(process.env.NIMMEE_DISPOSABLE!=='cloud-execution-fixture'||!isAbsolute(socketDirectory)||!isAbsolute(dir)||!statSync(socketDirectory).isDirectory()||(statSync(socketDirectory).mode&0o777)!==0o700)throw new Error('Private disposable PostgreSQL harness only');
const psql=join(dir,'psql');
const dbEnv={PATH:dir,HOME:process.env.HOME??socketDirectory,LANG:'C',LC_ALL:'C',PGHOST:socketDirectory,PGPORT:'5432',PGDATABASE:'postgres',PGUSER:'test_admin',PGCLIENTENCODING:'UTF8'};
function query(sql:string,error?:string):string{
  const out=spawnSync(psql,['-X','-qAt','-v','ON_ERROR_STOP=1'],{input:sql,encoding:'utf8',timeout:12000,env:dbEnv});
  if(error!==undefined){assert.notEqual(out.status,0);assert.match(out.stderr,new RegExp(error));}
  else assert.equal(out.status,0,'Private PostgreSQL statement failed');
  return out.stdout.trim();
}
const tx=(workspace:string,sql:string,role='ledger_worker')=>`BEGIN ISOLATION LEVEL SERIALIZABLE; SET LOCAL ROLE ${role}; SET LOCAL nimmee.workspace_id='${workspace}'; SET LOCAL statement_timeout='6s'; ${sql}; COMMIT;`;
function data(workspace:string){
  return JSON.parse(query(`SELECT json_build_object(
    'occurrences',(SELECT count(*) FROM cloud_queue.occurrence WHERE workspace='${workspace}'),
    'accepted',(SELECT count(*) FROM cloud_queue.occurrence WHERE workspace='${workspace}' AND accepted_at IS NOT NULL),
    'commands',(SELECT count(*) FROM nimmee_billing.delivery_command WHERE workspace_id='${workspace}'),
    'holds',(SELECT count(*) FROM nimmee_billing.usage_hold WHERE workspace_id='${workspace}'),
    'unknown',(SELECT count(*) FROM nimmee_billing.usage_hold WHERE workspace_id='${workspace}' AND state='unknown'),
    'outbox',(SELECT count(*) FROM nimmee_billing.dispatch_outbox WHERE workspace_id='${workspace}'),
    'receipts',(SELECT count(*) FROM nimmee_billing.charge_binding WHERE workspace_id='${workspace}'),
    'settlements',(SELECT count(*) FROM nimmee_billing.settlement WHERE workspace_id='${workspace}'),
    'weekUsed',(SELECT included_used FROM nimmee_billing.allowance WHERE workspace_id='${workspace}' AND id='w2'),
    'weekHeld',(SELECT included_held FROM nimmee_billing.allowance WHERE workspace_id='${workspace}' AND id='w2'),
    'monthUsed',(SELECT included_used FROM nimmee_billing.allowance WHERE workspace_id='${workspace}' AND id='m2'),
    'monthHeld',(SELECT included_held FROM nimmee_billing.allowance WHERE workspace_id='${workspace}' AND id='m2'),
    'prepaid',(SELECT prepaid_balance FROM nimmee_billing.wallet WHERE workspace_id='${workspace}'),
    'prepaidHeld',(SELECT prepaid_held FROM nimmee_billing.wallet WHERE workspace_id='${workspace}'));`));
}
function refresh(command:CloudAttempt,nowMs:number){
  const actual=data(command.workspace),f=nativeFixture(command.workspace);
  return {usage:{...f.usage,activeRuns:actual.unknown,expires:nowMs+60000,week:{...f.usage.week,used:actual.weekUsed,held:actual.weekHeld},month:{...f.usage.month,used:actual.monthUsed,held:actual.monthHeld}},
    request:{...f.request,request:command.request,intentDigest:command.intentDigest},registry:{...f.registry,expires:nowMs+50000,routes:f.registry.routes.map(route=>({...route,
      quote:route.quote===null?null:{...route.quote,request:command.request,intentDigest:command.intentDigest,starts:nowMs,expires:nowMs+30000},
      measurement:route.measurement===null?null:{...route.measurement,expires:nowMs+20000}}))}};
}
const sessionHeader='x-nimmee-fixture-session';
const first=(suffix:string):Schedule=>({slotMs:base,followingMs:base+60000,step:'plan',hold:'fixture-hold-'+suffix,request:'req',intentDigest:'a'.repeat(64)});
const isRun=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(value);

test('actual private loopback service: due, leases, lost committed response, held unknown, independently verified receipt and scoped reconnect',async t=>{
  assert.equal(query('SHOW listen_addresses'),'');assert.equal(query('SHOW unix_socket_permissions'),'0700');
  let now=base-1,schedule=first('a');let grantPatch:Partial<Grant>={};let holdRefresh=false,advanceOnRead=0;
  let reviseAllowance:(()=>void)|undefined;
  let advanceDuringRefresh=false;
  let pause:Promise<void>|undefined;
  let entered:(()=>void)|undefined;
  let drift:Partial<Grant>|undefined;
  async function refreshWithDrift(command:CloudAttempt,at:number){
    const observed=refresh(command,at);
    entered?.();
    await pause;
    reviseAllowance?.();
    if(advanceDuringRefresh)now+=10000;
    if(drift){grantPatch=drift;drift=undefined;}
    return observed;
  }
  const grantFor=(scope:Scope):Grant=>({...scope,expiresAtMs:now+10000,canWake:true,canAdmit:true,canRead:true,canReconcile:true});
  const options=(scope:Scope,scheduled:()=>Schedule,patch=false)=>({psql,socketDirectory,scope,enrollment:{device:1,memberRevision:1,deviceRevision:1},now:()=>{if(patch&&advanceOnRead>0&&--advanceOnRead===0)now+=9999;return now;},grant:()=>({...grantFor(scope),...(patch?grantPatch:{})}),schedule:scheduled,refresh:(command:CloudAttempt,at:number)=>holdRefresh&&patch?new Promise<never>(()=>{}):patch?refreshWithDrift(command,at):refresh(command,at)});
  type Host=Awaited<ReturnType<typeof startCloudExecutionFixture>>;
  const hosts=new Set<Host>();t.after(async()=>{for(const item of hosts)await item.close();});
  async function start(opts:FixtureOptions){const host=await startCloudExecutionFixture(opts);hosts.add(host);return host;}
  const opts=options(scopeA,()=>schedule,true);let host=await start(opts);
  let siblingSchedule=first('c');
  const other=await start(options(scopeB,()=>first('b'))),sibling=await start(options(scopeC,()=>siblingSchedule));
  async function post(h:Host,path:string,body:unknown,expected=200,headers:Record<string,string>={}){
    const res=await fetch(h.url+'/fixture/'+path,{method:'POST',headers:{[sessionHeader]:h.session,origin:h.url,'content-type':'application/json; charset=utf-8',...headers},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000)});
    assert.equal(res.status,expected,path);const result=await res.json();
    if(expected!==200)assert.deepEqual(result,{code:expected===400?'invalid':expected===409?'conflict':'unavailable'});return result;
  }
  const page=(h=host,cursor:string|null=null,limit=50,code=200)=>post(h,'history',{cursor,limit},code);
  const initial=data(A),foreignInitial=data(B);
  await post(host,'wake',{},403,{[sessionHeader]:other.session});await post(host,'wake',{},403,{origin:other.url});
  await post(host,'wake',{workspace:B},400);await post(host,'claim',{worker:scopeB.worker},400);await post(host,'wake',{},409);
  assert.deepEqual(await page(),{rows:[],next:null});assert.deepEqual(data(A),initial);assert.deepEqual(data(B),foreignInitial);
  now=base;grantPatch={expiresAtMs:now};await post(host,'wake',{},403);grantPatch={workspace:B};await post(host,'wake',{},403);
  grantPatch={canWake:false};await post(host,'wake',{},403);grantPatch={owner:ownerC};await post(host,'wake',{},403);grantPatch={};
  assert.deepEqual(data(A),initial);
  let grantCalls=0;
  const retiring:Host=await start({...opts,grant:()=>{
    if(++grantCalls===4)void retiring.close();
    return grantFor(scopeA);
  }});
  await assert.rejects(post(retiring,'wake',{}),error=>error instanceof TypeError);
  await retiring.close();
  hosts.delete(retiring);
  assert.equal(grantCalls,4);
  assert.deepEqual(data(A),initial);
  assert.deepEqual(data(B),foreignInitial);
  const unenrolled=await start({...opts,enrollment:undefined});
  await post(unenrolled,'wake',{},403);
  await page(unenrolled,null,1,403);
  assert.deepEqual(data(A),initial);
  await unenrolled.close();hosts.delete(unenrolled);
  const firstWake=await post(host,'wake',{});assert.deepEqual(Object.keys(firstWake),['run']);assert.ok(isRun(firstWake.run));const run=firstWake.run;
  assert.deepEqual(await post(host,'wake',{}),{run});assert.deepEqual(data(A),{...initial,occurrences:1,commands:1});
  if(process.env.NIMMEE_HOLD_VARIANT==='guarded'){
    siblingSchedule={...first('c'),hold:schedule.hold};
    const before=data(A);
    await post(sibling,'wake',{},409);
    assert.deepEqual(data(A),before);
    assert.deepEqual((await page(sibling)).rows,[]);
    assert.deepEqual(await post(host,'wake',{}),{run});
    siblingSchedule=first('c');
  }
  const row=(status:string)=>({run,status,due:'2027-02-01T00:00:00.000000Z'});
  assert.deepEqual(await page(),{rows:[row('queued')],next:null});assert.deepEqual(await page(sibling),{rows:[],next:null});assert.deepEqual(await page(other),{rows:[],next:null});
  const claimed=await post(host,'claim',{});assert.equal(claimed.offer.run,run);assert.equal(claimed.offer.generation,1);assert.deepEqual(await post(host,'claim',{}),{offer:null});
  assert.deepEqual((await page()).rows,[row('leased')]);now=base+30001;
  const reclaimed=await post(host,'claim',{});assert.equal(reclaimed.offer.run,run);assert.equal(reclaimed.offer.generation,2);
  const offer={run,generation:2};await post(host,'admit',{...offer,generation:1},409);await post(host,'admit',{...offer,hold:'arbitrary'},400);
  grantPatch={canAdmit:false};await post(host,'admit',offer,403);grantPatch={grantRevision:'2'};await post(host,'admit',offer,403);grantPatch={};
  const leased={...initial,occurrences:1,commands:1};
  function enrolled(device:1|2,memberRevision:1|2,deviceRevision:1|2,duringRefresh?:()=>void){
    const check=`BEGIN READ ONLY; SET LOCAL ROLE fixture_access_reader;
      SELECT EXISTS(SELECT FROM fixture_access.member m JOIN fixture_access.device d USING(workspace,subject)
        WHERE m.workspace='${A}' AND m.subject='${ownerA}' AND d.device=${device} AND m.enabled AND d.active
        AND m.revision=${memberRevision} AND d.revision=${deviceRevision}); COMMIT;`;
    return start({...opts,enrollment:{device,memberRevision,deviceRevision},
      grant:()=>query(check)==='t'?{...grantFor(scopeA),canWake:false,canReconcile:false}:undefined,
      refresh:(command,at)=>{
        const result=refresh(command,at);
        duringRefresh?.();
        return result;
      }
    });
  }
  const revokeDevice=()=>query(`UPDATE fixture_access.device SET active=false,revision=2
    WHERE workspace='${A}' AND subject='${ownerA}' AND device=1`);
  const revokeMembership=()=>query(`UPDATE fixture_access.member SET enabled=false,revision=2
    WHERE workspace='${A}' AND subject='${ownerA}'`);
  const firstDevice=await enrolled(1,1,1,revokeDevice);
  const secondDevice=await enrolled(2,1,1,revokeMembership);
  assert.deepEqual((await page(firstDevice)).rows,[row('leased')]);
  await post(firstDevice,'wake',{},403);
  await page(secondDevice,null,1,200);
  await post(secondDevice,'admit',offer,403,{[sessionHeader]:firstDevice.session});
  await post(firstDevice,'admit',offer,403);
  await page(firstDevice,null,1,403);
  assert.deepEqual(data(A),leased);
  assert.deepEqual((await page(secondDevice)).rows,[row('leased')]);
  query(`UPDATE fixture_access.device SET active=true WHERE workspace='${A}' AND device=1`);
  await page(firstDevice,null,1,403);
  const replacementDevice=await enrolled(1,1,2);
  assert.deepEqual((await page(replacementDevice)).rows,[row('leased')]);
  await post(secondDevice,'admit',offer,403);
  await page(replacementDevice,null,1,403);
  await page(secondDevice,null,1,403);
  query(`UPDATE fixture_access.member SET enabled=true WHERE workspace='${A}' AND subject='${ownerA}'`);
  await page(secondDevice,null,1,403);
  const replacementMember=await enrolled(2,2,1);
  assert.deepEqual((await page(replacementMember)).rows,[row('leased')]);
  assert.deepEqual(data(A),leased);
  assert.deepEqual(data(B),foreignInitial);
  for(const item of [firstDevice,secondDevice,replacementDevice,replacementMember]){
    await item.close();hosts.delete(item);
  }
  await post(host,'admit',offer,403);
  await post(host,'claim',{},403);
  assert.deepEqual(data(A),leased);
  await host.close();hosts.delete(host);
  opts.enrollment={device:1,memberRevision:2,deviceRevision:2};
  host=await start(opts);
  let revokedAtBoundary=false;
  const stale=await start({...opts,refresh:(command,at)=>{
    const observed=refresh(command,at);
    query(`UPDATE fixture_access.device SET active=false,revision=3 WHERE workspace='${A}' AND subject='${ownerA}' AND device=1`);
    revokedAtBoundary=true;
    return observed;
  }});
  await post(stale,'admit',offer,403);
  assert.equal(revokedAtBoundary,true);
  assert.deepEqual(data(A),leased);
  assert.deepEqual(data(B),foreignInitial);
  await stale.close();hosts.delete(stale);
  query(`UPDATE fixture_access.device SET active=true WHERE workspace='${A}' AND subject='${ownerA}' AND device=1`);
  await post(host,'admit',offer,403);
  await host.close();hosts.delete(host);
  opts.enrollment={device:1,memberRevision:2,deviceRevision:3};
  host=await start(opts);
  advanceDuringRefresh=true;
  await post(host,'admit',offer,403);
  advanceDuringRefresh=false;
  assert.deepEqual(data(A),leased);
  assert.deepEqual(data(B),foreignInitial);
  const blocked=new Promise<void>(resolve=>{entered=resolve;});
  let resume!:()=>void;
  pause=new Promise<void>(resolve=>{resume=resolve;});
  const interrupted=assert.rejects(post(host,'admit',offer),error=>error instanceof TypeError);
  await Promise.race([blocked,interrupted.then(()=>assert.fail('Admission ended before refresh'))]);
  const closing=host.close();
  resume();
  await Promise.all([closing,interrupted]);
  hosts.delete(host);
  entered=undefined;pause=undefined;
  host=await start(opts);
  assert.deepEqual(data(A),leased);
  assert.deepEqual((await page()).rows,[row('leased')]);
  for(const changed of [{owner:ownerC},{generation:'replacement'},{canAdmit:false},{expiresAtMs:now}]){
    drift=changed;
    await post(host,'admit',offer,403);
    assert.equal(drift,undefined);
    grantPatch={};
    assert.deepEqual(data(A),{...initial,occurrences:1,commands:1});
    assert.deepEqual(data(B),foreignInitial);
    assert.deepEqual((await page()).rows,[row('leased')]);
  }
  assert.deepEqual(data(A),{...initial,occurrences:1,commands:1});holdRefresh=true;await post(host,'admit',offer,503);holdRefresh=false;assert.deepEqual(data(A),{...initial,occurrences:1,commands:1});
  function limits(week:number,month:number){
    const rows=query(`UPDATE nimmee_billing.allowance SET included_limit=CASE WHEN kind='week' THEN ${week} ELSE ${month} END
      WHERE workspace_id='${A}' RETURNING kind;`);
    assert.deepEqual(rows.split('\n').sort(),['month','week']);
  }
  for(const [week,month] of [[11,100],[100,11],[0,0]] as const){
    let changes=0;
    reviseAllowance=()=>{limits(week,month);changes++;};
    await post(host,'admit',offer,409);
    reviseAllowance=undefined;
    assert.equal(changes,1);
    assert.deepEqual(data(A),leased);
    assert.deepEqual(data(B),foreignInitial);
    assert.deepEqual((await page()).rows,[row('leased')]);
    assert.equal(query(`SELECT string_agg(included_limit::text,',' ORDER BY kind) FROM nimmee_billing.allowance WHERE workspace_id='${A}'`),month+','+week);
    limits(100,100);
  }
  limits(12,12);
  host.loseNextAdmissionResponse();await assert.rejects(post(host,'admit',offer),error=>error instanceof TypeError);
  const held={...initial,occurrences:1,commands:1,accepted:1,holds:1,unknown:1,outbox:1,weekHeld:12,monthHeld:12};
  assert.deepEqual(data(A),held);assert.deepEqual(data(B),foreignInitial);assert.equal(query(`SELECT max_cost,state,account_id FROM nimmee_billing.usage_hold WHERE workspace_id='${A}'`),'12|unknown|account0');
  query(tx(A,`SELECT nimmee_billing.cancel_pending('${schedule.hold}')`),'cancel_unavailable');assert.deepEqual(data(A),held);
  const session=host.session;await host.close();hosts.delete(host);host=await start(opts);assert.notEqual(host.session,session);
  await post(host,'history',{cursor:null,limit:50},403,{[sessionHeader]:session});assert.deepEqual((await page()).rows,[row('reconciling')]);
  now=base+60002;grantPatch={expiresAtMs:now};await post(host,'admit',offer,403);grantPatch={};
  assert.deepEqual(await post(host,'admit',offer),{state:'unknown',dispatch:false});assert.deepEqual(await post(host,'claim',{}),{offer:null});
  await post(host,'reconcile',{run},409);await post(host,'reconcile',{run,receipt:'client-supplied'},400);assert.deepEqual(data(A),held);
  const receipt='synthetic-independent-receipt-a';const bind=(workspace:string,account:string,role='receipt_verifier')=>tx(workspace,`SELECT nimmee_billing.bind_charge('${schedule.hold}','synthetic','${account}','${receipt}',3)`,role);
  query(bind(B,'account0'),'charge_binding_rejected');query(bind(A,'wrong-account'),'charge_binding_rejected');query(bind(A,'account0','ledger_worker'),'permission denied');
  assert.deepEqual(data(A),held);assert.deepEqual(data(B),foreignInitial);query(bind(A,'account0'));query(bind(A,'account0'));
  const verified={...held,receipts:1};assert.deepEqual(data(A),verified);grantPatch={canReconcile:false};await post(host,'reconcile',{run},403);grantPatch={};
  assert.deepEqual(data(A),verified);
  query(`UPDATE fixture_access.member SET revision=3 WHERE workspace='${A}' AND subject='${ownerA}'`);
  await post(host,'reconcile',{run},403);
  assert.deepEqual(data(A),verified);
  await host.close();hosts.delete(host);
  opts.enrollment={device:1,memberRevision:3,deviceRevision:3};
  host=await start(opts);
  const rival=await start(opts);
  const settle=async(h:Host)=>{
    const response=await fetch(h.url+'/fixture/reconcile',{method:'POST',headers:{[sessionHeader]:h.session,origin:h.url,'content-type':'application/json; charset=utf-8'},body:JSON.stringify({run}),redirect:'error',signal:AbortSignal.timeout(15000)});
    const result=await response.json();
    if(response.status===409){
      assert.deepEqual(result,{code:'conflict'});
      return 'conflict';
    }
    assert.equal(response.status,200);
    assert.equal(typeof result.replay,'boolean');
    assert.deepEqual(result,{state:'settled',replay:result.replay});
    return result.replay?'replay':'first';
  };
  const outcomes=await Promise.all([settle(host),settle(rival)]);
  assert.equal(outcomes.filter(value=>value==='first').length,1);
  assert.deepEqual(await post(rival,'reconcile',{run}),{state:'settled',replay:true});
  await rival.close();hosts.delete(rival);
  assert.deepEqual(await post(host,'reconcile',{run}),{state:'settled',replay:true});
  const settled={...verified,unknown:0,settlements:1,weekHeld:0,monthHeld:0,weekUsed:3,monthUsed:3};assert.deepEqual(data(A),settled);
  assert.equal(query(`SELECT reported,included,prepaid,operator_risk FROM nimmee_billing.settlement WHERE workspace_id='${A}'`),'3|3|0|0');assert.deepEqual((await page()).rows,[row('settled')]);
  assert.deepEqual(await post(host,'admit',offer),{state:'settled',dispatch:false});assert.deepEqual(data(A),settled);
  schedule={...schedule,slotMs:base+60000,followingMs:null,hold:'fixture-hold-a-second'};const second=(await post(host,'wake',{})).run;assert.ok(isRun(second));assert.notEqual(second,run);
  const newer=await page(host,null,1);assert.deepEqual(newer.rows,[{run:second,status:'queued',due:'2027-02-01T00:01:00.000000Z'}]);assert.equal(typeof newer.next,'string');assert.notEqual(newer.next,second);
  const cursor=newer.next;assert.deepEqual(await page(host,cursor,1),{rows:[row('settled')],next:null});
  query(`UPDATE fixture_access.device SET revision=4 WHERE workspace='${A}' AND subject='${ownerA}' AND device=1`);
  await page(host,cursor,1,403);
  await page(host,null,1,403);
  await host.close();hosts.delete(host);
  opts.enrollment={device:1,memberRevision:3,deviceRevision:4};
  host=await start(opts);
  assert.deepEqual((await page(host,null,1)).rows,newer.rows);
  const job=options(scopeB,()=>first('b'));
  const delegate=async(subject='Agent-B',issuer='https://issuer.example',device=1,settings:FixtureOptions=job)=>{
    const h=await startDelegatedFixture(settings,device,await signedAttempt(subject,issuer));
    hosts.add(h);
    return h;
  };
  query(`INSERT INTO fixture_access.identity_link VALUES
    ('https://issuer.example','Agent-B','${ownerB}',1,true),
    ('https://issuer.example','Alias','${ownerB}',1,true)`);
  await assert.rejects(delegate(),{status:403});
  query(`INSERT INTO fixture_access.delegation
    (issuer,external_subject,workspace,subject,device,routine,worker,link_revision,member_revision,device_revision,epoch,grant_revision,revision,expires_ms,maximum,enabled)
    VALUES ('https://issuer.example','Agent-B','${B}','${ownerB}',1,'${routineB}','${worker}',1,1,1,1,1,1,${now+600000},12,true)`);
  await assert.rejects(delegate('Alias'),{status:403});
  await assert.rejects(delegate('agent-b'),{status:403});
  await assert.rejects(delegate('Agent-B','https://foreign.example'),{status:403});
  await assert.rejects(delegate(undefined,undefined,2),{status:403});
  await assert.rejects(delegate(undefined,undefined,1,{...job,scope:scopeA}),{status:403});
  for(const scope of [
    {...scopeB,worker:'aaaaaaaa-0000-4000-8000-000000000132'},
    {...scopeB,epoch:'2'},
    {...scopeB,grantRevision:'2'}
  ]){
    await assert.rejects(delegate(undefined,undefined,1,{...job,scope}),{status:403});
  }
  const workerHost=await delegate();
  await page(workerHost,null,1,403);
  await post(workerHost,'reconcile',{run},403);
  const otherRun=(await post(workerHost,'wake',{})).run,siblingRun=(await post(sibling,'wake',{})).run;assert.ok(isRun(otherRun)&&isRun(siblingRun));
  await page(other,cursor,1,409);await page(sibling,cursor,1,409);assert.equal((await page(other)).rows[0].run,otherRun);assert.equal((await page(sibling)).rows[0].run,siblingRun);
  await post(host,'claim',{},409);assert.equal(query(`SELECT generation FROM cloud_queue.occurrence WHERE run_id='${siblingRun}'`),'0');
  const siblingOffer=await post(sibling,'claim',{});assert.equal(siblingOffer.offer.run,siblingRun);assert.equal(query(`SELECT generation FROM cloud_queue.occurrence WHERE run_id='${second}'`),'0');
  assert.deepEqual((await page()).rows.map((r:{run:string})=>r.run),[second,run]);await page(host,otherRun,1,400);await page(host,siblingRun,1,400);
  grantPatch={canRead:false};await page(host,null,1,403);grantPatch={owner:ownerC};await page(host,null,1,403);grantPatch={};
  const delayedCursor=(await page(host,null,1)).next;
  assert.equal(typeof delayedCursor,'string');now+=1;advanceOnRead=5;
  await page(host,delayedCursor,1,409);assert.equal(advanceOnRead,0);
  const expiryCursor=(await page(host,null,1)).next;now+=30001;await page(host,expiryCursor,1,409);
  const liveCursor=(await page(host,null,1)).next;assert.equal(typeof liveCursor,'string');await host.close();hosts.delete(host);host=await start(opts);await page(host,liveCursor,1,409);
  assert.deepEqual((await page()).rows.map((r:{run:string})=>r.run),[second,run]);
  const beforeRevoke=data(A),otherBeforeRevoke=data(B),revokingCursor=(await page(host,null,1)).next;query(`UPDATE cloud_queue.routine SET grant_revision=2 WHERE workspace='${A}' AND id='${routineA}';`);
  await page(host,null,1,409);await page(host,revokingCursor,1,409);await post(host,'wake',{},409);await post(host,'admit',offer,409);await post(host,'reconcile',{run},409);
  assert.deepEqual(data(A),beforeRevoke);assert.deepEqual(data(B),otherBeforeRevoke);assert.deepEqual(beforeRevoke,{...settled,occurrences:3,commands:3});assert.deepEqual(otherBeforeRevoke,{...foreignInitial,occurrences:1,commands:1});
  assert.deepEqual((await page(sibling)).rows.map((r:{run:string})=>r.run),[siblingRun]);
  const candidate=(await post(workerHost,'claim',{})).offer;
  assert.equal(candidate.run,otherRun);
  const lease={run:otherRun,generation:candidate.generation};
  const leaseState=()=>query(`SELECT row_to_json(o) FROM cloud_queue.occurrence o WHERE workspace='${B}' AND run_id='${otherRun}'`);
  const originalLease=leaseState();
  assert.ok(originalLease);
  function configure(consent:boolean,cap:number,balance:number,included=5){
    query(`BEGIN;
      UPDATE nimmee_billing.wallet SET allow_prepaid=${consent},prepaid_balance=${balance} WHERE workspace_id='${B}';
      UPDATE nimmee_billing.allowance SET included_limit=${included},prepaid_limit=CASE WHEN kind='month' THEN ${cap} ELSE 0 END WHERE workspace_id='${B}';
      COMMIT;`);
  }
  let change:(()=>void)|undefined,arrivals=0;
  let release!:()=>void;
  const barrier=new Promise<void>(resolve=>{release=resolve;});
  const paidOptions={...options(scopeB,()=>first('b')),refresh:async(command:CloudAttempt,at:number)=>{
    const snapshot=refresh(command,at),usage=snapshot.usage;
    if(change)change();
    else{
      if(++arrivals===2)release();
      await barrier;
    }
    return {...snapshot,usage:{...usage,week:{...usage.week,limit:5},month:{...usage.month,limit:5},
      wallet:{...usage.wallet,consent:true,balance:10,monthCap:7}}};
  }};
  const startPaid=()=>delegate(undefined,undefined,1,paidOptions);
  configure(true,7,10);
  const unchanged={...otherBeforeRevoke,prepaid:10};
  const staleWorker=await startPaid();
  for(const mutation of [
    "UPDATE fixture_access.delegation SET maximum=11",
    "UPDATE fixture_access.delegation SET enabled=false",
    "UPDATE fixture_access.identity_link SET enabled=false WHERE external_subject='Agent-B'",
    `UPDATE fixture_access.delegation SET expires_ms=${now}`,
    "UPDATE fixture_access.delegation SET revision=2"
  ]){
    let observed=false;
    change=()=>{query(mutation);observed=true;};
    await post(staleWorker,'admit',lease,403);
    assert.equal(observed,true);
    assert.deepEqual(data(B),unchanged);
    assert.deepEqual(data(A),beforeRevoke);
    query(`UPDATE fixture_access.delegation SET enabled=true,maximum=12,expires_ms=${now+600000};
      UPDATE fixture_access.identity_link SET enabled=true WHERE external_subject='Agent-B'`);
  }
  await post(staleWorker,'claim',{},403);
  await post(workerHost,'wake',{},403);
  const identityWorker=await startPaid();
  let identityChanged=false;
  change=()=>{
    query("UPDATE fixture_access.identity_link SET revision=2 WHERE issuer='https://issuer.example' AND external_subject='Agent-B'");
    identityChanged=true;
  };
  await post(identityWorker,'admit',lease,403);
  assert.ok(identityChanged);
  await post(identityWorker,'wake',{},403);
  await post(identityWorker,'claim',{},403);
  await assert.rejects(startPaid(),{status:403});
  assert.equal(leaseState(),originalLease);
  assert.deepEqual(data(B),unchanged);
  assert.deepEqual(data(A),beforeRevoke);
  query(`UPDATE fixture_access.delegation SET link_revision=2,revision=3
    WHERE workspace='${B}' AND subject='${ownerB}' AND device=1 AND routine='${routineB}' AND worker='${worker}'`);
  await post(identityWorker,'claim',{},403);
  assert.equal(leaseState(),originalLease);
  await identityWorker.close();hosts.delete(identityWorker);
  const deviceWorker=await startPaid();
  let deviceChanged=false;
  change=()=>{
    query(`UPDATE fixture_access.device SET revision=2 WHERE workspace='${B}' AND subject='${ownerB}' AND device=1`);
    deviceChanged=true;
  };
  await post(deviceWorker,'admit',lease,403);
  assert.ok(deviceChanged);
  await post(deviceWorker,'claim',{},403);
  await page(other,null,1,403);
  await assert.rejects(startPaid(),{status:403});
  assert.equal(leaseState(),originalLease);
  assert.deepEqual(data(B),unchanged);
  assert.deepEqual(data(A),beforeRevoke);
  query(`UPDATE fixture_access.delegation SET device_revision=2,revision=4
    WHERE workspace='${B}' AND subject='${ownerB}' AND device=1 AND routine='${routineB}' AND worker='${worker}'`);
  await post(deviceWorker,'wake',{},403);
  await deviceWorker.close();hosts.delete(deviceWorker);
  paidOptions.enrollment={...paidOptions.enrollment,deviceRevision:2};
  const observer=await start({...paidOptions,grant:()=>({...grantFor(scopeB),canWake:false,canAdmit:false,canReconcile:false})});
  const left=await startPaid(),right=await startPaid();
  for(const [consent,cap,balance,included] of [[false,7,10,5],[true,6,10,5],[true,7,6,5],[true,7,10,6]] as const){
    configure(true,7,10);
    let changed=false;
    change=()=>{configure(consent,cap,balance,included);changed=true;};
    await post(left,'admit',lease,409);
    assert.ok(changed);
    assert.deepEqual(data(B),{...otherBeforeRevoke,prepaid:balance});
    assert.equal((await page(observer)).rows[0].status,'leased');
    assert.deepEqual(data(A),beforeRevoke);
  }
  change=undefined;
  configure(true,7,10);
  const race=async(h:Host)=>{
    const response=await fetch(h.url+'/fixture/admit',{method:'POST',headers:{[sessionHeader]:h.session,origin:h.url,'content-type':'application/json; charset=utf-8'},body:JSON.stringify(lease),redirect:'error',signal:AbortSignal.timeout(15000)});
    if(response.status===409){assert.deepEqual(await response.json(),{code:'conflict'});return false;}
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{state:'unknown',dispatch:false});
    return true;
  };
  const results=await Promise.all([race(left),race(right)]);
  assert.equal(arrivals,2);
  assert.ok(results.some(Boolean));
  const reserved={...otherBeforeRevoke,accepted:1,holds:1,unknown:1,outbox:1,weekHeld:5,monthHeld:5,prepaid:10,prepaidHeld:7};
  assert.deepEqual(data(B),reserved);
  const acceptedLease=leaseState();
  assert.notEqual(acceptedLease,originalLease);
  await left.close();hosts.delete(left);
  const restartedWorker=await startPaid();
  assert.deepEqual(await post(restartedWorker,'admit',lease),{state:'unknown',dispatch:false});
  await post(restartedWorker,'admit',{run:siblingRun,generation:siblingOffer.offer.generation},409);
  await page(restartedWorker,null,1,403);
  await post(restartedWorker,'reconcile',{run:otherRun},403);
  assert.equal(leaseState(),acceptedLease);
  assert.deepEqual(data(B),reserved);
  assert.deepEqual(data(A),beforeRevoke);
  query('UPDATE fixture_access.delegation SET enabled=false,revision=revision+1');
  await post(restartedWorker,'admit',lease,403);
  await post(right,'reconcile',{run:otherRun},403);
  await assert.rejects(startPaid(),{status:403});
  assert.equal(arrivals,2);
  assert.equal(leaseState(),acceptedLease);
  assert.deepEqual(data(B),reserved);
  assert.deepEqual(data(A),beforeRevoke);
  await Promise.all([restartedWorker.close(),right.close()]);
  hosts.delete(restartedWorker);hosts.delete(right);
  const recovered=await start(paidOptions);
  assert.deepEqual(await post(recovered,'admit',lease),{state:'unknown',dispatch:false});
  assert.equal(arrivals,2);
  assert.deepEqual(data(B),reserved);
  const readOnly=await start({...paidOptions,grant:()=>({...grantFor(scopeB),canReconcile:false})});
  assert.deepEqual(await recoverPending(recovered),{settled:0,replayed:0,pending:1,more:false});
  assert.deepEqual(data(B),reserved);
  query(tx(B,`SELECT nimmee_billing.bind_charge('fixture-hold-b','synthetic','account0','synthetic-split-receipt',8)`,'receipt_verifier'));
  await assert.rejects(recoverPending(readOnly));
  assert.deepEqual(data(B),{...reserved,receipts:1});
  await recovered.close();hosts.delete(recovered);
  const subject=`workspace='${B}' AND subject='${ownerB}'`;
  async function checkDenied(enrollment:typeof paidOptions.enrollment){
    const stale=await start({...paidOptions,enrollment});
    await page(stale,null,1,403);
    await assert.rejects(recoverPending(stale));
    await post(stale,'reconcile',{run:otherRun},403);
    assert.deepEqual(data(B),{...reserved,receipts:1});
    assert.deepEqual(data(A),beforeRevoke);
    assert.equal(arrivals,2);
    await stale.close();hosts.delete(stale);
  }
  query(`UPDATE fixture_access.member SET enabled=false,revision=2 WHERE ${subject}`);
  await checkDenied({...paidOptions.enrollment,memberRevision:2});
  query(`UPDATE fixture_access.member SET enabled=true,revision=3 WHERE ${subject}`);
  await checkDenied(paidOptions.enrollment);
  const renewedMember={device:1,memberRevision:3,deviceRevision:2};
  query(`UPDATE fixture_access.device SET active=false,revision=3 WHERE ${subject} AND device=1`);
  await checkDenied({...renewedMember,deviceRevision:3});
  query(`UPDATE fixture_access.device SET active=true,revision=4 WHERE ${subject} AND device=1`);
  await checkDenied(renewedMember);
  const refreshedOptions={...paidOptions,enrollment:{...renewedMember,deviceRevision:4}};
  const afterRestart=await start(refreshedOptions);
  const simultaneous=await start(refreshedOptions);
  const realFetch=globalThis.fetch;
  const waiting=new Set([afterRestart.url,simultaneous.url]);
  let releaseBoth!:()=>void;
  const ready=new Promise<void>(resolve=>{releaseBoth=resolve;});
  const deadline=setTimeout(()=>releaseBoth(),8000);
  const intercept=t.mock.method(globalThis,'fetch',async(input:Parameters<typeof fetch>[0],init?:RequestInit)=>{
    if(typeof input==='string'&&input.endsWith('/fixture/reconcile')){
      assert.ok(waiting.delete(new URL(input).origin));
      if(waiting.size===0)releaseBoth();
      await ready;
      assert.equal(waiting.size,0);
    }
    return realFetch(input,init);
  });
  const sweeps=await Promise.all([recoverPending(afterRestart),recoverPending(simultaneous)])
    .finally(()=>{clearTimeout(deadline);intercept.mock.restore();});
  assert.equal(waiting.size,0);
  const winner=sweeps.find(result=>result.settled===1);
  assert.deepEqual(winner,{settled:1,replayed:0,pending:0,more:false});
  const follower=sweeps.find(result=>result!==winner);
  assert.ok(follower);
  assert.equal(follower.settled,0);
  assert.equal(follower.more,false);
  assert.equal(follower.pending+follower.replayed,1);
  await post(other,'reconcile',{run:otherRun},403);
  await simultaneous.close();hosts.delete(simultaneous);
  assert.deepEqual(await recoverPending(afterRestart),{settled:0,replayed:0,pending:0,more:false});
  assert.equal(arrivals,2);
  const replayHost=await start(refreshedOptions);
  assert.deepEqual(await post(replayHost,'reconcile',{run:otherRun}),{state:'settled',replay:true});
  assert.equal(arrivals,2);
  assert.deepEqual(data(B),{...reserved,unknown:0,receipts:1,settlements:1,weekHeld:0,monthHeld:0,weekUsed:5,monthUsed:5,prepaid:7,prepaidHeld:0});
  assert.equal(query(`SELECT prepaid_used,prepaid_held FROM nimmee_billing.allowance WHERE workspace_id='${B}' AND kind='month'`),'3|0');
  assert.deepEqual(data(A),beforeRevoke);
});
