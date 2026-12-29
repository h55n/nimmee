import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseUploadResult} from './view.ts';
import type {UploadReview} from '../../../apps/local/selected-file-intake/index.ts';
const review:UploadReview={requestKey:'synthetic',length:5,digest:'a'.repeat(64),contentType:'text/plain'};
test('upload renderer accepts only exact reviewed ready metadata and opaque known outcomes',()=>{
 const ready={status:'ready',length:5,digest:'a'.repeat(64),contentType:'text/plain'};assert.deepEqual(parseUploadResult(ready,review),ready);assert.ok(Object.isFrozen(parseUploadResult(ready,review)));
 for(const raw of [{...ready,length:4},{...ready,digest:'b'.repeat(64)},{...ready,contentType:'application/json'},{...ready,id:'foreign'},{...ready,requestKey:'foreign'},{status:'unknown',bytes:'hidden'},{status:'ready'}])assert.throws(()=>parseUploadResult(raw,review));
 let called=0;const getter={...ready};Object.defineProperty(getter,'digest',{enumerable:true,get(){called++;return ready.digest;}});assert.throws(()=>parseUploadResult(getter,review));assert.equal(called,0);assert.deepEqual(parseUploadResult({status:'unknown'},review),{status:'unknown'});
});
