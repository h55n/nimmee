import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeCandidateReview} from './model.ts';
function inventory(){return {kind:'inventory',version:'unverified',connection:'untested',providers:[{provider:'codex',state:'candidate-found',attempts:[{root:0,source:'documented',state:'candidate'},{root:1,source:'documented',state:'missing'}]},{provider:'gemini',state:'indeterminate',attempts:[{root:1,source:'custom',state:'unsafe-file'}]}]};}
test('portable projection validates detached provider metadata and rejects contradictory or private fields',()=>{
  const value=inventory();const decoded=decodeCandidateReview(value);assert.deepEqual(decoded,value);
  value.providers[0].attempts[0].state='missing';value.providers.push({provider:'unexpected',state:'no-candidate',attempts:[]});assert.deepEqual(decoded,inventory());
  assert.deepEqual(decodeCandidateReview({kind:'denied'}),{kind:'denied'});assert.deepEqual(decodeCandidateReview({kind:'unsupported-host'}),{kind:'unsupported-host'});assert.deepEqual(decodeCandidateReview({kind:'unavailable'}),{kind:'unavailable'});
  const entry=inventory().providers[0],both=inventory().providers;
  const invalid=[{...inventory(),host:'not-for-renderer'},{kind:'denied',reason:'private'},{...inventory(),version:'installed'},{...inventory(),connection:'ready'},{...inventory(),providers:[]},{...inventory(),providers:[entry,entry]},{...inventory(),providers:[{...entry,provider:'unknown'}]},{...inventory(),providers:[{...entry,state:'no-candidate'}]},{...inventory(),providers:[{...entry,attempts:[{...entry.attempts[0],path:'/not-for-renderer'}]}]},{...inventory(),providers:[{...entry,attempts:[{...entry.attempts[0],root:1}]}]},{...inventory(),providers:[{...entry,attempts:[{...entry.attempts[0],root:'0'}]}]},{...inventory(),providers:[{...entry,attempts:[{...entry.attempts[0],source:'custom'},entry.attempts[1]]}]},{...inventory(),providers:[entry,{...both[1],attempts:[{root:2,source:'custom',state:'unsafe-file'}]}]},{...inventory(),providers:[{...entry,attempts:new Array(1)}]}];
  for(const value of invalid)assert.equal(decodeCandidateReview(value),undefined);
  let getterReads=0;assert.equal(decodeCandidateReview({...inventory(),get providers(){getterReads++;return both;}}),undefined);assert.equal(getterReads,0);
});
