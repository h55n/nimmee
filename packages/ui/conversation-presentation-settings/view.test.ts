import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseSettings} from './view.ts';
const p={pinned:false,muted:false,hidden:false,archived:false};
const current={status:'current',epoch:'1',visibilityRevision:'4',preferences:p,preferencesRevision:'0',manualUnread:false,manualRevision:'0',hasUnread:false};
test('renderer copies exact flags and rejects private or inconsistent viewing state',()=>{
  const parsed=parseSettings(current);assert.equal(parsed.status,'current');if(parsed.status!=='current')return assert.fail();
  assert.deepEqual(parsed,current);assert.notEqual(parsed.preferences,p);assert.ok(Object.isFrozen(parsed));assert.ok(Object.isFrozen(parsed.preferences));
  for(const raw of [{...current,readThrough:'7'},{...current,conversationId:'foreign'},{...current,viewerId:'foreign'},{...current,manualUnread:true},{...current,epoch:'01'},
    {...current,preferences:{...p,pinned:'true'}},{...current,preferences:{...p,other:true}},{status:'unavailable',preferences:p}])assert.throws(()=>parseSettings(raw));
  let called=0;const getter={...current};Object.defineProperty(getter,'preferences',{enumerable:true,get(){called++;return p;}});assert.throws(()=>parseSettings(getter));assert.equal(called,0);
  assert.deepEqual(parseSettings({status:'unavailable'}),{status:'unavailable'});
});
