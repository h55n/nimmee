import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { AgentProfiles } from './index.ts';

const dir=mkdtempSync(join(tmpdir(),'nimmee-agent-profile-bench-'));
const principal={workspaceId:'fixture-workspace',subjectId:'fixture-owner',authorizationRevision:1,policyRevision:1};
const actor={name:'Fixture librarian',job:'Review synthetic notes',
  instructions:'x'.repeat(16_384),avatar:'leaf',color:'#193d72',backdrop:'plain',notifications:'off'};
let approved='';
const store=new AgentProfiles(join(dir,'profiles.sqlite'),{
  authorize:s=>s.workspaceId===principal.workspaceId && s.subjectId===principal.subjectId &&
    s.authorizationRevision===1 && s.policyRevision===1,
  confirmReview:p=>p.reviewDigest===approved,
});
const elapsed=[];
try {
  for(let n=0;n<20;n++){
    const create={kind:'create',profile:actor};
    const start=performance.now();
    approved=store.preview(principal,create).digest;
    const born=store.apply(principal,create,{key:'create-'+n,digest:approved,reviewId:'r-create-'+n});
    const edit={kind:'edit',id:born.id,expected:1,profile:{...actor,name:'Revised fixture librarian'}};
    approved=store.preview(principal,edit).digest;
    const saved=store.apply(principal,edit,{key:'edit-'+n,digest:approved,reviewId:'r-edit-'+n});
    const read=store.get(principal,born.id);
    elapsed.push(performance.now()-start);
    assert.equal(saved.revision,2);assert.equal(read.revision,2);
  }
} finally { store.close();rmSync(dir,{recursive:true,force:true}); }
elapsed.sort((a,b)=>a-b);
process.stdout.write(JSON.stringify({engine:process.version,samples:elapsed.length,characters:actor.instructions.length,
  p50Ms:+elapsed[9].toFixed(3),p95Ms:+elapsed[18].toFixed(3)})+'\n');
