import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseBackupReview} from './view.ts';
const object={name:'notes/a.txt',kind:'note',bytes:3,status:'conflict'},base={status:'verified',viewKey:'00000000-0000-4000-8000-000000000001',objects:[object],counts:{add:0,identical:0,conflict:1},totalBytes:3};
test('backup renderer copies strict inert verified metadata; rejects paths, hidden identity and incorrect totals',()=>{
 const v=parseBackupReview(base);assert.equal(v.status,'verified');if(v.status!=='verified')return assert.fail();assert.deepEqual(v,base);assert.notEqual(v.objects[0],object);assert.ok(Object.isFrozen(v.objects));assert.ok(Object.isFrozen(v.objects[0]));
 for(const invalid of [{...base,reviewDigest:'not-authority'},{...base,totalBytes:2},{...base,counts:{add:1,identical:0,conflict:0}},{...base,objects:[{...object,name:'notes/../private'}]},{...base,objects:[{...object,name:'/notes/absolute'}]},
 {...base,objects:[{...object,name:'notes/CON.txt'}]},{...base,objects:[{...object,id:'foreign'}]},{...base,objects:[{...object,kind:'credentials'}]},
 {...base,objects:[object,{...object,name:'notes/A.txt'}],counts:{add:0,identical:0,conflict:2},totalBytes:6},
 {...base,objects:[{...object,name:'notes/a'},{...object,name:'notes/a/b'}],counts:{add:0,identical:0,conflict:2},totalBytes:6},{status:'unavailable',objects:[object]}])assert.throws(()=>parseBackupReview(invalid));
 let called=0;const getter={...base};Object.defineProperty(getter,'objects',{enumerable:true,get(){called++;return [object];}});assert.throws(()=>parseBackupReview(getter));assert.equal(called,0);assert.deepEqual(parseBackupReview({status:'cancelled'}),{status:'cancelled'});
});
