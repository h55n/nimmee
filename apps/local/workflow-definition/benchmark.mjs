import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { WorkflowDefinitions } from './index.ts';

const graph={nodes:[{id:'entry',kind:'entry'}],edges:[{from:'entry',to:'branch_0',label:'next'}]};
for(let i=0;i<47;i++){
  const id=(i<23?'branch_':'out_')+i;
  graph.nodes.push({id,kind:i<23?'condition':'output',refId:'ref_'+i});
  if(i<23)for(const [offset,label] of [[1,'yes'],[2,'no']]){
    const x=2*i+offset;
    graph.edges.push({from:id,to:(x<23?'branch_':'out_')+x,label});
  }
}
const scope={workspaceId:'demo',ownerId:'owner',authorizationRevision:'auth_1',policyRevision:'policy_1'};
const dir=mkdtempSync(join(tmpdir(),'workflow-bench-'));
let reviewed;
const flow=new WorkflowDefinitions(join(dir,'workflow.sqlite'),{
  authorize:()=>true,visibleReference:()=>true,current:(_s,_w,_op,_refs,r)=>r===null||r.digest===reviewed,confirmReview:r=>r.digest===reviewed,
});
try{
  const request=i=>({kind:'create',expected:null,workflowId:'synthetic_'+i,key:'once',graph});
  for(let i=0;i<20;i++)flow.preview(scope,request(i));
  const preview=[],write=[];
  for(let i=0;i<200;i++){
    const q=request(i),start=performance.now(),p=flow.preview(scope,q),prepared=performance.now();
    reviewed=p.digest;
    flow.apply(scope,q,{id:'review_'+i,digest:reviewed});
    preview.push(prepared-start);write.push(performance.now()-prepared);
  }
  const p95=xs=>xs.sort((a,b)=>a-b)[Math.ceil(xs.length*.95)-1];
  process.stdout.write(JSON.stringify({count:write.length,graphNodes:graph.nodes.length,graphEdges:graph.edges.length,
    previewP95ms:p95(preview),commitP95ms:p95(write)})+'\n');
}finally{
  flow.close();
  if(process.env.NIMMEE_RETAIN_TEST_FIXTURES!=='1')rmSync(dir,{recursive:true,force:true});
}
