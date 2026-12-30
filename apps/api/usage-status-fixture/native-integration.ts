import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {lstatSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {startUsageStatus} from './server.ts';

const required=(name:string):string=>{const value=process.env[name];if(!value)throw new Error('Missing disposable fixture configuration');return value;};
const socketDirectory=required('PGHOST'),dir=required('PG_BINDIR');
if(process.env.NIMMEE_DISPOSABLE!=='usage-status-fixture'||!isAbsolute(socketDirectory)||!isAbsolute(dir)||
   !lstatSync(socketDirectory).isDirectory()||(lstatSync(socketDirectory).mode&0o777)!==0o700||
   !lstatSync(join(socketDirectory,'.s.PGSQL.5432')).isSocket())throw new Error('Private disposable PostgreSQL harness only');
const start='2027-02-01',end='2027-02-03',asOf='2027-02-02';
const path='/fixture/status?start='+start+'&end='+end;
const big='9007199254740993';
const A='aaaaaaaa-0000-4000-8000-000000000101',B='aaaaaaaa-0000-4000-8000-000000000102';
type Host=Awaited<ReturnType<typeof startUsageStatus>>;
type Source='A'|'B'|'C'|'DENIED';

function expected(primary:boolean){
  const realized=(value:string,count='1')=>({count,included:value,prepaid:'0',risk:'0',reported:value});
  const reserved=(value:string,count='1')=>({count,included:value,prepaid:'0',maximum:value});
  return {start,end,asOf,
    realized:primary?[{provider:'Synthetic',...realized(big)},{provider:'Synthetic secondary',...realized('42')}]:
      [{provider:'Synthetic',...realized('7')}],
    reservations:primary?[
      {provider:'Synthetic',state:'held',...reserved('20')},
      {provider:'Synthetic',state:'unknown',...reserved('30')},
      {provider:'Synthetic secondary',state:'held',...reserved('5')},
      {provider:'Synthetic secondary',state:'unknown',...reserved('9')}]:[],
    realizedTotal:primary?realized('9007199254741035','2'):realized('7'),
    heldTotal:primary?reserved('25','2'):reserved('0','0'),
    unknownTotal:primary?reserved('39','2'):reserved('0','0')};
}
async function browser(host:Host){
  const script=fileURLToPath(new URL('./browser.mjs',import.meta.url));
  const child=spawn(process.execPath,[script],{stdio:'inherit',env:{
    PATH:required('PATH'),HOME:required('HOME'),LANG:'C',LC_ALL:'C',
    PLAYWRIGHT_MODULE:required('PLAYWRIGHT_MODULE'),CHROMIUM_PATH:required('CHROMIUM_PATH'),
    FIXTURE_URL:host.url,FIXTURE_COOKIE:host.session,EXPECTED_USAGE_AMOUNT:big,START_DATE:start,END_DATE:end
  }});
  const code=await new Promise<number|null>((resolve,reject)=>{
    const timer=setTimeout(()=>child.kill('SIGKILL'),100_000);
    child.once('error',error=>{clearTimeout(timer);reject(error);});
    child.once('close',code=>{clearTimeout(timer);resolve(code);});
  });
  assert.equal(code,0,'Actual browser gate failed');
}

test('native usage status: exact scoped realized, held and unknown groups, current grant, no stale session',async t=>{
  const hosts=new Set<Host>();
  t.after(async()=>{
    const results=await Promise.allSettled([...hosts].map(host=>host.close()));
    assert.ok(results.every(result=>result.status==='fulfilled'),'Status host cleanup failed');
  });
  let admitted=true,generation='native-status';
  async function compose(suffix:Source,primary=false,token:Source=suffix,onObserve:()=>void=()=>{}){
    const host=await startUsageStatus({usage:{url:required('USAGE_URL_'+suffix),token:required('USAGE_TOKEN_'+token)},
      authority:()=>{onObserve();return {generation:primary?generation:'native-status',canReadUsage:!primary||admitted};}});
    hosts.add(host);
    return host;
  }
  let closeSibling:(()=>void)|undefined,siblingObservations=0;
  const one=await compose('A',true),other=await compose('B'),sibling=await compose('C',false,'C',()=>{
    if(closeSibling&&++siblingObservations===2)closeSibling();
  });
  const upstreamDenied=await compose('DENIED'),wrongUpstream=await compose('A',false,'B');
  async function request(host:Host,urlPath:string,cookie=host.session,success=true){
    const response=await fetch(host.url+urlPath,{headers:{cookie:'fixture_session='+cookie},redirect:'error',signal:AbortSignal.timeout(15_000)});
    const raw=await response.text();
    for(const secret of [A,B,...['A','B','C','DENIED'].map(s=>required('USAGE_TOKEN_'+s)),...[...hosts].map(h=>h.session),
      'settled-primary','receipt-primary','usage-primary','settled-foreign','receipt-foreign','usage-foreign',
      'held-fixture','unknown-fixture','settled-secondary','receipt-secondary','usage-secondary','held-secondary','unknown-secondary']){
      assert.ok(!raw.includes(secret),'Response exposed private identity');
    }
    if(!success){
      assert.ok(response.status>=400&&response.status<600,urlPath);
      assert.equal(response.headers.get('content-disposition'),null);
      assert.doesNotMatch(raw,/9007199254740993|"realized"|"reservations"|"wallet"|"allowances"/u);
      return null;
    }
    assert.equal(response.status,200,urlPath);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal(response.headers.get('x-content-type-options'),'nosniff');
    assert.equal(response.headers.get('content-type'),'application/json; charset=utf-8');
    return JSON.parse(raw) as unknown;
  }
  async function verify(host:Host,primary:boolean){
    assert.deepEqual(await request(host,path),expected(primary));
  }
  await verify(one,true);await verify(other,false);await verify(sibling,true);
  await request(one,path,other.session,false);
  await request(one,path,sibling.session,false);
  await request(one,path+'&workspace='+B,one.session,false);
  await request(one,path+'&start='+start,one.session,false);
  await request(upstreamDenied,path,upstreamDenied.session,false);
  await request(wrongUpstream,path,wrongUpstream.session,false);
  admitted=false;
  await request(one,path,one.session,false);
  await verify(other,false);await verify(sibling,true);
  admitted=true;await verify(one,true);
  generation='replacement-status';
  await request(one,path,one.session,false);
  generation='native-status';await request(one,path,one.session,false);
  generation='replacement-status';
  const replacement=await compose('A',true);
  await request(replacement,path,one.session,false);
  await verify(replacement,true);
  if(process.env.FIXTURE_BROWSER==='1')await browser(replacement);
  await verify(replacement,true);
  await verify(other,false);await verify(sibling,true);
  const oldSiblingSession=sibling.session;
  closeSibling=()=>{void sibling.close();};
  await assert.rejects(request(sibling,path),{name:'TypeError'});
  assert.equal(siblingObservations,2);
  await sibling.close();closeSibling=undefined;
  await assert.rejects(request(sibling,path),{name:'TypeError'});
  await verify(replacement,true);await verify(other,false);
  const freshSibling=await compose('C');
  assert.notEqual(freshSibling.session,oldSiblingSession);
  await request(freshSibling,path,oldSiblingSession,false);
  await verify(freshSibling,true);await verify(replacement,true);await verify(other,false);
});
