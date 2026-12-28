import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseProfileHistory} from './view.ts';
const savedAt='2026-12-28T10:00:00.000Z',profile={name:'Fixture profile',job:'Synthetic task',instructions:'<literal>\nFlag evidence.',avatar:'leaf',color:'#aaca11',backdrop:'linen',notifications:'off'};
const current={revision:3,savedAt,profile},historical={revision:1,savedAt,profile};
test('profile renderer copies exact literal stored settings and rejects hidden review proof or inconsistent revision',()=>{
 const raw={status:'review',planRevision:5,current,historical},parsed=parseProfileHistory(raw);assert.equal(parsed.status,'review');if(parsed.status!=='review')return assert.fail();
 assert.equal(parsed.historical.profile.instructions,'<literal>\nFlag evidence.');assert.notEqual(parsed.historical.profile,profile);assert.ok(Object.isFrozen(parsed.historical.profile));
 for(const invalid of [{...raw,reviewId:'not-authority'},{...raw,digest:'not-proof'},{...raw,historical:{...historical,revision:3}}, {...raw,historical:{...historical,profile:{...profile,credential:'not-a-field'}}},
 {...raw,historical:{...historical,profile:{...profile,color:'#xxxxxx'}}},{...raw,historical:{...historical,savedAt:'bad'}},{status:'history',pageRevision:1,currentRevision:3,rows:[{revision:2,savedAt},{revision:1,savedAt}],hasNext:false},
 {status:'history',pageRevision:1,currentRevision:3,rows:[{revision:1,savedAt,id:'foreign'}],hasNext:false},{status:'restored',newRevision:1,fromRevision:2}])assert.throws(()=>parseProfileHistory(invalid));
 let called=0;const getter={...raw};Object.defineProperty(getter,'historical',{enumerable:true,get(){called++;return historical;}});assert.throws(()=>parseProfileHistory(getter));assert.equal(called,0);assert.deepEqual(parseProfileHistory({status:'not-approved'}),{status:'not-approved'});
});
