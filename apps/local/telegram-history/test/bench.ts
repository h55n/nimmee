import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openTelegramHistoryCache } from '../index.ts';
import { NOW,harness,scope,message } from './fixture.ts';
if(process.platform!=='linux')process.stdout.write(JSON.stringify({kind:'unsupported-host'})+'\n');
else{
 const dir=mkdtempSync(join(tmpdir(),'nimmee-history-bench-'));
 try{
   const cache=openTelegramHistoryCache(join(dir,'history.sqlite'),'create-new',harness().deps);
   try{
     for(let i=0;i<64;i++)assert.equal(cache.ingest(scope,message('msg'+i,{sentAtMs:NOW-i-100,body:'synthetic '+i+'x'.repeat(1024)})).status,'stored');
     const reads:number[]=[],writes:number[]=[];
     for(let i=0;i<120;i++){
       let start=performance.now();
       const result=cache.search(scope,{query:'synthetic',limit:32});
       reads.push(performance.now()-start);
       assert.equal(result.status,'page');if(result.status==='page')assert.equal(result.items.length,32);
       start=performance.now();
       assert.equal(cache.ingest(scope,message('msg0',{sentAtMs:NOW-100,sourceRevision:i+2,body:'synthetic '+i+'x'.repeat(1024)})).status,'stored');
       writes.push(performance.now()-start);
     }
     reads.sort((a,b)=>a-b);writes.sort((a,b)=>a-b);
     process.stdout.write(JSON.stringify({samples:120,visibleMessages:64,itemsPerPage:32,readP95Milliseconds:reads[113],writeP95Milliseconds:writes[113]})+'\n');
   }finally{cache.close();}
 }finally{rmSync(dir,{recursive:true,force:true});}
}
