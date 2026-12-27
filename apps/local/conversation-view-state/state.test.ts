import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { ConversationViewState,type Broker } from './index.ts';
import type { Scope,Command,Operation,View } from './spec.ts';

const viewer:Scope={workspaceId:'fixture-workspace',viewerId:'fixture-viewer',authorizationRevision:'3',policyRevision:'9'};
const other:Scope={...viewer,viewerId:'another-fixture-viewer'};
const cross:Scope={...viewer,workspaceId:'separate-fixture-workspace'};
const conv='fixture-conversation';
const envelope={conversationId:conv,epoch:'1',visibilityRevision:'4'};
const read=(key:string,through:string,epoch='1',visibilityRevision='4'):Command=>
  ({...envelope,key,kind:'read',through,epoch,visibilityRevision});
const prefs=(key:string,expected:string,patch:{pinned?:boolean;muted?:boolean;hidden?:boolean;archived?:boolean}):Command=>
  ({...envelope,key,kind:'preferences',expected,patch});
const manual=(key:string,expected:string,unread:boolean):Command=>({...envelope,key,kind:'manual-unread',expected,unread});

function fixture(){
  const dir=mkdtempSync(join(tmpdir(),'nimmee-conversation-view-')),file=join(dir,'view.sqlite');
  const state={epoch:'1',visibility:'4',highest:'20',accessible:true,allowOperation:(_op:Operation)=>true,
    currentAuth:'3',currentPolicy:'9',recordable:(_view:View,_through:string)=>true};
  const recognized=(s:Scope)=>[viewer,other,cross].some(x=>x.workspaceId===s.workspaceId && x.viewerId===s.viewerId) &&
    s.authorizationRevision===state.currentAuth && s.policyRevision===state.currentPolicy;
  const broker:Broker={
    visible(s,conversationId,operation){
      if(!recognized(s) || conversationId!==conv || !state.accessible || !state.allowOperation(operation))return null;
      return {workspaceId:s.workspaceId,viewerId:s.viewerId,conversationId,epoch:state.epoch,
        visibilityRevision:state.visibility,highestVisible:state.highest};
    },
    recordable(s,v,p){return recognized(s) && state.recordable(v,p);},
  };
  const open=()=>new ConversationViewState(file,broker);
  let service=open();
  return {file,broker,state,get service(){return service;},reopen(){service.close();service=open();},
    cleanup(){service.close();rmSync(dir,{recursive:true,force:true});}};
}

function child(file:string, request:Command, mode:'normal'|'before-commit'|'after-commit'){
  const entry=new URL('./index.ts',import.meta.url).href,store=new URL('./store.ts',import.meta.url).href;
  const script=`
    import {ConversationViewState} from ${JSON.stringify(entry)};
    import {StateDatabase} from ${JSON.stringify(store)};
    const scope=${JSON.stringify(viewer)}, command=${JSON.stringify(request)}, mode=${JSON.stringify(mode)};
    const state=new ConversationViewState(process.argv[1],{
      visible(s,id){return s.workspaceId===scope.workspaceId && s.viewerId===scope.viewerId &&
        s.authorizationRevision===scope.authorizationRevision && s.policyRevision===scope.policyRevision ?
        {workspaceId:s.workspaceId,viewerId:s.viewerId,conversationId:id,epoch:'1',visibilityRevision:'4',highestVisible:'20'} : null;},
      recordable(){return true;},
    });
    if(mode==='before-commit'){
      const write=StateDatabase.prototype.run;
      StateDatabase.prototype.run=function(sql,...args){
        write.call(this,sql,...args);
        if(sql.startsWith('INSERT INTO receipt'))process.exit(67);
      }
    }
    process.stdin.once('data',()=>{
      let answer;
      try{answer=state.execute(scope,command);}
      catch(e){answer={error:e.message};}
      if(mode==='after-commit' && !answer.error)process.exit(68);
      process.stdout.write(JSON.stringify(answer),()=>process.exit(0));
    });
  `;
  return new Promise<{code:number|null;data:string;stderr:string}>((resolve,reject)=>{
    const p=spawn(process.execPath,['--input-type=module','-e',script,file],{stdio:['pipe','pipe','pipe'],timeout:10_000});
    let data='',stderr='';
    p.stdout.setEncoding('utf8').on('data',s=>{data+=s;});
    p.stderr.setEncoding('utf8').on('data',s=>{stderr+=s;});
    p.on('error',reject).on('close',code=>resolve({code,data,stderr}));
    p.stdin.on('error',reject);p.stdin.end('run');
  });
}

test('preferences remain private across viewers/workspaces and only update the selected flags',()=>{
  const f=fixture();
  try{
    assert.deepEqual(f.service.get(viewer,conv).preferences,{pinned:false,muted:false,hidden:false,archived:false});
    const changed=f.service.execute(viewer,prefs('same-key','0',{pinned:true,muted:true}));
    assert.deepEqual(changed,{outcome:{kind:'preferences',revision:'1'},replay:false});
    assert.deepEqual(f.service.execute(other,prefs('same-key','0',{archived:true})),
      {outcome:{kind:'preferences',revision:'1'},replay:false});
    assert.deepEqual(f.service.execute(cross,prefs('same-key','0',{hidden:true})),
      {outcome:{kind:'preferences',revision:'1'},replay:false});
    f.reopen();
    assert.deepEqual(f.service.get(viewer,conv).preferences,{pinned:true,muted:true,hidden:false,archived:false});
    assert.deepEqual(f.service.get(other,conv).preferences,{pinned:false,muted:false,hidden:false,archived:true});
    assert.deepEqual(f.service.get(cross,conv).preferences,{pinned:false,muted:false,hidden:true,archived:false});
    assert.throws(()=>f.service.get(viewer,'nonvisible-conversation'),/conversation_not_found/);
  }finally{f.cleanup();}
});

test('exact preference receipt replays before stale CAS and rejects changed logical request',()=>{
  const f=fixture();
  try{
    const first=prefs('first','0',{pinned:true});
    const saved=f.service.execute(viewer,first);
    f.service.execute(viewer,prefs('second','1',{hidden:true}));
    f.reopen();
    assert.deepEqual(f.service.execute(viewer,first),{...saved,replay:true});
    assert.throws(()=>f.service.execute(viewer,prefs('first','0',{pinned:false})),/key_reused/);
    assert.throws(()=>f.service.execute(viewer,prefs('different','0',{pinned:false})),/stale_revision/);
    assert.deepEqual(f.service.get(viewer,conv).preferences,{pinned:true,muted:false,hidden:true,archived:false});
  }finally{f.cleanup();}
});

test('exact max decimal ordinal survives restart and delayed receipts cannot regress it',()=>{
  const f=fixture();
  try{
    f.state.highest='999999999999999999';
    const near='999999999999999998',max='999999999999999999';
    assert.deepEqual(f.service.execute(viewer,read('near',near)).outcome,{kind:'read',through:near});
    assert.equal(f.service.get(viewer,conv).hasUnread,true);
    assert.deepEqual(f.service.execute(viewer,read('max',max)).outcome,{kind:'read',through:max});
    f.reopen();
    assert.deepEqual(f.service.execute(viewer,read('delayed','9007199254740993')).outcome,{kind:'read',through:max});
    assert.deepEqual(f.service.execute(viewer,read('near',near)),{outcome:{kind:'read',through:near},replay:true});
    assert.equal(f.service.get(viewer,conv).readThrough,max);
    assert.equal(f.service.get(viewer,conv).hasUnread,false);
  }finally{f.cleanup();}
});

test('manual unread is independently versioned and a delayed read cannot clear it',()=>{
  const f=fixture();
  try{
    f.service.execute(viewer,read('earlier','12'));
    f.service.execute(viewer,manual('mark-manual','0',true));
    assert.equal(f.service.get(viewer,conv).manualUnread,true);
    f.service.execute(viewer,read('later','20'));
    f.reopen();
    const now=f.service.get(viewer,conv);
    assert.equal(now.readThrough,'20');
    assert.equal(now.hasUnread,true);
    assert.equal(now.manualUnread,true);
    assert.equal(now.manualRevision,'1');
    assert.throws(()=>f.service.execute(viewer,manual('stale-clear','0',false)),/stale_revision/);
    assert.deepEqual(f.service.execute(viewer,manual('explicit-clear','1',false)).outcome,
      {kind:'manual-unread',revision:'2',unread:false});
    assert.equal(f.service.get(viewer,conv).hasUnread,false);
  }finally{f.cleanup();}
});

test('read proof and visible high-water are independent of client-supplied positions',()=>{
  const f=fixture();
  try{
    f.state.recordable=(_v,through)=>through!=='7';
    assert.throws(()=>f.service.execute(viewer,read('hidden','7')),/position_not_visible/);
    assert.throws(()=>f.service.execute(viewer,read('too-far','21')),/position_not_visible/);
    assert.equal(f.service.get(viewer,conv).readThrough,'0');
    f.service.execute(viewer,read('ok','19'));
    f.state.highest='18';
    assert.throws(()=>f.service.get(viewer,conv),/inconsistent_visibility/);
    assert.throws(()=>f.service.execute(viewer,read('ok','19')),/inconsistent_visibility/);
  }finally{f.cleanup();}
});

test('new epochs/view revisions have fresh markers and fence older writes even after reopen',()=>{
  const f=fixture();
  try{
    f.service.execute(viewer,prefs('display','0',{archived:true}));
    f.service.execute(viewer,read('old','20'));
    f.service.execute(viewer,manual('older-flag','0',true));
    f.state.visibility='5';
    const newView=f.service.get(viewer,conv);
    assert.equal(newView.readThrough,'0'); assert.equal(newView.manualUnread,false);
    assert.equal(newView.preferences.archived,true);
    assert.throws(()=>f.service.execute(viewer,read('old','20')),/stale_view/);
    f.service.execute(viewer,read('current','4','1','5'));
    f.state.visibility='4';
    assert.throws(()=>f.service.get(viewer,conv),/stale_view/);
    f.state.epoch='2';f.state.visibility='0';
    f.service.execute(viewer,read('new-epoch','7','2','0'));
    f.reopen();
    assert.equal(f.service.get(viewer,conv).readThrough,'7');
    f.state.epoch='1';f.state.visibility='999999999999999999';
    assert.throws(()=>f.service.execute(viewer,read('spoof-stale-epoch','20','1',f.state.visibility)),/stale_view/);
  }finally{f.cleanup();}
});

test('current authority and requested operation must be permitted before receipt replay',()=>{
  const f=fixture();
  try{
    const req=prefs('approved','0',{pinned:true});
    f.service.execute(viewer,req);
    f.state.allowOperation=op=>op!=='preferences';
    assert.throws(()=>f.service.execute(viewer,req),/conversation_not_found/);
    assert.equal(f.service.get(viewer,conv).preferences.pinned,true);
    f.state.allowOperation=()=>true;
    f.state.currentAuth='4';f.state.currentPolicy='10';
    assert.throws(()=>f.service.execute(viewer,req),/conversation_not_found/);
    assert.equal(f.service.execute({...viewer,authorizationRevision:'4',policyRevision:'10'},req).replay,true);
    f.state.accessible=false;
    assert.throws(()=>f.service.get({...viewer,authorizationRevision:'4',policyRevision:'10'},conv),/conversation_not_found/);
  }finally{f.cleanup();}
});

test('concurrent independent workers keep the greatest read marker and current manual unread',async()=>{
  const f=fixture();
  try{
    f.service.execute(viewer,manual('manual-during-race','0',true));
    const results=await Promise.all([child(f.file,read('low','8'),'normal'),child(f.file,read('high','19'),'normal')]);
    for(const r of results){assert.equal(r.code,0,r.stderr);assert.equal(JSON.parse(r.data).outcome?.kind,'read');}
    f.reopen();
    assert.equal(f.service.get(viewer,conv).readThrough,'19');
    assert.equal(f.service.get(viewer,conv).manualUnread,true);
    assert.equal(f.service.get(other,conv).readThrough,'0');
  }finally{f.cleanup();}
});

test('concurrent independent preference CAS edits give one winner and one stale revision',async()=>{
  const f=fixture();
  try{
    const results=await Promise.all([child(f.file,prefs('race-pin','0',{pinned:true}),'normal'),
      child(f.file,prefs('race-mute','0',{muted:true}),'normal')]);
    for(const r of results)assert.equal(r.code,0,r.stderr);
    const parsed=results.map(r=>JSON.parse(r.data));
    assert.equal(parsed.filter(r=>r.error==='stale_revision').length,1);
    assert.equal(parsed.filter(r=>r.outcome?.revision==='1').length,1);
    assert.equal(f.service.get(viewer,conv).preferencesRevision,'1');
  }finally{f.cleanup();}
});

test('read state and command receipt survive abrupt exits only if committed',async()=>{
  const f=fixture();
  try{
    const action=read('crash-read','8');
    const before=await child(f.file,action,'before-commit');
    assert.equal(before.code,67,before.stderr);
    f.reopen();assert.equal(f.service.get(viewer,conv).readThrough,'0');
    const after=await child(f.file,action,'after-commit');
    assert.equal(after.code,68,after.stderr);
    f.reopen();
    assert.deepEqual(f.service.execute(viewer,action),{outcome:{kind:'read',through:'8'},replay:true});
    assert.equal(f.service.get(viewer,conv).readThrough,'8');
  }finally{f.cleanup();}
});

test('local storage rejects a direct read or epoch mutation that would regress prior state',()=>{
  const f=fixture();
  try{
    f.service.execute(viewer,read('store-policy','8'));
    const db=new DatabaseSync(f.file);
    try{
      assert.throws(()=>db.exec('UPDATE marker SET through_no=0'),/regression/);
      assert.throws(()=>db.exec('UPDATE view_fence SET epoch=0'),/regression/);
      assert.throws(()=>db.exec('UPDATE view_fence SET visibility=0'),/regression/);
    }finally{db.close();}
    assert.equal(f.service.get(viewer,conv).readThrough,'8');
  }finally{f.cleanup();}
});

test('foreign marker and namesake SQLite specifications are refused without touching stored rows',()=>{
  const dir=mkdtempSync(join(tmpdir(),'nimmee-view-state-foreign-'));
  try{
    const broker:Broker={visible:()=>null,recordable:()=>false};
    for(const [name,app,v] of [['foreign',0,0],['namesake',0x4e564945,1]] as const){
      const file=join(dir,name+'.sqlite'),db=new DatabaseSync(file);
      db.exec(`PRAGMA application_id=${app}; PRAGMA user_version=${v};
        CREATE TABLE sqliteMetadata (note TEXT); INSERT INTO sqliteMetadata VALUES ('fixture-data');`);
      db.close();
      assert.throws(()=>new ConversationViewState(file,broker),/unrecognized_database/);
      const check=new DatabaseSync(file);
      try{
        assert.equal(check.prepare('SELECT note FROM sqliteMetadata').get()?.note,'fixture-data');
        assert.equal(check.prepare('PRAGMA application_id').get()?.application_id,app);
        assert.equal(check.prepare('PRAGMA user_version').get()?.user_version,v);
        assert.equal(check.prepare('PRAGMA journal_mode').get()?.journal_mode,'delete');
      }finally{check.close();}
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('reject ambiguous ordinals, unexpected capability inputs and unconstrained preferences',()=>{
  const f=fixture();
  try{
    for(const invalid of ['0003','-1','1.0','9999999999999999999','5\n'])
      assert.throws(()=>f.service.execute(viewer,read('invalid',invalid)),/invalid_ordinal/);
    assert.throws(()=>f.service.execute({...viewer,context:'unexpected'} as Scope,read('x','1')),/invalid_fields/);
    assert.throws(()=>f.service.execute(viewer,{...prefs('x','0',{}),patch:{send:true}}),/invalid_patch/);
    assert.throws(()=>f.service.execute(viewer,{...prefs('x','0',{}),patch:{pinned:'true'}}),/invalid_boolean/);
    assert.throws(()=>f.service.execute(viewer,{...read('x','1'),viewerId:'spoofed'}),/invalid_fields/);
    assert.equal(f.service.get(viewer,conv).readThrough,'0');
  }finally{f.cleanup();}
});

test('rejects broker results addressed to any different viewer or conversation',()=>{
  const f=fixture();
  try{
    f.service.execute(viewer,read('legitimate','8'));
    const falseBroker=new ConversationViewState(f.file,{
      recordable:()=>true,
      visible(s,id,op){
        const v=f.broker.visible(s,id,op);
        return v?{...v,viewerId:other.viewerId}:null;
      },
    });
    try{
      assert.throws(()=>falseBroker.get(viewer,conv),/conversation_not_found/);
      assert.throws(()=>falseBroker.execute(viewer,read('legitimate','8')),/conversation_not_found/);
    }finally{falseBroker.close();}
    assert.equal(f.service.get(viewer,conv).readThrough,'8');
  }finally{f.cleanup();}
});
