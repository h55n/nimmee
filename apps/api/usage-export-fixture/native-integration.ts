import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {lstatSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {startUsageExport} from './server.ts';

const required=(name:string):string=>{const value=process.env[name];if(!value)throw new Error('Missing disposable fixture configuration');return value;};
const socketDirectory=required('PGHOST'),dir=required('PG_BINDIR');
if(process.env.NIMMEE_DISPOSABLE!=='usage-export-fixture'||!isAbsolute(socketDirectory)||!isAbsolute(dir)||
   !lstatSync(socketDirectory).isDirectory()||(lstatSync(socketDirectory).mode&0o777)!==0o700||
   !lstatSync(join(socketDirectory,'.s.PGSQL.5432')).isSocket())throw new Error('Private disposable PostgreSQL harness only');
const start='2027-02-01',end='2027-02-03',asOf='2027-02-02';
const range='?start='+start+'&end='+end,preview='/fixture/preview'+range,download='/fixture/export'+range;
const big='9007199254740993',header='record,provider,state,window_start,window_end,as_of,metric,unit,value';
const A='aaaaaaaa-0000-4000-8000-000000000101',B='aaaaaaaa-0000-4000-8000-000000000102';
type Host=Awaited<ReturnType<typeof startUsageExport>>;
type Source='A'|'B'|'C'|'DENIED';

function expected(primary:boolean){
  const value=primary?big:'7',rows:string[]=[];
  const row=(record:string,provider:string,state:string,from:string,to:string,metric:string,v:string)=>{
    rows.push([record,provider,state,from,to,asOf,metric,metric==='count'?'count':'micro_usd',v].join(','));
  };
  const report=(record:string,provider:string,state:string,metrics:readonly string[],values:readonly string[])=>{
    assert.equal(metrics.length,values.length);
    metrics.forEach((metric,i)=>row(record,provider,state,start,end,metric,values[i]));
  };
  const realized=['count','included','prepaid','risk','reported'];
  const reservation=['count','included','prepaid','maximum'];
  report('realized','Synthetic','',realized,['1',value,'0','0',value]);
  if(primary){
    report('reservation','Synthetic','held',reservation,['1','20','0','20']);
    report('reservation','Synthetic','unknown',reservation,['1','30','0','30']);
  }
  report('total','','realized',realized,['1',value,'0','0',value]);
  report('total','','held',reservation,primary?['1','20','0','20']:['0','0','0','0']);
  report('total','','unknown',reservation,primary?['1','30','0','30']:['0','0','0','0']);
  for(const metric of ['balance','held','available'])row('wallet','','','','',metric,'0');
  for(const [state,to] of [['month','2027-03-01 00:00:00+00'],['week','2027-02-08 00:00:00+00']]){
    for(const [metric,v] of Object.entries({included_limit:'999999999999999999',included_used:value,
      included_held:primary?'50':'0',prepaid_limit:'0',prepaid_used:'0',prepaid_held:'0'})){
      row('allowance','',state,'2027-02-01 00:00:00+00',to,metric,v);
    }
  }
  return {rows:rows.length,bytes:header+'\r\n'+rows.join('\r\n')+'\r\n'};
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

test('native usage export: exact CSV, current capability, private scopes and no stale session',async t=>{
  const hosts=new Set<Host>();
  t.after(async()=>{
    const results=await Promise.allSettled([...hosts].map(host=>host.close()));
    assert.ok(results.every(result=>result.status==='fulfilled'),'Export host cleanup failed');
  });
  let admitted=true,generation='native-export';
  async function compose(suffix:Source,primary=false,token:Source=suffix){
    const host=await startUsageExport({usage:{url:required('USAGE_URL_'+suffix),token:required('USAGE_TOKEN_'+token)},
      authority:()=>({generation:primary?generation:'native-export',canReadUsage:!primary||admitted})});
    hosts.add(host);
    return host;
  }
  const one=await compose('A',true),other=await compose('B'),sibling=await compose('C');
  const upstreamDenied=await compose('DENIED'),wrongUpstream=await compose('A',false,'B');
  async function request(host:Host,path:string,cookie=host.session,success=true){
    const response=await fetch(host.url+path,{headers:{cookie:'fixture_session='+cookie},redirect:'error',signal:AbortSignal.timeout(15_000)});
    const raw=await response.text();
    for(const secret of [A,B,...['A','B','C','DENIED'].map(s=>required('USAGE_TOKEN_'+s)),...[...hosts].map(h=>h.session),
      'settled-primary','receipt-primary','usage-primary','settled-foreign','receipt-foreign','usage-foreign','held-fixture','unknown-fixture']){
      assert.ok(!raw.includes(secret),'Response exposed private identity');
    }
    if(!success){
      assert.ok(response.status>=400&&response.status<600,path);
      assert.equal(response.headers.get('content-disposition'),null);
      assert.doesNotMatch(raw,/record,provider,state|9007199254740993|"rows"/u);
      return null;
    }
    assert.equal(response.status,200,path);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal(response.headers.get('x-content-type-options'),'nosniff');
    if(path.startsWith('/fixture/export')){
      assert.equal(response.headers.get('content-type'),'text/csv; charset=utf-8');
      assert.equal(response.headers.get('content-disposition'),'attachment; filename="nimmee-usage.csv"');
      const lines=raw.split('\r\n');assert.equal(lines.pop(),'');assert.equal(lines.shift(),header);
      for(const line of lines){
        const cells=line.split(',');assert.equal(cells.length,9);
        for(const cell of cells)assert.doesNotMatch(cell,/^[\s\u0000-\u001f\u007f]*[=+@-]/u);
        assert.match(cells[8],/^(0|[1-9][0-9]*)$/u);
      }
      return raw;
    }
    assert.equal(response.headers.get('content-type'),'application/json; charset=utf-8');
    return JSON.parse(raw) as unknown;
  }
  async function verify(host:Host,primary:boolean){
    const known=expected(primary);
    assert.deepEqual(await request(host,preview),{start,end,asOf,rows:known.rows});
    assert.equal(await request(host,download),known.bytes);
  }
  await verify(one,true);await verify(other,false);await verify(sibling,true);
  for(const path of [preview,download]){
    await request(one,path,other.session,false);
    await request(one,path,sibling.session,false);
    await request(one,path+'&workspace='+B,one.session,false);
    await request(one,path+'&start='+start,one.session,false);
    await request(upstreamDenied,path,upstreamDenied.session,false);
    await request(wrongUpstream,path,wrongUpstream.session,false);
  }
  admitted=false;
  await request(one,preview,one.session,false);await request(one,download,one.session,false);
  await verify(other,false);await verify(sibling,true);
  admitted=true;await verify(one,true);
  generation='replacement-export';
  await request(one,preview,one.session,false);await request(one,download,one.session,false);
  generation='native-export';await request(one,download,one.session,false);
  generation='replacement-export';
  const replacement=await compose('A',true);
  await request(replacement,download,one.session,false);
  await verify(replacement,true);
  if(process.env.FIXTURE_BROWSER==='1')await browser(replacement);
  await verify(replacement,true);
  await verify(other,false);
});
