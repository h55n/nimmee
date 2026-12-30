import assert from 'node:assert/strict';
import {test} from 'node:test';
import {rmSync} from 'node:fs';
import {dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {syntheticReadFixture} from './fixture-data.ts';
import {createVisiblePrefixReader,type VisiblePrefixSelection,type VisiblePrefixWitness} from './visible-prefix.ts';

function fixture(){
  const f=syntheticReadFixture();
  const {scope,conversationId,epoch,visibilityRevision,displayRevision,through,messages}=f.selected;
  const selected:VisiblePrefixSelection={context:{scope,conversationId,epoch,visibilityRevision,displayRevision,displayId:'private-display-identity',highestVisible:f.state.highestVisible},through,messages:[{...messages[0]},{...messages[1],text:messages[0].text}]};
  let proof:unknown={...selected,complete:true} satisfies VisiblePrefixWitness;
  const observe=()=>proof;
  function tables(){const db=new DatabaseSync(f.file,{readOnly:true});try{return ['marker','receipt','view_fence','viewer_pref'].map(t=>{const stmt=db.prepare(`SELECT * FROM ${t} ORDER BY rowid`);stmt.setReadBigInts(true);return stmt.all();});}finally{db.close();}}
  return {f,selected,observe,tables,setProof(value:unknown){proof=value;},reader(){return createVisiblePrefixReader(f.service,selected,observe);},close(){f.close();rmSync(dirname(f.file),{recursive:true,force:true});}};
}
test('complete trusted sparse prefix projects actual SQLite read state without identifiers or any read-side table writes',()=>{
  const x=fixture();try{
    const {f,selected}=x,reader=x.reader(),initial=x.tables();
    assert.deepEqual(reader.refresh(),{kind:'view',messages:selected.messages.map(m=>({text:m.text,read:false})),displayedRead:false,manualUnread:false,hasUnread:true});
    assert.deepEqual(Object.keys(reader),['refresh']);assert.deepEqual(x.tables(),initial);
    const base={conversationId:f.selected.conversationId,epoch:f.selected.epoch,visibilityRevision:f.selected.visibilityRevision};
    f.state.selection={...f.selected,through:selected.messages[0].position,messages:[selected.messages[0]]};
    f.service.execute(f.scope,{...base,kind:'read',key:'synthetic-read-first',through:selected.messages[0].position});
    f.service.execute(f.scope,{...base,kind:'manual-unread',key:'synthetic-manual',expected:'0',unread:true});
    const afterSeed=x.tables(),reply=reader.refresh();
    assert.deepEqual(reply,{kind:'view',messages:[{text:selected.messages[0].text,read:true},{text:selected.messages[1].text,read:false}],displayedRead:false,manualUnread:true,hasUnread:true});
    assert.equal(f.hasPrivate(JSON.stringify(reply)),false);assert.deepEqual(x.tables(),afterSeed);
    f.reopen();assert.deepEqual(x.reader().refresh(),reply);assert.deepEqual(x.tables(),afterSeed);
    const other={...selected,context:{...selected.context,scope:f.other}};
    assert.deepEqual(createVisiblePrefixReader(f.service,other,x.observe).refresh(),{kind:'denied'});assert.deepEqual(x.tables(),afterSeed);
  }finally{x.close();}
});
test('absence of complete source, omitted rows, changed literal text and wrong binding refuse the projection',()=>{
  const x=fixture();try{
    const {f,selected}=x,reader=x.reader(),before=x.tables();
    let reads=0;const native={get(...args:Parameters<typeof f.service.get>){reads++;return f.service.get(...args);}};
    assert.deepEqual(createVisiblePrefixReader(native,selected).refresh(),{kind:'unavailable'});
    assert.deepEqual(createVisiblePrefixReader(native,selected,()=>null).refresh(),{kind:'denied'});assert.equal(reads,0);
    const proof={...selected,complete:true},context=selected.context;
    for(const value of [null,{...proof,complete:false},{...proof,messages:[selected.messages[1]]},{...proof,messages:[...selected.messages].reverse()},{...proof,messages:[{...selected.messages[0],text:'changed'},selected.messages[1]]},...([['scope',{...context.scope,viewerId:'foreign'}],['scope',{...context.scope,workspaceId:'foreign'}],['scope',{...context.scope,authorizationRevision:'4'}],['scope',{...context.scope,policyRevision:'10'}],['conversationId','foreign'],['epoch','2'],['visibilityRevision','5'],['displayRevision','changed'],['displayId','changed'],['highestVisible','9007199254741001']] as const).map(([key,value])=>({...proof,context:{...context,[key]:value}}))]){
      x.setProof(value);assert.deepEqual(reader.refresh(),{kind:'denied'});
    }
    assert.deepEqual(x.tables(),before);
  }finally{x.close();}
});
test('both witness checks are necessary and failures conceal all text, including revoked native scope and inconsistent high-water',()=>{
  const x=fixture();try{
    const {f,selected}=x,proof={...selected,complete:true},before=x.tables();let calls=0;
    for(const after of [null,{...proof,messages:[{...selected.messages[0],text:'changed'},selected.messages[1]]},{...proof,context:{...selected.context,highestVisible:'9007199254741001'}}]){
      calls=0;const reader=createVisiblePrefixReader(f.service,selected,()=>++calls===1?proof:after);
      assert.deepEqual(reader.refresh(),{kind:'denied'});assert.equal(calls,2);
    }
    calls=0;assert.deepEqual(createVisiblePrefixReader(f.service,selected,()=>{if(++calls===2)throw new Error('synthetic revoked');return proof;}).refresh(),{kind:'unavailable'});
    f.state.visible=false;assert.deepEqual(x.reader().refresh(),{kind:'unavailable'});f.state.visible=true;
    f.state.epoch='2';assert.deepEqual(x.reader().refresh(),{kind:'denied'});f.state.epoch=selected.context.epoch;
    f.state.visibilityRevision='5';assert.deepEqual(x.reader().refresh(),{kind:'denied'});f.state.visibilityRevision=selected.context.visibilityRevision;
    assert.deepEqual(x.tables(),before);
    const base={conversationId:f.selected.conversationId,epoch:f.selected.epoch,visibilityRevision:f.selected.visibilityRevision};
    f.service.execute(f.scope,{...base,kind:'read',key:'synthetic-read-through',through:f.selected.through});
    const after=x.tables();f.state.highestVisible=selected.through;
    assert.deepEqual(x.reader().refresh(),{kind:'denied'});assert.deepEqual(x.tables(),after);
  }finally{x.close();}
});
test('exact descriptors, bounded arrays, canonical ordinals and literal text validation avoid getters and proxy traps',()=>{
  const x=fixture();try{
    const {f,selected}=x,before=x.tables();let invoked=0;
    const trap=new Proxy(selected,{ownKeys(){invoked++;return [];},get(){invoked++;return undefined;}});
    const messages=selected.messages;
    const invalid=[trap,{...selected,get context(){invoked++;return selected.context;}},{...selected,context:new Proxy(selected.context,{get(){invoked++;return undefined;}})},{...selected,messages:new Proxy(messages,{get(){invoked++;return undefined;}})},{...selected,messages:[{get position(){invoked++;return messages[0].position;},text:'a'},messages[1]]},{...selected,messages:new Array(2)},{...selected,messages:[]},{...selected,messages:Array.from({length:17},(_,i)=>({position:String(i+1),text:'a'})),through:'17'},{...selected,messages:[messages[0],messages[0]]},{...selected,messages:[{position:'01',text:'a'},messages[1]]},{...selected,messages:[{position:'0',text:'a'},messages[1]]},{...selected,messages:[{...messages[0],text:'\ud800'},messages[1]]},{...selected,messages:[{...messages[0],text:'é'.repeat(513)},messages[1]]},{...selected,through:'9007199254740996'},{...selected,context:{...selected.context,highestVisible:'1'}},{...selected,extra:true}];
    for(const value of invalid){const reader=createVisiblePrefixReader(f.service,value,()=>{invoked++;return x.observe();});assert.deepEqual(reader.refresh(),{kind:'denied'});}
    x.setProof(new Proxy({...selected,complete:true},{ownKeys(){invoked++;return [];}}));assert.deepEqual(x.reader().refresh(),{kind:'denied'});
    x.setProof({...selected,get complete(){invoked++;return true;}});assert.deepEqual(x.reader().refresh(),{kind:'denied'});
    assert.equal(invoked,0);assert.deepEqual(x.tables(),before);
  }finally{x.close();}
});
