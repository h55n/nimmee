import assert from 'node:assert/strict';
import test from 'node:test';
import {HistoryModel,type HistoryScope,type HistoryPage} from './model.ts';

const scope:HistoryScope={viewerId:'fixture-owner-a',workspaceId:'fixture-workspace-a',threadId:'fixture-room-a',agentId:'fixture-agent-a',authorizationRevision:1,challenge:'12345678-1234-4123-8123-123456789abc:1'};
const first='12345678-1234-4123-8123-123456789abd',second='12345678-1234-4123-8123-123456789abe';
const date='2026-01-01T00:00:00.000Z',expires='2026-01-01T00:00:30.000Z';
function page(offset=0):HistoryPage{
  const total=22,limit=20;return {
    scope,anchorSeq:'22',revision:'27',anchorObservedAt:date,observedAt:date,expiresAt:expires,
    agent:{agentId:scope.agentId,location:'device',total,statusCounts:{queued:21,running:0,waiting:1,cancelled:0,succeeded:0,failed:0}},
    rows:Array.from({length:Math.min(limit,total-offset)},(_,i)=>({runId:'run-'+(total-offset-i),createdSeq:String(total-offset-i),createdAt:date,state:(total-offset-i===1?'waiting':'queued'),stateChangedAt:date,version:'1'})),
    page:{id:offset===0?first:second,previous:offset===0?null:first,next:offset===0?second:null,limit}
  };
}
test('scoped host pages retain anchor, issued cursors, exact row selection and original deadline',()=>{
  const m=new HistoryModel(),start=m.begin(scope,100);
  assert.ok(start);assert.equal(m.receive(start,page(),110),true);
  const a=m.view(110);assert.equal(a.status,'current');if(a.status!=='current')return;
  const chosen=m.choose(a.page,a.page.rows[0],111);assert.ok(chosen);assert.ok(m.currentSelection(chosen,111));
  const next=m.navigate('next',112);assert.ok(next);assert.equal(next.target,second);assert.equal(m.currentSelection(chosen,112),false);
  assert.equal(m.receive(next,page(20),120),true);
  const b=m.view(120);assert.equal(b.status,'current');if(b.status!=='current')return;
  assert.equal(b.page.rows.length,2);assert.equal(b.page.agent.total,22);
  const previous=m.navigate('previous',130);assert.ok(previous);assert.equal(previous.target,first);
  assert.equal(m.receive(previous,page(),140),true);assert.equal(m.receive(start,page(),150),false);
  assert.equal(m.view(30100).status,'unknown');
});
test('invalid scope/authority, extra payload, wrong versions/counts, ordering and cursor drift fail closed',()=>{
  const bad=[(p:any)=>p.scope.agentId='other',(p:any)=>p.agent.agentId='other',(p:any)=>p.rows[0].payload='secret',
    (p:any)=>p.rows[0].version='-1',(p:any)=>p.agent.statusCounts.queued=22,(p:any)=>p.rows[0].createdSeq=p.rows[1].createdSeq,
    (p:any)=>p.page.limit=21,(p:any)=>p.page.previous=first,(p:any)=>p.expiresAt=date,(p:any)=>p.rows[0].stateChangedAt='not-a-time'];
  for(const mutate of bad){const m=new HistoryModel(),r=m.begin(scope,0);assert.ok(r);const p=structuredClone(page());mutate(p);assert.equal(m.receive(r,p,1),false);assert.notEqual(m.view(1).status,'current');}
  for(const mutate of [(p:any)=>p.anchorSeq='23',(p:any)=>p.revision='28',(p:any)=>p.page.id=first,(p:any)=>p.rows[0].createdSeq='21',(p:any)=>p.agent.statusCounts.waiting=0]){
    const m=new HistoryModel(),r=m.begin(scope,0);assert.ok(r);assert.ok(m.receive(r,page(),1));const next=m.navigate('next',2);assert.ok(next);const p=structuredClone(page(20));mutate(p);assert.equal(m.receive(next,p,3),false);assert.notEqual(m.view(3).status,'current');
  }
});
test('retired challenge, disconnected display, and detached object cannot reappear or select',()=>{
  const m=new HistoryModel(),r=m.begin(scope,0);assert.ok(r);m.retire('offline');assert.equal(m.receive(r,page(),1),false);assert.equal(m.view(1).status,'offline');
  const fresh=m.begin({...scope,challenge:scope.challenge.replace(':1',':2')},2);assert.ok(fresh);
  assert.equal(m.receive(fresh,page(),3),false);assert.notEqual(m.view(3).status,'current');
  const r2=m.begin(scope,4);assert.ok(r2);assert.ok(m.receive(r2,page(),5));const v=m.view(5);if(v.status!=='current')throw Error('Missing current page');
  assert.equal(m.choose(v.page,{...v.page.rows[0]},6),null);assert.equal(m.choose({...v.page},v.page.rows[0],6),null);
  m.retire('unknown');assert.equal(m.choose(v.page,v.page.rows[0],6),null);
});

test('revisiting an issued page cannot change its previously observed summaries or cursor shape',()=>{
  const m=new HistoryModel(),start=m.begin(scope,0);assert.ok(start);assert.ok(m.receive(start,page(),1));
  const next=m.navigate('next',2);assert.ok(next);assert.ok(m.receive(next,page(20),3));
  const previous=m.navigate('previous',4);assert.ok(previous);
  const drift=structuredClone(page()) as unknown as {rows:{version:string}[]};
  drift.rows[0].version='2';assert.equal(m.receive(previous,drift,5),false);assert.equal(m.view(5).status,'error');
});
test('selected approval expiry caps the original anchored display window without granting authority',()=>{
  const m=new HistoryModel(),start=m.begin(scope,100);assert.ok(start);assert.ok(m.receive(start,page(),110));
  const v=m.view(110);if(v.status!=='current')throw Error('Missing current page');
  const choice=m.choose(v.page,v.page.rows[0],110);assert.ok(choice);
  assert.ok(m.limitApproval(choice,'2026-01-01T00:00:01.000Z',110));assert.equal(m.remaining(110),990);
  assert.ok(!m.currentSelection(choice,1100));assert.equal(m.view(1100).status,'unknown');
});
