import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {describeRequest,preflight} from './policy.ts';

const scope={workspace:'fixture-workspace',agent:'fixture-agent',run:'fixture-run',session:'fixture-session',route:'fixture-route',
  request:'fixture-request',epoch:'1',routeRevision:'2',grantRevision:'3',policyRevision:'4',authorityRevision:'5',
  resolverRevision:'6',networkRevision:'7',method:'GET'};
const origin='https://fixture-293.synthetic-target.net';
const hostname='fixture-293.synthetic-target.net';
const route={scope,origin,requestUrl:origin+'/synthetic/path-1_2.~',observedAtMs:1000,expiresAtMs:7000};
const clock={previousMs:900,nowMs:1500};
const sha=(s:string)=>createHash('sha256').update(s,'utf8').digest('hex');
const tuple=(s:typeof scope)=>[s.workspace,s.agent,s.run,s.session,s.route,s.request,s.epoch,s.routeRevision,s.grantRevision,
  s.policyRevision,s.authorityRevision,s.resolverRevision,s.networkRevision,s.method];
const requestHash=(r:typeof route)=>sha(JSON.stringify(['nimmee.cloud.egress.https.request.v1',tuple(r.scope),r.origin,r.requestUrl]));
function fixtures(r=route,answers=['11.22.33.44','12.23.34.45'],selectedIPv4=answers[0]){
  const requestDigest=requestHash(r);
  const resolver={scope:r.scope,requestDigest,hostname:new URL(r.origin).hostname,observationId:'dns-observation-fixture',
    status:'complete_a_only',networkClass:'public_unicast',aliases:'none',registrySnapshot:'iana-ipv4-2026-12-08-v1',
    answers,selectedIPv4,observedAtMs:1100,expiresAtMs:6500};
  const authority={operation:'cloud.egress.https.get.preflight',decision:'allowed',scope:r.scope,origin:r.origin,requestUrl:r.requestUrl,
    requestDigest,routeObservedAtMs:r.observedAtMs,routeExpiresAtMs:r.expiresAtMs,resolverObservationId:resolver.observationId,
    resolverDigest:hashResolver(resolver),resolverObservedAtMs:resolver.observedAtMs,resolverExpiresAtMs:resolver.expiresAtMs,
    grantExpiresAtMs:6600,observedAtMs:1200,expiresAtMs:6800};
  return {resolver,authority};
}
function hashResolver(resolver:{scope:typeof scope,requestDigest:string,hostname:string,observationId:string,status:string,networkClass:string,
  aliases:string,registrySnapshot:string,answers:string[],selectedIPv4:string,observedAtMs:number,expiresAtMs:number}){
  return sha(JSON.stringify(['nimmee.cloud.egress.resolver.v1',tuple(resolver.scope),resolver.requestDigest,resolver.hostname,
    resolver.observationId,resolver.status,resolver.networkClass,resolver.aliases,resolver.registrySnapshot,resolver.answers,
    resolver.selectedIPv4,resolver.observedAtMs,resolver.expiresAtMs]));
}
const unavailable=(reason:'invalid'|'denied'|'authority_mismatch'|'stale')=>({kind:'unavailable',reason});
const check=(r=route,answers=['11.22.33.44','12.23.34.45'],selected=answers[0])=>{
  const {resolver,authority}=fixtures(r,answers,selected);
  return preflight(r,r.requestUrl,resolver,authority,clock);
};
test('exact canonical request digest and inert pinned observation, no path or answer list',()=>{
  const f=fixtures(),result=preflight(route,route.requestUrl,f.resolver,f.authority,clock);
  assert.equal(result.kind,'pin_observed');
  assert.equal(result.requestDigest,requestHash(route));
  assert.equal(result.resolverDigest,hashResolver(f.resolver));
  assert.equal(result.hostname,hostname);assert.equal(result.ipv4,'11.22.33.44');assert.equal(result.port,443);
  assert.equal(result.expiresAtMs,6000);
  assert.equal(result.routeObservedAtMs,1000);assert.equal(result.resolverObservedAtMs,1100);assert.equal(result.authorityObservedAtMs,1200);
  assert.ok(Object.isFrozen(result)&&Object.isFrozen(result.scope));
  assert.equal(Object.hasOwn(result,'requestUrl'),false);assert.equal(Object.hasOwn(result,'answers'),false);
  assert.equal(JSON.stringify(result).includes('/synthetic/path'),false);
  assert.deepEqual(preflight(route,route.requestUrl,f.resolver,f.authority,clock),result);
  const description=describeRequest(route);
  assert.equal(description.kind,'described');assert.equal(description.requestDigest,result.requestDigest);
  assert.equal(Object.hasOwn(description,'requestUrl'),false);
  assert.equal(check({...route,requestUrl:origin+'/'}).kind,'pin_observed');
  assert.deepEqual(preflight(route,origin+'/other',f.resolver,f.authority,clock),unavailable('authority_mismatch'));
  assert.deepEqual(preflight(route,'https://other.synthetic-target.net/synthetic/path-1_2.~',f.resolver,f.authority,clock),unavailable('authority_mismatch'));
});
test('whole exact canonical lexical subset denies malformed/special/normalized URL syntax',()=>{
  const invalidOrigins=['http://'+hostname,'HTTPS://'+hostname,'https://FIXTURE-293.synthetic-target.net','https://'+hostname+':443',
    'https://'+hostname+':444','https://'+hostname+'.','https://'+hostname+'/', 'https://user@'+hostname,
    'https://user:synthetic@'+hostname,'https://'+hostname+'\\foo','https://fixture%2d293.synthetic-target.net',
    'https://fixture-293.synthetiç-target.net','https://xn--fixture.synthetic-target.net','https://dotless','https://localhost',
    'https://127.0.0.1','https://127.1','https://0177.0.0.1','https://0x7f.0.0.1','https://2130706433','https://[::1]',
    'https://[::ffff:127.0.0.1]','https://bad..net','https://-bad.net','https://bad-.net','https://bad.123','https://bad.0x10',
    'https://bad.c0m','https://'+ 'a'.repeat(64)+'.net','https://fixture.local','https://fixture.localhost',
    'https://fixture.alt','https://fixture.arpa','https://fixture.onion','https://fixture.test','https://fixture.invalid',
    'https://fixture.example','https://example.com','https://fixture.example.net','https://test.example.org',
    'https://fixture.internal','https://fixture.home','https://fixture.lan','https://fixture.corp',
    'https://metadata.synthetic-target.net','https://instance-data.synthetic-target.net'];
  for(const value of invalidOrigins){
    assert.deepEqual(describeRequest({...route,origin:value,requestUrl:value+'/'}),unavailable('invalid'));
  }
  for(const path of ['', '//x','/x//y','/x/','/.','/..','/x/../y','/x/./y','/%2e%2e/y','/x%2fy','/x?hidden=1','/x#fragment',
    '/x y','/x\ny','/x\ry','/x\ty','/x\\y','/é','/x@y','/x:y','/x%00','/x'+ 'a'.repeat(2048)]){
    assert.deepEqual(describeRequest({...route,requestUrl:origin+path}),unavailable('invalid'));
  }
  const maxPath='/'+ 'a'.repeat(2048-origin.length-1);
  assert.equal(describeRequest({...route,requestUrl:origin+maxPath}).kind,'described');
  assert.deepEqual(describeRequest({...route,requestUrl:origin+maxPath+'a'}),unavailable('invalid'));
  assert.deepEqual(describeRequest({...route,scope:{...scope,method:'POST'}}),unavailable('invalid'));
});
test('all IANA special and supplemental infrastructure prefix boundaries reject the complete answer set',()=>{
  const prefixes=[['0.0.0.0','0.255.255.255'],['10.0.0.0','10.255.255.255'],['100.64.0.0','100.127.255.255'],
    ['127.0.0.0','127.255.255.255'],['169.254.0.0','169.254.255.255'],['172.16.0.0','172.31.255.255'],
    ['192.0.0.0','192.0.0.255'],['192.0.2.0','192.0.2.255'],['192.31.196.0','192.31.196.255'],
    ['192.52.193.0','192.52.193.255'],['192.88.99.0','192.88.99.255'],['192.168.0.0','192.168.255.255'],
    ['192.175.48.0','192.175.48.255'],['198.18.0.0','198.19.255.255'],['198.51.100.0','198.51.100.255'],
    ['203.0.113.0','203.0.113.255'],['224.0.0.0','239.255.255.255'],['240.0.0.0','255.255.255.255'],
    ['168.63.129.16','168.63.129.16']];
  for(const ip of [...prefixes.flat(),'169.254.169.254','192.0.0.9','192.0.0.10','192.0.0.170','192.88.99.2','100.100.100.200']){
    assert.deepEqual(check(route,[ip]),unavailable('denied'));
    assert.deepEqual(check(route,['11.22.33.44',ip],'11.22.33.44'),unavailable('denied'));
  }
  for(const ip of ['9.255.255.255','11.0.0.0','100.63.255.255','100.128.0.0','126.255.255.255','128.0.0.0',
    '169.253.255.255','169.255.0.0','172.15.255.255','172.32.0.0','192.0.1.0','192.0.3.0','198.17.255.255','198.20.0.0',
    '223.255.255.255','168.63.129.15','168.63.129.17']){
    assert.equal(check(route,[ip]).kind,'pin_observed');
  }
});
test('canonical IPv4 only, dense unique bounded full set, exact trusted selected member',()=>{
  for(const ip of ['','1','1.2.3','1.2.3.4.5','1.2.3.256','1.2.3.-1','1.2.3.+1','01.2.3.4','1.2.3.04',
    '1.2.3.4\n',' 1.2.3.4','1.2.3.4 ','0x8.2.3.4','010.2.3.4','1..3.4','::1','::ffff:11.22.33.44','2001:db8::1','[::1]']){
    assert.deepEqual(check(route,['11.22.33.44',ip],'11.22.33.44'),unavailable('denied'));
  }
  assert.deepEqual(check(route,[]),unavailable('denied'));
  assert.deepEqual(check(route,['11.22.33.44','11.22.33.44']),unavailable('denied'));
  assert.deepEqual(check(route,['11.22.33.44'],'12.23.34.45'),unavailable('denied'));
  const sixteen=Array.from({length:16},(_,index)=>'11.22.33.'+(index+1));
  assert.equal(check(route,sixteen,sixteen[15]).kind,'pin_observed');
  assert.deepEqual(check(route,[...sixteen,'11.22.33.17']),unavailable('denied'));
  const f=fixtures();
  for(const [key,value] of Object.entries({status:'partial',networkClass:'unknown',aliases:'cname',registrySnapshot:'other-snapshot'})){
    assert.deepEqual(preflight(route,route.requestUrl,{...f.resolver,[key]:value},f.authority,clock),unavailable('denied'));
  }
  const changed={...f.resolver,selectedIPv4:f.resolver.answers[1]};
  assert.deepEqual(preflight(route,route.requestUrl,changed,f.authority,clock),unavailable('authority_mismatch'));
  assert.deepEqual(preflight(route,route.requestUrl,{...f.resolver,answers:[...f.resolver.answers].reverse()},f.authority,clock),unavailable('authority_mismatch'));
});
test('exact scope and all route/resolver/authority identity and revisions bind the observation',()=>{
  const f=fixtures();
  for(const key of Object.keys(scope) as (keyof typeof scope)[]){
    const value=key==='method'?'POST':key==='epoch'||key.endsWith('Revision')?'8':'other-fixture';
    const changed={...scope,[key]:value};
    for(const side of ['route','resolver','authority']){
      assert.deepEqual(preflight(side==='route'?{...route,scope:changed}:route,route.requestUrl,
        side==='resolver'?{...f.resolver,scope:changed}:f.resolver,side==='authority'?{...f.authority,scope:changed}:f.authority,clock),
        unavailable(key==='method'?'invalid':'authority_mismatch'));
    }
  }
  for(const [key,value] of Object.entries({scope:{...scope,run:'other-fixture'},hostname:'other.synthetic-target.net',
    requestDigest:'a'.repeat(64),observationId:'different-observation',observedAtMs:1101,expiresAtMs:6501})){
    assert.deepEqual(preflight(route,route.requestUrl,{...f.resolver,[key]:value},f.authority,clock),unavailable('authority_mismatch'));
  }
  for(const [key,value] of Object.entries({operation:'different-operation',decision:'denied',origin:'https://other.synthetic-target.net',
    requestUrl:origin+'/other',requestDigest:'a'.repeat(64),routeObservedAtMs:1001,routeExpiresAtMs:7001,
    resolverObservationId:'different-observation',resolverDigest:'b'.repeat(64),resolverObservedAtMs:1101,resolverExpiresAtMs:6501})){
    assert.deepEqual(preflight(route,route.requestUrl,f.resolver,{...f.authority,[key]:value},clock),unavailable('authority_mismatch'));
  }
  assert.deepEqual(preflight(route,route.requestUrl,f.resolver,{...f.authority,requestDigest:'A'.repeat(64)},clock),unavailable('invalid'));
});
test('shared Unicode opaque ledger IDs and canonical revisions',()=>{
  const r={...route,scope:{...scope,workspace:'工作区',agent:'😀'.repeat(256),session:'جلسة'}};
  const result=check(r);
  assert.equal(result.kind,'pin_observed');assert.equal(result.scope.agent,r.scope.agent);assert.equal(result.scope.session,r.scope.session);
  for(const agent of ['', '😀'.repeat(257),'bad\u0000id','\uD800','bad\u007f']){
    assert.deepEqual(describeRequest({...r,scope:{...r.scope,agent}}),unavailable('invalid'));
  }
  for(const epoch of ['0','01','1\n','1e3','1234567890123456789',1]){
    assert.deepEqual(describeRequest({...r,scope:{...r.scope,epoch}}),unavailable('invalid'));
  }
});
test('exclusive bounded UTC clock, route DNS TTL and grant/authority expiry cannot extend pin',()=>{
  const f=fixtures();
  const result=preflight(route,route.requestUrl,f.resolver,f.authority,{previousMs:1000,nowMs:5999});
  assert.equal(result.kind,'pin_observed');assert.equal(result.expiresAtMs,6000);
  assert.deepEqual(preflight(route,route.requestUrl,f.resolver,f.authority,{previousMs:1000,nowMs:6000}),unavailable('stale'));
  assert.deepEqual(preflight(route,route.requestUrl,f.resolver,f.authority,{previousMs:1001,nowMs:1500}),unavailable('stale'));
  assert.deepEqual(preflight(route,route.requestUrl,f.resolver,f.authority,{previousMs:900,nowMs:1199}),unavailable('stale'));
  assert.deepEqual(preflight(route,route.requestUrl,f.resolver,{...f.authority,observedAtMs:1099},clock),unavailable('stale'));
  for(const field of ['grantExpiresAtMs','expiresAtMs']){
    assert.deepEqual(preflight(route,route.requestUrl,f.resolver,{...f.authority,[field]:1500},clock),unavailable('stale'));
  }
  const resolverShort={...f.resolver,expiresAtMs:1500};
  assert.deepEqual(preflight(route,route.requestUrl,resolverShort,{...f.authority,resolverExpiresAtMs:1500,resolverDigest:hashResolver(resolverShort)},clock),unavailable('stale'));
  const routeShort={...route,expiresAtMs:1500};
  assert.deepEqual(check(routeShort),unavailable('stale'));
  const reversed={...f.resolver,observedAtMs:999};
  assert.deepEqual(preflight(route,route.requestUrl,reversed,{...f.authority,resolverObservedAtMs:999,resolverDigest:hashResolver(reversed)},clock),unavailable('stale'));
  for(const nowMs of [-0,-1,NaN,Infinity,1.1,253402300800000,Number.MAX_SAFE_INTEGER,'1500']){
    assert.deepEqual(preflight(route,route.requestUrl,f.resolver,f.authority,{previousMs:900,nowMs}),unavailable('invalid'));
  }
  const max=253402300799999;const lastRoute={...route,observedAtMs:max-1000,expiresAtMs:max};
  const last=fixtures(lastRoute);
  const lastResolver={...last.resolver,observedAtMs:max-500,expiresAtMs:max};
  const lastAuth={...last.authority,resolverObservedAtMs:max-500,resolverExpiresAtMs:max,resolverDigest:hashResolver(lastResolver),
    grantExpiresAtMs:max,observedAtMs:max-100,expiresAtMs:max};
  const pinned=preflight(lastRoute,lastRoute.requestUrl,lastResolver,lastAuth,{previousMs:max-1000,nowMs:max-1});
  assert.equal(pinned.kind,'pin_observed');assert.equal(pinned.expiresAtMs,max);
  assert.deepEqual(preflight(lastRoute,lastRoute.requestUrl,lastResolver,lastAuth,{previousMs:max-1000,nowMs:max}),unavailable('stale'));
  assert.deepEqual(describeRequest({...lastRoute,expiresAtMs:max+1}),unavailable('invalid'));
});
test('exact detached data, no ambient options, getters, proxy traps, sparse or hidden answers',()=>{
  const f=fixtures();
  for(const field of ['proxy','headers','credentials','body','url','port','method','redirect','location','networkPolicy']){
    assert.deepEqual(describeRequest({...route,[field]:'synthetic-extra'}),unavailable('invalid'));
    assert.deepEqual(preflight(route,route.requestUrl,{...f.resolver,[field]:'synthetic-extra'},f.authority,clock),unavailable('invalid'));
    assert.deepEqual(preflight(route,route.requestUrl,f.resolver,{...f.authority,[field]:'synthetic-extra'},clock),unavailable('invalid'));
  }
  let calls=0;
  const getter={...route,get origin(){calls++;return origin;}};
  assert.deepEqual(describeRequest(getter),unavailable('invalid'));
  const proxy=new Proxy(f.authority,{ownKeys(){calls++;return Reflect.ownKeys(f.authority);}});
  assert.deepEqual(preflight(route,route.requestUrl,f.resolver,proxy,clock),unavailable('invalid'));
  const getterAnswers=Object.defineProperty(['11.22.33.44','12.23.34.45'],'0',{get(){calls++;return '11.22.33.44';}});
  const proxyAnswers=new Proxy(f.resolver.answers,{get(){calls++;throw Error('unexpected');}});
  const sparse=['11.22.33.44',,'12.23.34.45'];
  const hidden=Object.defineProperty(['11.22.33.44'],'extra',{value:true});
  const symbol=Object.assign(['11.22.33.44'],{[Symbol('extra')]:1});
  for(const answers of [getterAnswers,proxyAnswers,sparse,hidden,symbol]){
    assert.deepEqual(preflight(route,route.requestUrl,{...f.resolver,answers},f.authority,clock),unavailable('denied'));
  }
  assert.equal(calls,0);
  assert.deepEqual(describeRequest(Object.defineProperty({...route},'hidden',{value:1})),unavailable('invalid'));
  assert.deepEqual(describeRequest({...route,[Symbol('hidden')]:true}),unavailable('invalid'));
  assert.deepEqual(describeRequest(Object.create(route)),unavailable('invalid'));
  const mutable={...route,scope:{...scope}};
  const e=fixtures(mutable);
  const prepared=preflight(mutable,mutable.requestUrl,e.resolver,e.authority,clock);
  assert.equal(prepared.kind,'pin_observed');
  mutable.scope.run='other';e.resolver.answers[0]='12.23.34.45';
  assert.equal(prepared.scope.run,scope.run);assert.equal(prepared.ipv4,'11.22.33.44');
});
