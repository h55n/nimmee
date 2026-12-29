import assert from 'node:assert/strict';
import { executeMcpTool } from '../index.ts';
import { bytes, harness, scope } from './fixture.ts';
const properties=Object.fromEntries(Array.from({length:64},(_,i)=>['p'+i,{type:'integer',minimum:0,maximum:100}]));
const shape={type:'object',additionalProperties:false,properties,required:Object.keys(properties)};
const values=Object.fromEntries(Array.from({length:64},(_,i)=>['p'+i,i]));
const call=bytes({name:'lookup.read',arguments:values});
const response=bytes({content:[],structuredContent:values});
const h=harness();
h.selected={...h.selected!,inputSchema:bytes(shape),outputSchema:bytes(shape)};
h.onTransport(async()=>response);
const times:number[]=[];
for(let i=0;i<120;i++){
 const before=performance.now();
 const result=await executeMcpTool(scope,call,h.deps);
 times.push(performance.now()-before);
 assert.equal(result.status,'ok');
}
assert.equal(h.dispatches,120);
times.sort((a,b)=>a-b);
process.stdout.write(JSON.stringify({samples:times.length,fields:64,p95Milliseconds:times[Math.ceil(times.length*.95)-1]})+'\n');
