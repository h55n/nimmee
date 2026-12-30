import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseAccountView} from './view.ts';
const a={id:'a',label:'<Literal account>',accountRevision:1,statusRevision:1,status:'connected'};
const snapshot={status:'snapshot',localRevision:1,brokerRevision:1,accounts:[a],choice:{state:'single-available',accountId:'a'}};
test('account renderer copies literal bounded broker fields and rejects competing invalid states',()=>{
  const copy=parseAccountView(snapshot);assert.equal(copy.status,'snapshot');if(copy.status!=='snapshot')return assert.fail();
  assert.equal(copy.accounts[0].label,'<Literal account>');assert.notEqual(copy.accounts[0],a);assert.ok(Object.isFrozen(copy.accounts));assert.ok(Object.isFrozen(copy.accounts[0]));
  for(const raw of [{...snapshot,accounts:[a,a]},{...snapshot,accounts:[{...a,status:'unsupported'}]}, {...snapshot,accounts:[{...a,label:'bad\nlabel'}]},
    {...snapshot,accounts:[{...a,credential:'not-allowed'}]}, {...snapshot,choice:{state:'selected',accountId:'other',accountRevision:1,statusRevision:1}},
    {...snapshot,choice:{state:'selected',accountId:'a',accountRevision:2,statusRevision:1}}, {...snapshot,choice:{state:'requires-choice'}},
    {...snapshot,choice:{state:'none-connected'}},{status:'denied',accounts:[a]}, {status:'refresh-required',localRevision:0,brokerRevision:0}])assert.throws(()=>parseAccountView(raw));
  let accessed=0;const malicious={...snapshot};Object.defineProperty(malicious,'choice',{enumerable:true,get(){accessed++;return snapshot.choice;}});
  assert.throws(()=>parseAccountView(malicious));assert.equal(accessed,0);
  assert.deepEqual(parseAccountView({status:'refresh-required',localRevision:0,brokerRevision:1}),{status:'refresh-required',localRevision:0,brokerRevision:1});
  assert.deepEqual(parseAccountView({status:'denied'}),{status:'denied'});
});

test('account snapshot decoder rejects sparse or active arrays and preserves exact label boundaries',()=>{
  const sparse=Array<unknown>(1);assert.throws(()=>parseAccountView({...snapshot,accounts:sparse}));
  let reads=0;const active=Array<unknown>(1);Object.defineProperty(active,'0',{enumerable:true,get(){reads++;return a;}});
  assert.throws(()=>parseAccountView({...snapshot,accounts:active}));assert.equal(reads,0);
  const augmented=[a];Object.defineProperty(augmented,'extra',{value:true,enumerable:true});assert.throws(()=>parseAccountView({...snapshot,accounts:augmented}));
  const exact='é'.repeat(64);const valid=parseAccountView({...snapshot,accounts:[{...a,label:exact}]});assert.equal(valid.status,'snapshot');if(valid.status!=='snapshot')return assert.fail();assert.equal(valid.accounts[0].label,exact);
  for(const label of ['é'.repeat(65),'x\u202ey','x\u2066y','x\ud800','x\u0085y'])assert.throws(()=>parseAccountView({...snapshot,accounts:[{...a,label}]}));
  for(const id of ['a\n','a\u2028','a b','a'.repeat(97)])assert.throws(()=>parseAccountView({...snapshot,accounts:[{...a,id}],choice:{state:'single-available',accountId:id}}));
});
