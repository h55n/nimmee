import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {lstatSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {startCloudExecutionFixture,type Scope,type Grant} from '../cloud-execution-fixture/server.ts';
import {startUsageHistoryWorkflow} from './server.ts';

const A='aaaaaaaa-0000-4000-8000-000000000101',B='aaaaaaaa-0000-4000-8000-000000000102';
const ownerA='aaaaaaaa-0000-4000-8000-000000000111',ownerB='aaaaaaaa-0000-4000-8000-000000000112',ownerC='aaaaaaaa-0000-4000-8000-000000000113';
const routineA='aaaaaaaa-0000-4000-8000-000000000121',routineB='aaaaaaaa-0000-4000-8000-000000000122',routineC='aaaaaaaa-0000-4000-8000-000000000123';
const worker='aaaaaaaa-0000-4000-8000-000000000131';
const now=Date.UTC(2027,1,2);
const scope=(workspace:string,owner:string,routine:string):Scope=>({workspace,owner,routine,worker,epoch:'1',revision:'1',grantRevision:'1',generation:'native-readonly'});
const required=(name:string):string=>{const value=process.env[name];if(!value)throw new Error('Missing disposable fixture configuration');return value;};
const socketDirectory=required('PGHOST'),dir=required('PG_BINDIR');
if(process.env.NIMMEE_DISPOSABLE!=='usage-history-workflow'||!isAbsolute(socketDirectory)||!isAbsolute(dir)||
   !lstatSync(socketDirectory).isDirectory()||(lstatSync(socketDirectory).mode&0o777)!==0o700||
   !lstatSync(join(socketDirectory,'.s.PGSQL.5432')).isSocket())throw new Error('Private disposable PostgreSQL harness only');
const psql=join(dir,'psql');
const reportPath='/fixture/usage?start=2027-02-01&end=2027-02-03';
const historyPath='/fixture/history';

async function browser(url:string,session:string){
  const script=fileURLToPath(new URL('./browser.mjs',import.meta.url));
  const child=spawn(process.execPath,[script],{stdio:'inherit',env:{
    PATH:required('PATH'),HOME:required('HOME'),LANG:'C',LC_ALL:'C',
    PLAYWRIGHT_MODULE:required('PLAYWRIGHT_MODULE'),CHROMIUM_PATH:required('CHROMIUM_PATH'),
    FIXTURE_URL:url,FIXTURE_COOKIE:session,EXPECTED_USAGE_AMOUNT:'$9007199254.740993',
    EXPECTED_HISTORY_DUE:'2027-02-01T00:00:00.000000Z',EXPECTED_HISTORY_STATUS:'Queued'
  }});
  const code=await new Promise<number|null>((resolve,reject)=>{
    const timer=setTimeout(()=>child.kill('SIGKILL'),80_000);
    child.once('error',error=>{clearTimeout(timer);reject(error);});
    child.once('close',code=>{clearTimeout(timer);resolve(code);});
  });
  assert.equal(code,0,'Actual browser gate failed');
}

test('composed usage and routine history: native PostgreSQL snapshots, independent authority, sibling and foreign denial',async t=>{
  const hosts=new Set<Awaited<ReturnType<typeof startCloudExecutionFixture>>>();
  const workflows=new Set<Awaited<ReturnType<typeof startUsageHistoryWorkflow>>>();
  t.after(async()=>{
    await Promise.allSettled([...workflows].map(host=>host.close())).then(results=>{
      if(results.some(result=>result.status==='rejected'))throw new Error('Facade cleanup failed');
    }).finally(async()=>{await Promise.all([...hosts].map(host=>host.close()));});
  });
  let nativeRead=true;
  async function start(s:Scope,primary=false){
    const grant=():Grant=>({...s,expiresAtMs:now+60_000,canRead:!primary||nativeRead,canWake:false,canAdmit:false,canReconcile:false});
    const host=await startCloudExecutionFixture({psql,socketDirectory,scope:s,now:()=>now,grant,
      enrollment:{device:1,memberRevision:1,deviceRevision:1},
      schedule:()=>{throw new Error('Read-only native fixture');},
      refresh:()=>{throw new Error('Read-only native fixture');}});
    hosts.add(host);
    return host;
  }
  const a=await start(scope(A,ownerA,routineA),true);
  const b=await start(scope(B,ownerB,routineB));
  const c=await start(scope(A,ownerC,routineC));
  let admitted=true,generation='native-composition';
  async function compose(source:typeof a,suffix:'A'|'B',primary=false){
    const host=await startUsageHistoryWorkflow({
      usage:{url:required('USAGE_URL_'+suffix),token:required('USAGE_TOKEN_'+suffix)},
      history:{url:source.url,session:source.session},
      authority:()=>({generation:primary?generation:'native-composition',canReadUsage:!primary||admitted,canReadHistory:!primary||admitted})
    });
    workflows.add(host);
    return host;
  }
  const one=await compose(a,'A',true),other=await compose(b,'B'),sibling=await compose(c,'A');
  async function get(host:typeof one,path:string,cookie=host.session,expected=200){
    const response=await fetch(host.url+path,{headers:{cookie:'fixture_session='+cookie},redirect:'error',signal:AbortSignal.timeout(15_000)});
    const raw=await response.text();
    if(expected===200){
      assert.equal(response.status,200,path);
      assert.equal(response.headers.get('cache-control'),'no-store');
      for(const secret of [A,B,ownerA,ownerB,ownerC,routineA,routineB,routineC,a.session,b.session,c.session,required('USAGE_TOKEN_A'),required('USAGE_TOKEN_B')])
        assert.ok(!raw.includes(secret),'Response exposed private identity');
      return JSON.parse(raw);
    }
    assert.ok(response.status>=400&&response.status<600,path);
    assert.doesNotMatch(raw,/"realized"|"rows"|"unknownTotal"/u);
    return null;
  }
  const report=await get(one,reportPath);
  assert.equal(report.realizedTotal.reported,'9007199254740993');
  assert.equal(report.heldTotal.maximum,'20');
  assert.equal(report.unknownTotal.maximum,'30');
  assert.equal((await get(other,reportPath)).realizedTotal.reported,'7');
  assert.deepEqual(await get(sibling,reportPath),report);
  const history=await get(one,historyPath);
  assert.deepEqual(history,{rows:[{due:'2027-02-01T00:00:00.000000Z',status:'queued'}],more:false});
  assert.deepEqual(await get(other,historyPath),{rows:[{due:'2027-02-01T00:04:00.000000Z',status:'queued'}],more:false});
  assert.deepEqual(await get(sibling,historyPath),{rows:[{due:'2027-02-01T00:09:00.000000Z',status:'queued'}],more:false});
  await get(one,historyPath,other.session,403);
  await get(one,reportPath,sibling.session,403);
  await get(one,historyPath+'?workspace='+B,one.session,400);
  await get(one,reportPath+'&workspace='+B,one.session,400);
  await get(one,historyPath+'?cursor=forged',one.session,400);
  nativeRead=false;
  await get(one,historyPath,one.session,403);
  assert.deepEqual(await get(other,historyPath),{rows:[{due:'2027-02-01T00:04:00.000000Z',status:'queued'}],more:false});
  nativeRead=true;
  admitted=false;
  await get(one,historyPath,one.session,403);
  await get(one,reportPath,one.session,403);
  assert.equal((await get(other,reportPath)).realizedTotal.reported,'7');
  admitted=true;
  assert.deepEqual(await get(one,historyPath),history);
  assert.deepEqual(await get(one,reportPath),report);
  generation='replacement-composition';
  await get(one,historyPath,one.session,403);
  await get(one,reportPath,one.session,403);
  generation='native-composition';
  await get(one,historyPath,one.session,403);
  generation='replacement-composition';
  const replacement=await compose(a,'A',true);
  await get(replacement,historyPath,one.session,403);
  assert.deepEqual(await get(replacement,historyPath),history);
  assert.deepEqual(await get(replacement,reportPath),report);
  if(process.env.FIXTURE_BROWSER==='1')await browser(replacement.url,replacement.session);
  assert.deepEqual(await get(replacement,historyPath),history);
  assert.deepEqual(await get(replacement,reportPath),report);
});
