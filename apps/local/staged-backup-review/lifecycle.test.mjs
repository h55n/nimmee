import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {startPreview} from './preview.mjs';
for(const operation of ['verify','recheck'])test('admitted '+operation+' response disconnect closes its exact native stream',async t=>{
 const lifecycle=await startPreview();let controller;
 t.after(async()=>{controller?.abort();await lifecycle.close();});
 const document=await fetch(lifecycle.url);assert.equal(document.status,200);
 const html=await document.text(),fixtureToken=/<meta name="fixture-token" content="([^"]+)">/.exec(html)?.[1];assert.ok(fixtureToken);
 const localOrigin=new URL(lifecycle.url).origin,headers={origin:localOrigin,'content-type':'application/json','x-fixture-token':fixtureToken};
 const post=(path,body,signal)=>fetch(localOrigin+path,{method:'POST',headers,body:JSON.stringify(body),signal});
 let viewKey;
 if(operation==='recheck'){
  const initial=await post('/verify',{operationKey:randomUUID()});const verified=await initial.json();
  assert.equal(initial.status,200);assert.equal(verified.status,'verified');viewKey=verified.viewKey;
 }
 const before=lifecycle.inventoryEvidence(),counts=lifecycle.counts(),held=lifecycle.armHold();controller=new AbortController();
 const key=randomUUID(),payload=operation==='verify'?{operationKey:key}:{viewKey,operationKey:key};
 const pending=post('/'+operation,payload,controller.signal).then(response=>({response}),error=>({error}));
 let timer;
 try{await Promise.race([held,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('HTTP disk stream did not reach hold')),3000);})]);}
 finally{clearTimeout(timer);}
 assert.equal(lifecycle.counts().streamsOpened,counts.streamsOpened+1);
 assert.equal(lifecycle.counts().yieldedBytes,counts.yieldedBytes+7);
 controller.abort();const ended=await pending;assert.equal(ended.error?.name,'AbortError');assert.equal(ended.response,undefined);
 const until=performance.now()+3000;
 while(lifecycle.counts().streamsClosed!==counts.streamsClosed+1&&performance.now()<until)await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal(lifecycle.counts().streamsClosed,counts.streamsClosed+1,'Admitted response disconnect must cooperatively close its exact native stream');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(lifecycle.counts().cancels,counts.cancels);assert.deepEqual(lifecycle.inventoryEvidence(),before);
 const repeated=await post('/verify',{operationKey:key});assert.equal(repeated.status,200);assert.deepEqual(await repeated.json(),{status:'unavailable'});
 const fresh=await post('/verify',{operationKey:randomUUID()});assert.equal(fresh.status,200);assert.equal((await fresh.json()).status,'verified');
 assert.equal(lifecycle.counts().streamsOpened,lifecycle.counts().streamsClosed);assert.deepEqual(lifecycle.inventoryEvidence(),before);
});
