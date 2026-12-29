import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { ConversationViewState } from './index.ts';

const dir=mkdtempSync(join(tmpdir(),'nimmee-conversation-view-benchmark-'));
const scope={workspaceId:'fixture-workspace',viewerId:'fixture-viewer',authorizationRevision:'1',policyRevision:'1'};
const view=new ConversationViewState(join(dir,'state.sqlite'),{
  visible(s,conversationId){return s.workspaceId===scope.workspaceId && s.viewerId===scope.viewerId ?
    {workspaceId:s.workspaceId,viewerId:s.viewerId,conversationId,epoch:'4',visibilityRevision:'2',highestVisible:'16'} : null;},
  recordable(_scope,_view,through){return BigInt(through)<=16n;},
});
const timings=[];
try{
  for(let i=0;i<20;i++){
    const conversationId='fixture-conversation-'+i;
    const start=performance.now();
    for(let pos=1;pos<=16;pos++){
      const result=view.execute(scope,{conversationId,kind:'read',through:String(pos),epoch:'4',visibilityRevision:'2',key:'fixture-'+pos});
      assert.equal(result.outcome.through,String(pos));
    }
    const snapshot=view.get(scope,conversationId);
    timings.push(performance.now()-start);
    assert.equal(snapshot.hasUnread,false);
  }
}finally{view.close();rmSync(dir,{recursive:true,force:true});}
timings.sort((a,b)=>a-b);
process.stdout.write(JSON.stringify({engine:process.version,samples:timings.length,updatesPerSample:16,
  p50Ms:+timings[9].toFixed(3),p95Ms:+timings[18].toFixed(3)})+'\n');
