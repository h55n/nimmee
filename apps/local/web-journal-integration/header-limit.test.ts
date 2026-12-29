import assert from 'node:assert/strict';
import {request} from 'node:http';
import {test} from 'node:test';
import {createFixture,launchFixture} from './runner.ts';

function readAsset(port:number,count:number):Promise<number|undefined>{
  const headers=['Host',`127.0.0.1:${port}`,'Connection','close'];
  for(let i=2;i<count;i++)headers.push('X-Fixture-Pad',String(i));
  return new Promise((resolve,reject)=>{
    request({host:'127.0.0.1',port,headers,agent:false},response=>{
      response.on('error',reject);
      response.on('end',()=>resolve(response.statusCode));
      response.resume();
    }).on('error',reject).end();
  });
}

test('journal counts repeated field lines before serving assets and stays available after overflow',async t=>{
  const fixture=await launchFixture(createFixture());
  t.after(()=>fixture.close());
  for(const count of [24,25,48,24]){
    assert.equal(await readAsset(fixture.port,count),count>24?431:200,`${count} fields`);
  }
});
