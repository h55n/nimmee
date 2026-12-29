import assert from 'node:assert/strict';
import { renderPlainMailView } from '../index.ts';
import { encoded,harness,part,record,scope } from './fixture.ts';
const body='x'.repeat(61440);
const payload=encoded(body);
const h=harness(record(part(payload,'base64')));
const times:number[]=[];
for(let i=0;i<100;i++){
 const start=performance.now(),view=renderPlainMailView(scope,h.source);
 times.push(performance.now()-start);
 assert.equal(view.status,'view');if(view.status==='view')assert.equal(view.body.text,body);
}
times.sort((a,b)=>a-b);
process.stdout.write(JSON.stringify({samples:times.length,decodedBytes:61440,transferBytes:payload.byteLength,p95Milliseconds:times[94]})+'\n');
