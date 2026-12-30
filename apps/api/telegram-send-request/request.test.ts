import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {describeIntent,prepareRequest} from './request.ts';

const scope={workspace:'workspace-fixture',agent:'agent-fixture',run:'run-fixture',actionSlot:'slot-fixture',
  request:'request-fixture',effect:'effect-fixture',installation:'install-fixture',account:'account-fixture',route:'route-fixture',
  requester:'requester-fixture',epoch:'1',routeRevision:'2',grantRevision:'3',policyRevision:'4',authorityRevision:'5',
  provider:'telegram',chatType:'private',chatId:'123456',topicMode:'none',topicId:null as string|null};
const route={scope,observedAtMs:1000,expiresAtMs:7000};
const clock={previousMs:900,nowMs:1500};
const user='Synthetic λ message\nSecond line';
const sha=(value:string)=>createHash('sha256').update(value,'utf8').digest('hex');
function evidence(r=route,u=user,silent=true){
  const described=describeIntent(r,u,silent);
  assert.equal(described.kind,'described');
  const approval={decision:'approve_once',approvalId:'approval-fixture',approvalRevision:'6',approver:r.scope.requester,
    scope:r.scope,bodyDigest:described.bodyDigest,intentDigest:described.intentDigest,approvedAtMs:800,expiresAtMs:6500};
  const authority={operation:'telegram.sendMessage.prepare',approvalState:'approved_unconsumed',grantState:'active',
    approvalId:approval.approvalId,approvalRevision:approval.approvalRevision,approver:approval.approver,scope:r.scope,
    bodyDigest:approval.bodyDigest,intentDigest:approval.intentDigest,approvalApprovedAtMs:approval.approvedAtMs,
    approvalExpiresAtMs:approval.expiresAtMs,routeObservedAtMs:r.observedAtMs,routeExpiresAtMs:r.expiresAtMs,
    grantExpiresAtMs:6600,observedAtMs:1200,expiresAtMs:6800};
  return {approval,authority};
}
const unavailable=(reason:'invalid'|'authority_mismatch'|'stale')=>({kind:'unavailable',reason});
test('fixed literal body and structured scope hashes; description exposes no body',()=>{
  const {approval,authority}=evidence();
  const result=prepareRequest(route,user,true,approval,authority,clock);
  assert.equal(result.kind,'prepared');
  const expected=JSON.stringify({chat_id:123456,text:user,link_preview_options:{is_disabled:true},disable_notification:true});
  assert.equal(result.bodyJson,expected);
  assert.equal(result.bodyDigest,sha(expected));
  assert.equal(result.intentDigest,sha(JSON.stringify(['nimmee.telegram.sendMessage.request.v1',
    ['workspace-fixture','agent-fixture','run-fixture','slot-fixture','request-fixture','effect-fixture','install-fixture',
      'account-fixture','route-fixture','requester-fixture','1','2','3','4','5','telegram','private','123456','none',null],sha(expected)])));
  assert.equal(result.approvalId,approval.approvalId);
  assert.equal(result.approvalRevision,approval.approvalRevision);
  assert.equal(result.expiresAtMs,6000);
  assert.ok(Object.isFrozen(result)&&Object.isFrozen(result.scope));
  assert.deepEqual(prepareRequest(route,user,true,approval,authority,clock),result);
  const described=describeIntent(route,user,true);
  assert.equal(described.kind,'described');
  assert.equal(Object.hasOwn(described,'bodyJson'),false);
  assert.equal(described.intentDigest,result.intentDigest);
  assert.deepEqual(prepareRequest(route,user,false,approval,authority,clock),unavailable('authority_mismatch'));
  assert.deepEqual(prepareRequest(route,user+' edited',true,approval,authority,clock),unavailable('authority_mismatch'));
});
test('canonical exact signed chat IDs, explicit forum topic and no implicit destination',()=>{
  const cases=[{chatType:'private',chatId:'4503599627370495',topicMode:'none',topicId:null,chat:4503599627370495},
    {chatType:'group',chatId:'-4503599627370495',topicMode:'none',topicId:null,chat:-4503599627370495},
    {chatType:'supergroup',chatId:'-123456',topicMode:'none',topicId:null,chat:-123456},
    {chatType:'supergroup',chatId:'-123456',topicMode:'forum_topic',topicId:'2147483647',chat:-123456}];
  for(const {chat,...target} of cases){
    const r={...route,scope:{...scope,...target}};
    const {approval,authority}=evidence(r,user,false);
    const result=prepareRequest(r,user,false,approval,authority,clock);
    assert.equal(result.kind,'prepared');
    const expected={chat_id:chat,...(target.topicId===null?{}:{message_thread_id:Number(target.topicId)}),
      text:user,link_preview_options:{is_disabled:true},disable_notification:false};
    assert.deepEqual(JSON.parse(result.bodyJson),expected);
  }
  for(const invalid of ['0','-0','+1','001',' 1','1\n','1e3','1.0','@username','4503599627370496','9007199254740993',1,-0]){
    assert.deepEqual(describeIntent({...route,scope:{...scope,chatId:invalid}},user,true),unavailable('invalid'));
  }
  const group={...scope,chatType:'group',chatId:'-123'};
  for(const invalid of ['-4503599627370496','-01','123','--1','-1\n']){
    assert.deepEqual(describeIntent({...route,scope:{...group,chatId:invalid}},user,true),unavailable('invalid'));
  }
  for(const topicId of ['1','0','-1','01','2147483648','2\n',2,null]){
    assert.deepEqual(describeIntent({...route,scope:{...group,chatType:'supergroup',topicMode:'forum_topic',topicId}},user,true),unavailable('invalid'));
  }
  for(const target of [{...scope,topicMode:'forum_topic',topicId:'2'}, {...group,topicMode:'forum_topic',topicId:'2'},
    {...scope,topicId:'2'}, {...group,chatType:'channel'}, {...group,chatType:'supergroup',topicMode:'default'}]){
    assert.deepEqual(describeIntent({...route,scope:target},user,true),unavailable('invalid'));
  }
  const a={...route,scope:{...group,chatType:'supergroup',topicMode:'forum_topic',topicId:'2'}};
  const {approval,authority}=evidence(a);
  assert.deepEqual(prepareRequest({...a,scope:{...a.scope,topicId:'3'}},user,true,approval,authority,clock),unavailable('authority_mismatch'));
  assert.deepEqual(prepareRequest({...a,scope:{...a.scope,topicMode:'none',topicId:null}},user,true,approval,authority,clock),unavailable('authority_mismatch'));
});
test('scope and request effect identity, grant revisions and every approval binding are exact',()=>{
  const {approval,authority}=evidence();
  for(const key of ['workspace','agent','run','actionSlot','request','effect','installation','account','route','requester',
    'epoch','routeRevision','grantRevision','policyRevision','authorityRevision','chatId'] as const){
    const replacement=['epoch','routeRevision','grantRevision','policyRevision','authorityRevision','chatId'].includes(key)?'7':'other-fixture';
    for(const side of ['route','approval','authority']){
      const changed={...scope,[key]:replacement};
      assert.deepEqual(prepareRequest(side==='route'?{...route,scope:changed}:route,user,true,
        side==='approval'?{...approval,scope:changed}:approval,side==='authority'?{...authority,scope:changed}:authority,clock),unavailable('authority_mismatch'));
    }
  }
  for(const [key,value] of Object.entries({approvalId:'different-fixture',approvalRevision:'9',approver:'different-requester',
    approvedAtMs:801,expiresAtMs:6501,bodyDigest:'a'.repeat(64),intentDigest:'b'.repeat(64),decision:'deny'})){
    assert.deepEqual(prepareRequest(route,user,true,{...approval,[key]:value},authority,clock),unavailable('authority_mismatch'));
  }
  for(const [key,value] of Object.entries({approvalId:'different-fixture',approvalRevision:'9',approver:'different-requester',
    approvalApprovedAtMs:801,approvalExpiresAtMs:6501,bodyDigest:'a'.repeat(64),intentDigest:'b'.repeat(64),
    operation:'different-operation',grantState:'revoked',approvalState:'consumed',routeObservedAtMs:1001,routeExpiresAtMs:7001})){
    assert.deepEqual(prepareRequest(route,user,true,approval,{...authority,[key]:value},clock),unavailable('authority_mismatch'));
  }
  assert.deepEqual(prepareRequest(route,user,true,{...approval,approver:'other-requester'},{...authority,approver:'other-requester'},clock),unavailable('authority_mismatch'));
  assert.deepEqual(prepareRequest(route,user,true,{...approval,bodyDigest:'A'.repeat(64)},authority,clock),unavailable('invalid'));
  const other=describeIntent({...route,scope:{...scope,account:'another-account'}},user,true);
  assert.equal(other.kind,'described');
  assert.equal(other.bodyDigest,approval.bodyDigest);
  assert.notEqual(other.intentDigest,approval.intentDigest);
});
test('shared opaque ledger identities and canonical revision strings',()=>{
  const r={...route,scope:{...scope,workspace:'工作区',requester:'用户',run:'😀'.repeat(256),actionSlot:'é'}};
  const {approval,authority}=evidence(r);
  const result=prepareRequest(r,user,true,approval,authority,clock);
  assert.equal(result.kind,'prepared');assert.equal(result.scope.run,r.scope.run);assert.equal(result.scope.requester,'用户');
  for(const run of ['', '😀'.repeat(257),'bad\u0000id','\uD800','x\u007f']){
    assert.deepEqual(describeIntent({...r,scope:{...r.scope,run}},user,true),unavailable('invalid'));
  }
  for(const epoch of ['0','01','1\n','1e3','1234567890123456789',1]){
    assert.deepEqual(describeIntent({...r,scope:{...r.scope,epoch}},user,true),unavailable('invalid'));
  }
});
test('byte and scalar limits, literal Unicode and conservative unsupported controls',()=>{
  const max='😀'.repeat(1024);
  assert.equal(describeIntent(route,max,true).kind,'described');
  assert.equal(describeIntent(route,'x'.repeat(4096),true).kind,'described');
  assert.deepEqual(describeIntent(route,max+'x',true),unavailable('invalid'));
  assert.deepEqual(describeIntent(route,'x'.repeat(4097),true),unavailable('invalid'));
  const text='  literal "quoted" \\ text é\n日本語\t 😀  ';
  const {approval,authority}=evidence(route,text);
  const prepared=prepareRequest(route,text,true,approval,authority,clock);
  assert.equal(prepared.kind,'prepared');assert.equal(JSON.parse(prepared.bodyJson).text,text);
  const a=describeIntent(route,'e\u0301',true),b=describeIntent(route,'é',true);
  assert.equal(a.kind,'described');assert.equal(b.kind,'described');assert.notEqual(a.intentDigest,b.intentDigest);
  for(const invalid of ['', '  \t\n', 'bad\u0000', 'bad\u000D', '\uD800','\uDC00','bad\u202e','bad\u200d',
    'hi @everyone','hi ＠everyone','hi ﹫everyone','/start','hi\n/start','hi ／start','tg://user?id=1',
    'https://example.invalid','http://example.invalid','t.me/example','telegram.me/foo','telegram.dog/bar','www.example.invalid','ftp://example.invalid']){
    assert.deepEqual(describeIntent(route,invalid,true),unavailable('invalid'));
  }
  assert.deepEqual(describeIntent(route,{text:'synthetic'},true),unavailable('invalid'));
  assert.deepEqual(describeIntent(route,user,'true'),unavailable('invalid'));
});
test('exclusive expiry across route approval current grant and authority, monotone bounded time',()=>{
  const {approval,authority}=evidence();
  assert.equal(prepareRequest(route,user,true,approval,authority,{previousMs:1000,nowMs:5999}).kind,'prepared');
  assert.deepEqual(prepareRequest(route,user,true,approval,authority,{previousMs:1000,nowMs:6000}),unavailable('stale'));
  assert.deepEqual(prepareRequest(route,user,true,approval,authority,{previousMs:1001,nowMs:1500}),unavailable('stale'));
  assert.deepEqual(prepareRequest(route,user,true,approval,authority,{previousMs:900,nowMs:1199}),unavailable('stale'));
  assert.deepEqual(prepareRequest(route,user,true,approval,{...authority,observedAtMs:999},clock),unavailable('stale'));
  assert.deepEqual(prepareRequest(route,user,true,{...approval,approvedAtMs:1300},{...authority,approvalApprovedAtMs:1300},clock),unavailable('stale'));
  for(const end of ['grantExpiresAtMs','expiresAtMs'] as const){
    assert.deepEqual(prepareRequest(route,user,true,approval,{...authority,[end]:1500},clock),unavailable('stale'));
  }
  assert.deepEqual(prepareRequest(route,user,true,{...approval,expiresAtMs:1500},{...authority,approvalExpiresAtMs:1500},clock),unavailable('stale'));
  const short={...route,expiresAtMs:1500};
  const shortEvidence=evidence(short);
  assert.deepEqual(prepareRequest(short,user,true,shortEvidence.approval,shortEvidence.authority,clock),unavailable('stale'));
  for(const nowMs of [-0,-1,NaN,Infinity,1.1,253402300800000,Number.MAX_SAFE_INTEGER,'1500']){
    assert.deepEqual(prepareRequest(route,user,true,approval,authority,{previousMs:900,nowMs}),unavailable('invalid'));
  }
  const max=253402300799999;
  const lastRoute={...route,observedAtMs:max-1000,expiresAtMs:max};
  const lastEvidence=evidence(lastRoute);
  const lastApproval={...lastEvidence.approval,approvedAtMs:max-2000,expiresAtMs:max};
  const lastAuthority={...lastEvidence.authority,approvalApprovedAtMs:lastApproval.approvedAtMs,approvalExpiresAtMs:max,
    grantExpiresAtMs:max,observedAtMs:max-100,expiresAtMs:max};
  const last=prepareRequest(lastRoute,user,true,lastApproval,lastAuthority,{previousMs:max-1000,nowMs:max-1});
  assert.equal(last.kind,'prepared');assert.equal(last.expiresAtMs,max);
  assert.deepEqual(prepareRequest(lastRoute,user,true,lastApproval,lastAuthority,{previousMs:max-1000,nowMs:max}),unavailable('stale'));
  assert.deepEqual(describeIntent({...lastRoute,expiresAtMs:max+1},user,true),unavailable('invalid'));
});
test('exact detached records reject all extras, getters and proxies without caller code or hidden options',()=>{
  const {approval,authority}=evidence();
  for(const key of ['url','headers','bot_token','parse_mode','entities','reply_markup','reply_parameters','forward','media',
    'business_connection_id','ephemeral_message_parameters','direct_messages_topic_id','allow_paid_broadcast','link_preview_options','chat_id']){
    assert.deepEqual(describeIntent({...route,[key]:true},user,true),unavailable('invalid'));
    assert.deepEqual(prepareRequest(route,user,true,{...approval,[key]:true},authority,clock),unavailable('invalid'));
    assert.deepEqual(prepareRequest(route,user,true,approval,{...authority,[key]:true},clock),unavailable('invalid'));
  }
  let calls=0;
  const getter={...route,get scope(){calls++;return scope;}};
  const proxy=new Proxy(authority,{ownKeys(){calls++;return Reflect.ownKeys(authority);}});
  assert.deepEqual(describeIntent(getter,user,true),unavailable('invalid'));
  assert.deepEqual(prepareRequest(route,user,true,approval,proxy,clock),unavailable('invalid'));
  const approvedProxy=new Proxy(approval,{get(){calls++;throw Error('unexpected');}});
  assert.deepEqual(prepareRequest(route,user,true,approvedProxy,authority,clock),unavailable('invalid'));
  assert.equal(calls,0);
  assert.deepEqual(describeIntent(Object.defineProperty({...route},'other',{value:1}),user,true),unavailable('invalid'));
  assert.deepEqual(describeIntent({...route,[Symbol('extra')]:true},user,true),unavailable('invalid'));
  assert.deepEqual(describeIntent(Object.create(route),user,true),unavailable('invalid'));
  const mutable={...route,scope:{...scope}};
  const e=evidence(mutable);
  const result=prepareRequest(mutable,user,true,e.approval,e.authority,clock);
  assert.equal(result.kind,'prepared');
  mutable.scope.chatId='123';e.approval.approvalId='changed';
  assert.equal(result.scope.chatId,scope.chatId);assert.equal(result.approvalId,'approval-fixture');
});
