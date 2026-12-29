import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseCachedPage} from './view.ts';
const item={sentAtMs:10,body:'match <literal>'};
const first={status:'page',query:'match',pageRevision:1,items:[item],hasNext:false};
test('renderer copies literal projected cache page and rejects hidden identities or mismatched query',()=>{
  const p=parseCachedPage(first);assert.equal(p.status,'page');if(p.status!=='page')return assert.fail();
  assert.equal(p.items[0].body,'match <literal>');assert.notEqual(p.items[0],item);assert.ok(Object.isFrozen(p.items));assert.ok(Object.isFrozen(p.items[0]));
  for(const raw of [{...first,nextCursor:{secret:'never'}},{...first,items:[{...item,messageId:'foreign'}]},{...first,items:[{...item,body:'Match'}]},
    {...first,items:[{...item,sentAtMs:-1}]},{...first,items:[item,{...item,sentAtMs:11}]},{...first,items:[item],hasNext:true},
    {...first,query:'é'.repeat(129)},{...first,pageRevision:0},{status:'unavailable',items:[item]}])assert.throws(()=>parseCachedPage(raw));
  let calls=0;const getter={...first};Object.defineProperty(getter,'items',{enumerable:true,get(){calls++;return [item];}});assert.throws(()=>parseCachedPage(getter));assert.equal(calls,0);
  assert.deepEqual(parseCachedPage({status:'changed'}),{status:'changed'});
});
