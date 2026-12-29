import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMailDraftStore } from '../index.ts';
import { owner, create, content } from './fixture.ts';
if(process.platform!=='linux')process.stdout.write(JSON.stringify({kind:'unsupported-host'})+'\n');
else {
 const dir=mkdtempSync(join(tmpdir(),'nimmee-draft-bench-'));
 try{
   const store=openMailDraftStore(join(dir,'draft.sqlite'),'create-new');
   try{
     assert.equal(store.control.syncFence({...owner,state:'active'}).status,'updated');
     assert.equal(store.drafts.create(owner,create).status,'saved');
     const times:number[]=[];
     for(let i=0;i<160;i++){
       const before=performance.now();
       const result=store.drafts.edit(owner,{id:'draft1',key:'sample'+i,expectedRevision:i+1,content:{...content,body:'x'.repeat(4096)+i}});
       times.push(performance.now()-before);
       assert.equal(result.status,'saved');
     }
     times.sort((a,b)=>a-b);
     process.stdout.write(JSON.stringify({samples:times.length,p95Milliseconds:times[Math.ceil(times.length*.95)-1],journal:'wal-full',bodyBytes:4096})+'\n');
   }finally{store.close();}
 }finally{rmSync(dir,{recursive:true,force:true});}
}
