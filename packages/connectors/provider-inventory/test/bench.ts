import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectProviders, PROVIDERS } from '../index.ts';
if (process.platform !== 'linux') {
  process.stdout.write(JSON.stringify({kind:'unsupported-host'})+'\n');
} else {
  const dir=mkdtempSync(join(tmpdir(),'nimmee-provider-bench-'));
  try {
    const roots=Array.from({length:8},(_,i)=>join(dir,String(i)));
    for (const root of roots) mkdirSync(root);
    const times=[];
    for (let i=0;i<120;i++) {
      const start=performance.now();
      const result=inspectProviders({host:'test-host',consent:true,roots},{providers:PROVIDERS});
      times.push(performance.now()-start);
      assert.equal(result.kind,'inventory');
      if (result.kind==='inventory') assert.equal(result.providers.flatMap(p=>p.attempts).length,40);
    }
    times.sort((a,b)=>a-b);
    process.stdout.write(JSON.stringify({samples:times.length,attemptsPerSample:40,p95Milliseconds:times[Math.ceil(times.length*.95)-1]})+'\n');
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
