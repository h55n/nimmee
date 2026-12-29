import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openConnectorAccountMetadata } from '../index.ts';
import { account,choose,harness,refresh,scope,snapshot } from './fixture.ts';
if(process.platform!=='linux')process.stdout.write(JSON.stringify({kind:'unsupported-host'})+'\n');
else{
 const dir=mkdtempSync(join(tmpdir(),'nimmee-account-bench-'));
 try{
  const h=harness();h.reply={status:'current',snapshot:snapshot(1,Array.from({length:64},(_,i)=>account('id'+i)))};
  const store=openConnectorAccountMetadata(join(dir,'account.sqlite'),'create-new',h.deps);
  try{
   assert.equal(store.refresh(scope,refresh()).status,'refreshed');
   const reads:number[]=[],writes:number[]=[];
   for(let i=0;i<120;i++){
    let start=performance.now();
    const view=store.display(scope);reads.push(performance.now()-start);
    assert.equal(view.status,'snapshot');if(view.status==='snapshot')assert.equal(view.accounts.length,64);
    start=performance.now();
    assert.equal(store.select(scope,choose('id'+i%64,i+1,'choice'+i)).status,'selected');
    writes.push(performance.now()-start);
   }
   reads.sort((a,b)=>a-b);writes.sort((a,b)=>a-b);
   process.stdout.write(JSON.stringify({samples:120,accounts:64,displayP95Milliseconds:reads[113],selectP95Milliseconds:writes[113]})+'\n');
  }finally{store.close();}
 }finally{rmSync(dir,{recursive:true,force:true});}
}
