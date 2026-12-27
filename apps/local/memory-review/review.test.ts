import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync,readFileSync,rmSync,statSync,writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { MemoryReview,type Broker,type Preview } from './index.ts';
import type { Command,Scope,Source } from './spec.ts';

const owner:Scope={workspaceId:'fixture-workspace',agentId:'fixture-agent',ownerId:'fixture-owner',
  authorizationRevision:'3',policyRevision:'6',audience:'private'};
const noteId='fixture-note';
const initial='Disposable fixture fact वाक्य.\n';
const corrected='Corrected fixture fact प्रश्न.\n';
const initialFlags={recall:true,maintenance:false,tools:false,logging:false};
const req=(action:Command['action'],key:string,expected:number|null=null):Command=>({noteId,action,key,expected});

async function fixture(){
  const dir=mkdtempSync(join(tmpdir(),'nimmee-memory-review-fixture-')),file=join(dir,'review.sqlite'),note=join(dir,'fixture.md');
  writeFileSync(note,initial);
  const handle=await open(note,'r'),approved=new Map<string,string>();
  const state={sourceId:'fixture-source',generation:'1',borrowCount:0,allowed:true,available:true,
    auth:'3',policy:'6',onBorrow:(_kind:'review'|'recall')=>{},fault:false};
  const allow=(s:Scope,_op:string,id:string|null)=>s.workspaceId===owner.workspaceId && s.agentId===owner.agentId &&
    s.ownerId===owner.ownerId && s.authorizationRevision===state.auth && s.policyRevision===state.policy &&
    (id===null || id===noteId) && state.allowed;
  const identity=(s:Scope):Source=>({
    workspaceId:s.workspaceId,agentId:s.agentId,ownerId:s.ownerId,authorizationRevision:s.authorizationRevision,
    policyRevision:s.policyRevision,noteId,sourceId:state.sourceId,generation:state.generation,
  });
  const broker:Broker={
    allow,
    currentSource(s,n,op){return allow(s,op,n) && state.available?identity(s):null;},
    async borrow(s,_id,op){
      state.borrowCount++;
      if(state.fault)throw new Error('fixture backend private native path /not-returned');
      const prior=identity(s);
      state.onBorrow(op);
      return {source:prior,handle};
    },
    confirms(_s,_id,reviewId,digest){return approved.get(reviewId)===digest;},
  };
  let service=new MemoryReview(file,broker);
  const f={file,note,handle,state,broker,get service(){return service;},
    proof(p:Preview,id:string){approved.set(id,p.reviewDigest);return {id,digest:p.reviewDigest};},
    async stage(){return service.apply(owner,req('stage','stage'));},
    async current(c:Command,id='fixture-review-'+c.key){
      return service.apply(owner,c,f.proof(await service.preview(owner,c),id));
    },
    reopen(){service.close();service=new MemoryReview(file,broker);},
    async cleanup(){service.close();await handle.close();rmSync(dir,{recursive:true,force:true});}};
  return f;
}

function counts(file:string):number[]{
  const db=new DatabaseSync(file);
  try{
    return [Number(db.prepare('SELECT count(*) AS n FROM note_head').get()?.n),
      Number(db.prepare('SELECT count(*) AS n FROM note_revision').get()?.n),
      Number(db.prepare('SELECT count(*) AS n FROM receipt').get()?.n)];
  }finally{db.close();}
}

function child(file:string,note:string,c:Command,review:{id:string;digest:string}|null,mode:'normal'|'precommit'|'postcommit'){
  const entry=new URL('./index.ts',import.meta.url).href,storage=new URL('./store.ts',import.meta.url).href;
  const script=`
    import {open} from 'node:fs/promises';
    import {MemoryReview} from ${JSON.stringify(entry)};
    import {ReviewDatabase} from ${JSON.stringify(storage)};
    const actor=${JSON.stringify(owner)}, noteId=${JSON.stringify(noteId)}, command=${JSON.stringify(c)}, proof=${JSON.stringify(review)}, mode=${JSON.stringify(mode)};
    const handle=await open(process.argv[2],'r');
    const source={workspaceId:actor.workspaceId,agentId:actor.agentId,ownerId:actor.ownerId,
      authorizationRevision:actor.authorizationRevision,policyRevision:actor.policyRevision,noteId,sourceId:'fixture-source',generation:'1'};
    const registry=new MemoryReview(process.argv[1],{allow:()=>true,currentSource:()=>source,
      borrow:async()=>({source,handle}),confirms:(_a,_b,id,digest)=>!!proof && id===proof.id && digest===proof.digest});
    if(mode==='precommit'){
      const run=ReviewDatabase.prototype.run;
      ReviewDatabase.prototype.run=function(sql,...args){
        run.call(this,sql,...args);
        if(sql.startsWith('INSERT INTO receipt'))process.exit(67);
      }
    }
    process.stdin.once('data',async()=>{
      let result;
      try{result=await registry.apply(actor,command,proof??undefined);}catch(e){result={error:e.message};}
      if(mode==='postcommit'&&!result.error)process.exit(68);
      process.stdout.write(JSON.stringify(result),()=>process.exit(0));
    });
  `;
  return new Promise<{code:number|null;data:string;stderr:string}>((resolve,reject)=>{
    const p=spawn(process.execPath,['--input-type=module','-e',script,file,note],
      {stdio:['pipe','pipe','pipe'],timeout:10_000});
    let data='',stderr='';
    p.stdout.setEncoding('utf8').on('data',r=>{data+=r;});p.stderr.setEncoding('utf8').on('data',r=>{stderr+=r;});
    p.on('error',reject).on('close',code=>resolve({code,data,stderr}));p.stdin.on('error',reject);p.stdin.end('go');
  });
}

test('candidate is never recalled, exact reviewed file produces only a reference and no plaintext ledger',async()=>{
  const f=await fixture();
  try{
    const mtime=statSync(f.note).mtimeMs;
    assert.deepEqual(f.service.getControls(owner).controls,{recall:false,maintenance:false,tools:false,logging:false});
    await f.stage();
    assert.equal(f.service.inspect(owner,noteId)?.status,'candidate');
    const seen=f.state.borrowCount;
    assert.equal(await f.service.recall(owner,noteId),null);
    f.service.setControls(owner,0,initialFlags);
    assert.equal(await f.service.recall(owner,noteId),null);
    assert.equal(f.state.borrowCount,seen);
    const promotion=req('promote','promote',1),p=await f.service.preview(owner,promotion);
    assert.ok(!JSON.stringify(p).includes(initial.trim()));
    await assert.rejects(f.service.apply(owner,promotion,{id:'no-proof',digest:p.reviewDigest}),/review_required/);
    await f.current(promotion);
    const eligible=await f.service.recall(owner,noteId);
    assert.equal(eligible?.status,'reviewed');
    assert.equal(eligible?.reference.sourceId,'fixture-source');
    assert.equal(eligible?.reference.bytes,Buffer.byteLength(initial));
    assert.ok(!JSON.stringify(eligible).includes(initial.trim()));
    assert.equal(statSync(f.note).mtimeMs,mtime);
    assert.equal(readFileSync(f.note,'utf8'),initial);
    for(const path of [f.file,f.file+'-wal'])assert.equal(readFileSync(path).includes(Buffer.from(initial)),false);
  }finally{await f.cleanup();}
});

test('actual note handle is borrowed without closing it or moving its original offset',async()=>{
  const f=await fixture();
  try{
    const first=Buffer.alloc(1);await f.handle.read(first,0,1,null);
    assert.equal(first.toString(),'D');
    await f.stage();await f.current(req('promote','approved',1));
    f.service.setControls(owner,0,initialFlags);
    assert.ok(await f.service.recall(owner,noteId));
    const second=Buffer.alloc(1);await f.handle.read(second,0,1,null);assert.equal(second.toString(),'i');
    assert.ok((await f.handle.stat()).isFile());
  }finally{await f.cleanup();}
});

test('correcting an archived note does not recall it; restoration sees only the corrected current bytes',async()=>{
  const f=await fixture();
  try{
    await f.stage();await f.current(req('promote','approve',1));
    f.service.setControls(owner,0,initialFlags);
    const original=await f.service.recall(owner,noteId);
    const borrowed=f.state.borrowCount;
    await f.current(req('archive','archive',2));
    assert.equal(await f.service.recall(owner,noteId),null);
    assert.equal(f.state.borrowCount,borrowed);
    writeFileSync(f.note,corrected);f.state.generation='2';
    const keepArchived=await f.current(req('correct','correct-stored',3));
    assert.equal(keepArchived.status,'archived');
    assert.equal(await f.service.recall(owner,noteId),null);
    await f.current(req('restore','restore-corrected',4));
    f.reopen();
    const current=await f.service.recall(owner,noteId);
    assert.equal(current?.revision,5);
    assert.notEqual(current?.reference.contentSha256,original?.reference.contentSha256);
    assert.equal(current?.reference.bytes,Buffer.byteLength(corrected));
    assert.equal(readFileSync(f.note,'utf8'),corrected);
  }finally{await f.cleanup();}
});

test('a same-generation external byte change does not reuse the old digest or reviewed promotion',async()=>{
  const f=await fixture();
  try{
    await f.stage();
    const planned=await f.service.preview(owner,req('promote','promote-stale',1));
    const proof=f.proof(planned,'approval-id');
    writeFileSync(f.note,corrected);
    await assert.rejects(f.service.apply(owner,req('promote','promote-stale',1),proof),/reviewed_bytes_changed/);
    assert.equal(f.service.inspect(owner,noteId)?.status,'candidate');
    await f.current(req('correct','candidate-correction',1));
    await f.current(req('promote','approve-current',2));
    f.service.setControls(owner,0,initialFlags);
    assert.ok(await f.service.recall(owner,noteId));
    writeFileSync(f.note,initial);
    assert.equal(await f.service.recall(owner,noteId),null);
    assert.equal(f.service.inspect(owner,noteId)?.revision,3);
  }finally{await f.cleanup();}
});

test('opt-out revokes this recall projection before file reads and also during a borrowed read',async()=>{
  const f=await fixture();
  try{
    await f.stage();await f.current(req('promote','promote',1));
    const before=f.state.borrowCount;
    assert.equal(await f.service.recall(owner,noteId),null);
    assert.equal(f.state.borrowCount,before);
    f.service.setControls(owner,0,initialFlags);
    f.state.onBorrow=op=>{if(op==='recall')f.service.setControls(owner,1,{...initialFlags,recall:false,logging:true});};
    assert.equal(await f.service.recall(owner,noteId),null);
    f.reopen();
    const after=f.state.borrowCount;
    assert.equal(await f.service.recall(owner,noteId),null);
    assert.equal(f.state.borrowCount,after);
    assert.equal(f.service.getControls(owner).controls.logging,true);
    assert.throws(()=>f.service.setControls(owner,1,initialFlags),/stale_control_revision/);
  }finally{await f.cleanup();}
});

test('different scope or changed source cannot claim equal content; borrower errors do not expose native paths',async()=>{
  const f=await fixture();
  try{
    await f.stage();await f.current(req('promote','promote',1));
    f.service.setControls(owner,0,initialFlags);
    assert.equal(await f.service.recall({...owner,agentId:'other-agent'},noteId),null);
    assert.equal(await f.service.recall({...owner,ownerId:'other-owner'},noteId),null);
    await assert.rejects(f.service.recall({...owner,audience:'shared'} as unknown as Scope,noteId),/private_scope_required/);
    f.state.sourceId='same-bytes-different-source';
    assert.equal(await f.service.recall(owner,noteId),null);
    await assert.rejects(f.service.preview(owner,req('correct','bad-source',2)),/note_source_changed/);
    f.state.sourceId='fixture-source';
    f.state.onBorrow=()=>{f.state.generation='2';};
    assert.equal(await f.service.recall(owner,noteId),null);
    f.state.onBorrow=()=>{};f.state.fault=true;
    await assert.rejects(f.service.preview(owner,req('correct','fault',2)),e=>
      e instanceof Error && e.message==='note_source_unavailable');
  }finally{await f.cleanup();}
});

test('exact review replay needs current authorization, and stale fingerprint or reused approval cannot approve a new edit',async()=>{
  const f=await fixture();
  try{
    await f.stage();
    const first=req('promote','promote',1),p=f.proof(await f.service.preview(owner,first),'approval');
    const applied=await f.service.apply(owner,first,p);
    writeFileSync(f.note,corrected);f.state.generation='2';
    const correction=req('correct','correct',2),next=await f.service.preview(owner,correction);
    await assert.rejects(f.service.apply(owner,correction,p),/preview_changed/);
    const reused=f.proof(next,'approval');
    await assert.rejects(f.service.apply(owner,correction,reused),/review_used/);
    await f.current(correction);
    f.reopen();
    assert.deepEqual(await f.service.apply(owner,first,p),{...applied,replay:true});
    f.state.allowed=false;
    await assert.rejects(f.service.apply(owner,first,p),/not_authorized/);
  }finally{await f.cleanup();}
});

test('correction can only attach monotone source generation of the same authorized note',async()=>{
  const f=await fixture();
  try{
    f.state.generation='10';
    await f.stage();
    writeFileSync(f.note,corrected);f.state.generation='9';
    await assert.rejects(f.service.preview(owner,req('correct','earlier-source',1)),/note_source_changed/);
    f.state.generation='11';f.state.available=false;
    await assert.rejects(f.service.preview(owner,req('correct','missing-source',1)),/note_source_unavailable/);
    await f.current(req('archive','archive-without-opening',1));
    assert.equal(f.service.inspect(owner,noteId)?.status,'archived');
  }finally{await f.cleanup();}
});

test('two independent processes promote the same candidate at most once under the same key',async()=>{
  const f=await fixture();
  try{
    await f.stage();
    const command=req('promote','promote',1),p=f.proof(await f.service.preview(owner,command),'approval');
    const outcomes=await Promise.all([child(f.file,f.note,command,p,'normal'),child(f.file,f.note,command,p,'normal')]);
    for(const result of outcomes)assert.equal(result.code,0,result.stderr);
    assert.deepEqual(outcomes.map(r=>JSON.parse(r.data).replay).sort(),[false,true]);
    assert.deepEqual(counts(f.file),[1,2,2]);
  }finally{await f.cleanup();}
});

test('pre-commit loss does not persist a digest and post-commit loss gives a safe narrow replay',async()=>{
  const f=await fixture();
  try{
    const command=req('stage','stage-key');
    const before=await child(f.file,f.note,command,null,'precommit');
    assert.equal(before.code,67,before.stderr);
    f.reopen();
    assert.deepEqual(counts(f.file),[0,0,0]);
    const after=await child(f.file,f.note,command,null,'postcommit');
    assert.equal(after.code,68,after.stderr);
    f.reopen();
    const recorded=await f.service.apply(owner,command);
    assert.deepEqual(recorded,{revision:1,status:'candidate',replay:true});
    assert.deepEqual(counts(f.file),[1,1,1]);
    assert.equal(readFileSync(f.note,'utf8'),initial);
  }finally{await f.cleanup();}
});

test('foreign SQLite files and namesake markers are preserved without mutation',()=>{
  const dir=mkdtempSync(join(tmpdir(),'nimmee-memory-review-foreign-'));
  try{
    for(const [name,app,version] of [['other',0,0],['namesake',0x4e4d5256,1]] as const){
      const file=join(dir,name+'.sqlite'),db=new DatabaseSync(file);
      db.exec(`PRAGMA application_id=${app};PRAGMA user_version=${version};
        CREATE TABLE sqliteMetadata(note TEXT); INSERT INTO sqliteMetadata VALUES ('fixture-safe');`);
      db.close();
      assert.throws(()=>new MemoryReview(file,{allow:()=>false,currentSource:()=>null,
        borrow:async()=>{throw new Error('not_available');},confirms:()=>false}),/unrecognized_database/);
      const check=new DatabaseSync(file);
      try{
        assert.equal(check.prepare('SELECT note FROM sqliteMetadata').get()?.note,'fixture-safe');
        assert.equal(check.prepare('PRAGMA application_id').get()?.application_id,app);
        assert.equal(check.prepare('PRAGMA user_version').get()?.user_version,version);
        assert.equal(check.prepare('PRAGMA journal_mode').get()?.journal_mode,'delete');
      }finally{check.close();}
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('reject raw text and path inputs and forbid updates to an existing revision row',async()=>{
  const f=await fixture();
  try{
    await assert.rejects(f.service.apply(owner,{...req('stage','unchecked'),content:initial}),/invalid_fields/);
    await assert.rejects(f.service.preview(owner,{...req('stage','wrong-id'),noteId:'./fixture.md'}),/invalid_identity/);
    await f.stage();
    const check=new DatabaseSync(f.file);
    try{assert.throws(()=>check.exec("UPDATE note_revision SET status='reviewed'"),/immutable_review_revision/);}
    finally{check.close();}
  }finally{await f.cleanup();}
});
