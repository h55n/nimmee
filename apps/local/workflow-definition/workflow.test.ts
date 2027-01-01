import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { WorkflowDefinitions,type Broker,type Review } from './index.ts';

const owner={workspaceId:'work_A',ownerId:'owner_A',authorizationRevision:'auth_1',policyRevision:'policy_1'};
const alternate={...owner,workspaceId:'work_B'};
const fixture=()=>{
  const dir=mkdtempSync(join(tmpdir(),'nimmee-flow-'));
  return {path:join(dir,'workflow.sqlite'),remove:()=>{
    if(process.env.NIMMEE_RETAIN_TEST_FIXTURES!=='1')rmSync(dir,{recursive:true,force:true});
  }};
};
const node=(id:string,kind:string,refId:string)=>({id,kind,refId});
const edge=(from:string,label:string,to:string)=>({from,label,to});
function definition(agent='agent_alpha'){
  return {nodes:[{id:'entry',kind:'entry'},node('agent','agent',agent),node('model','model','model_fast'),
    node('branch','condition','is_eligible'),node('review','approval','owner_review'),
    node('result','output','result_allow'),node('stop','output','result_stop')],
  edges:[edge('entry','next','agent'),edge('agent','next','model'),edge('model','next','branch'),
    edge('branch','yes','review'),edge('branch','no','stop'),edge('review','allow','result'),edge('review','deny','stop')]};
}
const create=(graph=definition(),key='create')=>({kind:'create',workflowId:'flow',key,expected:null,graph});
const edit=(graph=definition('agent_beta'),key='edit',expected=1)=>({kind:'edit',workflowId:'flow',key,expected,graph});
const undo=()=>({kind:'undo',workflowId:'flow',key:'undo',expected:2,fromRevision:1});
type Input=ReturnType<typeof create>|ReturnType<typeof edit>|ReturnType<typeof undo>;

function authority(){
  const flags={active:true,editing:true,reviewing:true,auth:'auth_1',policy:'policy_1',reviews:0};
  const owners=new Set(['owner_A']),blocked=new Set<string>(),accepted=new Map<string,Review>();
  const broker:Broker={
    authorize(s,_w,op){return flags.active && owners.has(s.ownerId) && s.authorizationRevision===flags.auth &&
      s.policyRevision===flags.policy && (flags.editing || op==='inspect');},
    current(s,w,op,refs,review){return broker.authorize(s,w,op)&&
      (review===null||flags.reviewing&&JSON.stringify(accepted.get(review.reviewId))===JSON.stringify(review))&&
      refs.every(ref=>!blocked.has(ref.kind+':'+ref.refId));},
    visibleReference(_s,_w,r){return !blocked.has(r.kind+':'+r.refId);},
    confirmReview(r){flags.reviews++;return flags.reviewing && JSON.stringify(accepted.get(r.reviewId))===JSON.stringify(r);},
  };
  return {broker,blocked,owners,flags,attest(flow:WorkflowDefinitions,request:Input,reviewId:string,s=owner){
    const p=flow.preview(s,request);
    accepted.set(reviewId,{scope:s,workflowId:request.workflowId,kind:p.next.kind,expected:request.expected,
      fromRevision:p.next.fromRevision,digest:p.digest,reviewId});
    return {id:reviewId,digest:p.digest};
  }};
}
async function opened<T>(f:(flow:WorkflowDefinitions,h:ReturnType<typeof authority>,p:string)=>T|Promise<T>):Promise<T>{
  const file=fixture(),h=authority(),flow=new WorkflowDefinitions(file.path,h.broker);
  try{return await f(flow,h,file.path);}
  finally{flow.close();file.remove();}
}
function counts(path:string){
  const sql=new DatabaseSync(path,{readOnly:true});
  try{return ['workflow_head','workflow_version','receipt'].map(t=>sql.prepare('SELECT count(*) AS n FROM '+t).get()?.n);}
  finally{sql.close();}
}

test('preview is read-only, canonical and not sufficient to authorize create',()=>opened((flow,h,path)=>{
  const req=create(),p=flow.preview(owner,req),reordered=definition();
  reordered.nodes.reverse();reordered.edges.reverse();
  assert.deepEqual(flow.preview(owner,create(reordered)),p);
  assert.equal(flow.inspect(owner,'flow'),null);
  assert.deepEqual(counts(path),[0,0,0]);
  assert.throws(()=>flow.apply(owner,req,{id:'review',digest:p.digest}),/workflow_review_required/);
  assert.deepEqual(counts(path),[0,0,0]);
  const a=h.attest(flow,req,'review');
  assert.throws(()=>flow.apply(owner,create(definition(),'other'),a),/workflow_review_changed/);
  assert.deepEqual(flow.apply(owner,create(reordered),a),
    {revision:1,definitionDigest:p.next.definitionDigest,replay:false});
  assert.deepEqual(flow.inspect(owner,'flow'),p.next);
  assert.deepEqual(counts(path),[1,1,1]);
}));

test('rejects unknown fields and kinds, duplicate IDs and bad identifiers or endpoints',()=>opened(flow=>{
  const g=definition(),invalid=[
    {...g,code:'not-executable'}, {...g,nodes:[...g.nodes,node('x','script','source')]},
    {...g,nodes:[...g.nodes,node('agent','agent','other')]},
    {...g,nodes:g.nodes.map(x=>x.id==='agent'?{...x,refId:'file://source'}:x)},
    {...g,nodes:g.nodes.map(x=>x.id==='agent'?{...x,refId:'agent\n'}:x)},
    {...g,edges:[...g.edges,edge('entry','next','missing')]},
    {...g,edges:g.edges.map(x=>x.from==='entry'?{...x,to:'missing'}:x)},
    {...g,edges:g.edges.map(x=>x.from==='agent'?{...x,to:'entry'}:x)},
  ];
  for(const graph of invalid)assert.throws(()=>flow.preview(owner,{...create(),graph}),/invalid_workflow/);
  assert.equal(flow.inspect(owner,'flow'),null);
}));

test('rejects missing/wrong labels, identical branch destinations, cycles and orphan nodes',()=>opened(flow=>{
  const g=definition(),invalid=[
    g.edges.filter(x=>x.label!=='deny'),
    g.edges.map(x=>x.label==='deny'?{...x,label:'next'}:x),
    g.edges.map(x=>x.label==='deny'?{...x,to:'result'}:x),
  ];
  for(const edges of invalid)assert.throws(()=>flow.preview(owner,create({...g,edges})),/invalid_workflow_branches/);
  const loop=g.edges.map(x=>x.from==='agent'?{...x,to:'agent'}:x);
  assert.throws(()=>flow.preview(owner,create({...g,edges:loop})),/workflow_cycle/);
  assert.throws(()=>flow.preview(owner,{...create(),graph:{...g,nodes:[...g.nodes,node('orphan','output','x')]}}),
    /workflow_unreachable/);
}));

test('bounds testable graph size and longest path',()=>opened(flow=>{
  function chain(count:number){
    const nodes=[{id:'start',kind:'entry'},...Array.from({length:count-2},(_,i)=>node('a'+i,'agent','shared')),
      node('finish','output','finished')];
    return {nodes,edges:nodes.slice(0,-1).map((x,i)=>edge(x.id,'next',nodes[i+1].id))};
  }
  assert.equal(flow.preview(owner,{...create(),graph:chain(24)}).next.graph.nodes.length,24);
  assert.throws(()=>flow.preview(owner,{...create(),graph:chain(25)}),/workflow_too_deep/);
  assert.throws(()=>flow.preview(owner,{...create(),graph:chain(49)}),/invalid_workflow_size/);
}));

test('current reference and policy authorization gates apply, inspect and exact replay',()=>opened((flow,h)=>{
  const req=create(),a=h.attest(flow,req,'r1');h.blocked.add('model:model_fast');
  assert.throws(()=>flow.apply(owner,req,a),/workflow_reference_not_visible/);
  assert.equal(h.flags.reviews,0);
  h.blocked.clear();flow.apply(owner,req,a);h.blocked.add('model:model_fast');
  assert.throws(()=>flow.inspect(owner,'flow'),/workflow_reference_not_visible/);
  assert.throws(()=>flow.apply(owner,req,a),/workflow_reference_not_visible/);
  h.blocked.clear();
  const next=edit(),b=h.attest(flow,next,'r2');
  h.flags.auth='auth_2';h.flags.policy='policy_2';
  assert.throws(()=>flow.apply(owner,next,b),/workflow_not_found/);
  const current={...owner,authorizationRevision:'auth_2',policyRevision:'policy_2'};
  assert.throws(()=>flow.apply(current,next,b),/workflow_review_changed/);
  assert.equal(flow.inspect(current,'flow')?.revision,1);
  h.flags.editing=false;
  assert.throws(()=>flow.preview(current,next),/workflow_not_found/);
  h.flags.active=false;
  assert.throws(()=>flow.inspect(current,'flow'),/workflow_not_found/);
}));

test('a review callback cannot authorize a commit after its reference or operation was revoked',()=>opened((_flow,_h,path)=>{
  const h=authority();
  let revokeReference=true;
  const current=new WorkflowDefinitions(path,{...h.broker,confirmReview:r=>{
    const accepted=h.broker.confirmReview(r);
    if(revokeReference)h.blocked.add('agent:agent_alpha');else h.flags.editing=false;
    return accepted;
  }});
  try{
    const req=create(),a=h.attest(current,req,'revoke');
    assert.throws(()=>current.apply(owner,req,a),/workflow_reference_not_visible/);
    assert.deepEqual(counts(path),[0,0,0]);
    h.blocked.clear();
    revokeReference=false;
    assert.throws(()=>current.apply(owner,req,a),/workflow_not_found/);
    assert.deepEqual(counts(path),[0,0,0]);
  }finally{current.close();}
}));

test('separate workspace namespace; another owner cannot retrieve or overwrite a known ID',()=>opened((flow,h)=>{
  const req=create(),a=h.attest(flow,req,'same');
  flow.apply(owner,req,a);
  h.owners.add('different_owner');
  const outsider={...owner,ownerId:'different_owner'};
  assert.throws(()=>flow.inspect(outsider,'flow'),/workflow_not_found/);
  assert.throws(()=>flow.preview(outsider,edit()),/workflow_not_found/);
  assert.throws(()=>flow.apply(outsider,req,a),/workflow_not_found/);
  assert.equal(flow.inspect(alternate,'flow'),null);
  const b=h.attest(flow,req,'same',alternate);
  assert.notEqual(a.digest,b.digest);
  assert.throws(()=>flow.apply(alternate,req,a),/workflow_review_changed/);
  assert.equal(flow.apply(alternate,req,b).revision,1);
}));

test('undo checks current reference visibility and fresh review; new version preserves immutable history',()=>opened((flow,h,path)=>{
  const c=create();flow.apply(owner,c,h.attest(flow,c,'one'));
  const original=flow.inspect(owner,'flow')!,x=edit();flow.apply(owner,x,h.attest(flow,x,'two'));
  const current=flow.inspect(owner,'flow')!,req=undo(),a=h.attest(flow,req,'three');
  h.blocked.add('agent:agent_alpha');
  assert.throws(()=>flow.inspect(owner,'flow',1),/workflow_reference_not_visible/);
  assert.throws(()=>flow.apply(owner,req,a),/workflow_reference_not_visible/);
  assert.deepEqual(flow.inspect(owner,'flow'),current);
  h.blocked.clear();
  assert.throws(()=>flow.apply(owner,req,h.attest(flow,req,'two')),/workflow_review_spent/);
  assert.equal(flow.apply(owner,req,a).revision,3);
  const restored=flow.inspect(owner,'flow')!;
  assert.equal(restored.kind,'undo');
  assert.equal(restored.fromRevision,1);
  assert.deepEqual(restored.graph,original.graph);
  assert.deepEqual(flow.inspect(owner,'flow',1),original);
  assert.deepEqual(flow.inspect(owner,'flow',2),current);
  assert.throws(()=>flow.preview(owner,edit(definition(),'unchanged',3)),/unchanged_workflow/);
  const sql=new DatabaseSync(path);
  try{
    assert.throws(()=>sql.exec("UPDATE workflow_version SET digest='modified' WHERE revision=1"),/immutable_workflow_version/);
    assert.throws(()=>sql.exec("DELETE FROM receipt WHERE key='create'"),/immutable_workflow_receipt/);
  }finally{sql.close();}
  assert.deepEqual(counts(path),[1,3,3]);
}));

test('restart replays original revision after later edit, without performing a second review',()=>{
  const file=fixture(),h=authority(),first=new WorkflowDefinitions(file.path,h.broker),c=create();
  const a=h.attest(first,c,'initial');
  try{
    first.apply(owner,c,a);
    const x=edit();first.apply(owner,x,h.attest(first,x,'next'));
  }finally{first.close();}
  const later=authority();later.flags.reviewing=false;
  const second=new WorkflowDefinitions(file.path,later.broker);
  try{
    assert.equal(second.apply(owner,c,a).revision,1);
    assert.equal(second.apply(owner,c,a).replay,true);
    assert.equal(later.flags.reviews,0);
    assert.throws(()=>second.apply(owner,create(definition('different')),a),/workflow_key_reused/);
    assert.equal(second.inspect(owner,'flow')?.revision,2);
  }finally{second.close();file.remove();}
});

test('rejects blank-pragmas foreign SQLite namesake and preserves exact contents',()=>{
  const file=fixture();
  try{
    const db=new DatabaseSync(file.path);db.exec("CREATE TABLE sqliteMetadata(label TEXT); INSERT INTO sqliteMetadata VALUES ('synthetic')");
    db.close();
    assert.throws(()=>new WorkflowDefinitions(file.path,authority().broker),/unrecognized_database/);
    const read=new DatabaseSync(file.path,{readOnly:true});
    try{
      assert.equal(read.prepare('PRAGMA user_version').get()?.user_version,0);
      assert.equal(read.prepare('PRAGMA application_id').get()?.application_id,0);
      assert.equal(read.prepare('PRAGMA journal_mode').get()?.journal_mode,'delete');
      assert.equal(read.prepare('SELECT label FROM sqliteMetadata').get()?.label,'synthetic');
    }finally{read.close();}
  }finally{file.remove();}
});

const entryUrl=new URL('./index.ts',import.meta.url).href;
const childCode=`
  import { DatabaseSync } from 'node:sqlite';
  import { WorkflowDefinitions } from ${JSON.stringify(entryUrl)};
  const [path,s,req,approval,mode]=JSON.parse(process.argv[1]);
  const store=new WorkflowDefinitions(path,{authorize:()=>true,visibleReference:()=>true,current:(_s,_w,_op,_refs,r)=>r===null||(r.reviewId===approval.id&&r.digest===approval.digest),
    confirmReview:r=>r.reviewId===approval.id && r.digest===approval.digest});
  if(mode==='before' || mode==='after'){
    const exec=DatabaseSync.prototype.exec;
    DatabaseSync.prototype.exec=function(sql){
      if(sql==='COMMIT' && mode==='before')process.exit(41);
      const value=Reflect.apply(exec,this,[sql]);
      if(sql==='COMMIT' && mode==='after')process.exit(42);
      return value;
    };
  }
  try{
    process.stdout.write(JSON.stringify(store.apply(s,req,approval)));
  }catch (e){
    process.stdout.write(JSON.stringify({error:e.message}));
  }finally{store.close();}
`;
function worker(path:string,req:unknown,approval:unknown,mode='normal'):Promise<{code:number|null;out:string}>{
  return new Promise((resolve,reject)=>{
    const p=spawn(process.execPath,['--disable-warning=ExperimentalWarning','--input-type=module','-e',childCode,
      JSON.stringify([path,owner,req,approval,mode])],{stdio:['ignore','pipe','pipe'],timeout:8000});
    let out='';
    p.stdout.setEncoding('utf8').on('data',data=>out+=data);
    p.once('error',reject);
    p.once('close',code=>resolve({code,out}));
  });
}

test('two independent SQLite processes racing the same expected revision cannot both commit',()=>opened(async(flow,h,path)=>{
  const req=create();flow.apply(owner,req,h.attest(flow,req,'one'));
  const a=edit(definition('agent_x'),'racex'),b=edit(definition('agent_y'),'racey');
  const evidence=await Promise.all([worker(path,a,h.attest(flow,a,'x')),worker(path,b,h.attest(flow,b,'y'))]);
  assert.deepEqual(evidence.map(x=>x.code),[0,0]);
  const results=evidence.map(x=>JSON.parse(x.out));
  assert.equal(results.filter(x=>x.revision===2&&!x.replay).length,1);
  assert.equal(results.filter(x=>x.error==='stale_workflow_revision').length,1);
  assert.deepEqual(counts(path),[1,2,2]);
}));

test('independent exact retries consume one review and return one original result',()=>opened(async(flow,h,path)=>{
  const req=create(),a=h.attest(flow,req,'one-exact');
  const evidence=await Promise.all([worker(path,req,a),worker(path,req,a)]);
  assert.deepEqual(evidence.map(x=>x.code),[0,0]);
  const results=evidence.map(x=>JSON.parse(x.out));
  assert.deepEqual(results.map(x=>x.revision),[1,1]);
  assert.equal(results[0].definitionDigest,results[1].definitionDigest);
  assert.equal(results.filter(x=>x.replay).length,1);
  assert.deepEqual(counts(path),[1,1,1]);
}));

test('process exit before SQL commit rolls back the complete write; after commit replay survives lost reply',()=>opened(async(flow,h,path)=>{
  const req=create(),a=h.attest(flow,req,'lost');
  assert.deepEqual(await worker(path,req,a,'before'),{code:41,out:''});
  assert.equal(flow.inspect(owner,'flow'),null);
  assert.deepEqual(counts(path),[0,0,0]);
  assert.deepEqual(await worker(path,req,a,'after'),{code:42,out:''});
  assert.equal(flow.inspect(owner,'flow')?.revision,1);
  h.flags.reviewing=false;
  assert.equal(flow.apply(owner,req,a).replay,true);
  assert.equal(h.flags.reviews,0);
  assert.deepEqual(counts(path),[1,1,1]);
}));

test('later reference checks cannot retire earlier visibility or operation authority unnoticed',()=>opened((flow,h,path)=>{
  const req=create(),approval=h.attest(flow,req,'aggregate');
  let invalidate:'operation'|'reference'|null=null;
  const reader=new WorkflowDefinitions(path,{...h.broker,visibleReference(s,w,ref){
    const allowed=h.broker.visibleReference(s,w,ref);
    if(ref.refId==='result_stop'){
      if(invalidate==='reference')h.blocked.add('agent:agent_alpha');
      if(invalidate==='operation')h.flags.active=false;
    }
    return allowed;
  }});
  try{
    invalidate='reference';
    assert.throws(()=>reader.preview(owner,req),/workflow_not_found/);
    h.blocked.clear();
    invalidate='operation';
    assert.throws(()=>reader.apply(owner,req,approval),/workflow_not_found/);
    assert.deepEqual(counts(path),[0,0,0]);
    h.flags.active=true;
    flow.apply(owner,req,approval);
    invalidate='reference';
    assert.throws(()=>reader.inspect(owner,'flow'),/workflow_not_found/);
    h.blocked.clear();
    assert.throws(()=>reader.apply(owner,req,approval),/workflow_not_found/);
    assert.deepEqual(counts(path),[1,1,1]);
  }finally{reader.close();}
}));

test('a review revoked during the final reference pass cannot commit',()=>opened((_flow,h,path)=>{
  let confirmed=false;
  const guarded=new WorkflowDefinitions(path,{...h.broker,
    confirmReview(review){
      confirmed=h.broker.confirmReview(review);
      return confirmed;
    },
    visibleReference(s,w,ref){
      if(confirmed)h.flags.reviewing=false;
      return h.broker.visibleReference(s,w,ref);
    }
  });
  try{
    const request=create(),approval=h.attest(guarded,request,'retired-review');
    assert.throws(()=>guarded.apply(owner,request,approval),/workflow_not_found/);
    assert.equal(confirmed,true);
    assert.deepEqual(counts(path),[0,0,0]);
  }finally{guarded.close();}
}));
