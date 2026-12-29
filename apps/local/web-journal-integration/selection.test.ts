import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRunSelection} from './selection.ts';

const scope={viewer:'viewer',workspace:'workspace',thread:'thread',revision:'1'};
const saved=JSON.stringify({scope,runId:'old'});
test('reconnect keeps newer acceptance and missing-run invalidation when writes fail',()=>{
  const selection=createRunSelection(()=>({getItem:()=>saved,setItem(){throw new Error('Storage full');}}));
  assert.equal(selection.recover(scope),'old');
  selection.select(scope,'new');
  assert.equal(selection.recover({...scope}),'new');
  selection.select(scope,null);
  assert.equal(selection.recover(scope),null);
});
test('scope switches fence both the active and previous selection',()=>{
  for(const field of Object.keys(scope)){
    const other={...scope,[field]:'changed'};
    let value=saved;
    const storage=()=>({getItem:()=>value,setItem(_key:string,data:string){value=data;}});
    const selection=createRunSelection(storage);
    assert.equal(selection.recover(other),null);
    selection.select(scope,'next');
    assert.equal(createRunSelection(storage).recover(scope),'next');
    assert.equal(selection.recover(other),null);
    assert.equal(selection.recover(scope),null);
    assert.equal(createRunSelection(storage).recover(scope),null);
  }
});
test('blocked storage and malformed hints cannot supply a selected run',()=>{
  const selection=createRunSelection(()=>{throw new Error('Unavailable');});
  assert.equal(selection.recover(scope),null);
  selection.select(scope,'accepted');
  assert.equal(selection.recover(scope),'accepted');
  for(const value of ['{',JSON.stringify({scope,runId:'a/b'}),JSON.stringify({scope,runId:'x'.repeat(129)})]){
    assert.equal(createRunSelection(()=>({getItem:()=>value,setItem(){}})).recover(scope),null);
  }
});

test('cold reload ignores a previous saved hint after write failure until a new selection persists',()=>{
  let value=saved,blocked=true;
  const navigation={state:{other:'keep',nimmeeStaleRun:false},replaceState(next:{other:string;nimmeeStaleRun:boolean}){this.state=next;}};
  const storage=()=>({getItem:()=>value,setItem(_key:string,data:string){
    if(blocked)throw Error('Storage unavailable');
    value=data;
  }});
  const open=()=>createRunSelection(storage,navigation);
  assert.equal(open().recover(scope),'old');
  open().select(scope,'new');
  assert.equal(value,saved);
  assert.deepEqual(navigation.state,{other:'keep',nimmeeStaleRun:true});
  assert.equal(open().recover(scope),null);
  blocked=false;
  open().select(scope,'latest');
  assert.equal(open().recover(scope),'latest');
  assert.deepEqual(navigation.state,{other:'keep',nimmeeStaleRun:false});
});
test('a cold workspace switch invalidates the former hint across cold reloads',()=>{
  let value=saved;
  const storage=()=>({getItem:()=>value,setItem(_key:string,data:string){value=data;}});
  assert.equal(createRunSelection(storage).recover({...scope,workspace:'other'}),null);
  assert.equal(createRunSelection(storage).recover(scope),null);
});
