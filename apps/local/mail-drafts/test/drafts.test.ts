import assert from 'node:assert/strict';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { owner, content, create } from './fixture.ts';

const linux={skip:process.platform!=='linux',timeout:20000};
function temp(t:TestContext):{dir:string;path:string}{
  const dir=mkdtempSync(join(tmpdir(),'nimmee-drafts-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return {dir,path:join(dir,'mail.sqlite')};
}
async function fresh(t:TestContext){
  const paths=temp(t);
  const {openMailDraftStore}=await import('../index.ts');
  const store=openMailDraftStore(paths.path,'create-new');
  t.after(()=>store.close());
  assert.deepEqual(store.control.syncFence({...owner,state:'active'}),{status:'updated'});
  return {...paths,store,openMailDraftStore};
}
const save=(n:number)=>({status:'saved',id:'draft1',revision:n});

test('actual draft create, canonical recipients, exact read, edit, lost-response replay after reopen',linux,async t=>{
  const {path,store,openMailDraftStore}=await fresh(t);
  const mixed={...create,content:{...content,to:['primary@EXAMPLE.TEST']}};
  assert.deepEqual(store.drafts.create(owner,mixed),save(1));
  assert.deepEqual(store.drafts.create(owner,create),save(1));
  assert.deepEqual(store.drafts.read(owner,'draft1'),{status:'found',id:'draft1',revision:1,content});
  const edit={id:'draft1',key:'edit1',expectedRevision:1,content:{...content,body:'changed'}};
  assert.deepEqual(store.drafts.edit(owner,edit),save(2));
  assert.deepEqual(store.drafts.edit(owner,edit),save(2));
  assert.deepEqual(store.drafts.edit(owner,{...edit,key:'edit2'}),{status:'stale',revision:2});
  assert.deepEqual(store.drafts.edit(owner,{...edit,content:{...content,body:'different'}}),{status:'key-reused'});
  assert.deepEqual(store.drafts.create(owner,{...create,key:'create2'}),{status:'exists'});
  store.close();
  const re=openMailDraftStore(path,'open-existing'); t.after(()=>re.close());
  assert.deepEqual(re.drafts.create(owner,create),save(1));
  assert.deepEqual(re.drafts.edit(owner,edit),save(2));
  assert.deepEqual(re.drafts.read(owner,'draft1'),{status:'found',id:'draft1',revision:2,content:edit.content});
  const raw=new DatabaseSync(path,{readOnly:true});
  try{
    const receipts=raw.prepare('SELECT * FROM main.mail_draft_receipt').all();
    assert.equal(receipts.length,2);
    assert.ok(!JSON.stringify(receipts).includes('hidden@example.test'));
    assert.ok(!JSON.stringify(receipts).includes('changed'));
    assert.equal(raw.prepare('PRAGMA main.journal_mode').get()?.journal_mode,'wal');
  }finally{raw.close();}
});

test('draft and Bcc scoped to exact host, workspace, actor, provider, account and current fence',linux,async t=>{
  const {store}=await fresh(t);
  assert.deepEqual(store.drafts.create(owner,create),save(1));
  const alternatives=[{...owner,workspaceId:'w2'},{...owner,hostId:'h2'},{...owner,actorId:'a2'},{...owner,provider:'other-mail'},{...owner,accountId:'acct2'}];
  for(const scope of alternatives){
    assert.deepEqual(store.drafts.read(scope,'draft1'),{status:'missing'});
    assert.deepEqual(store.drafts.create(scope,create),{status:'missing'});
    assert.deepEqual(store.control.syncFence({...scope,state:'active'}),{status:'updated'});
    assert.deepEqual(store.drafts.read(scope,'draft1'),{status:'missing'});
    assert.deepEqual(store.drafts.edit(scope,{...create,expectedRevision:1}),{status:'missing'});
    const separate={...content,bcc:['other@example.test'],body:'other draft'};
    assert.deepEqual(store.drafts.create(scope,{...create,content:separate}),save(1));
    assert.deepEqual(store.drafts.read(scope,'draft1'),{status:'found',id:'draft1',revision:1,content:separate});
  }
  assert.deepEqual(store.drafts.read(owner,'draft1'),{status:'found',id:'draft1',revision:1,content});
  assert.deepEqual(store.drafts.read({...owner,authorityRevision:2},'draft1'),{status:'missing'});
  assert.deepEqual(store.drafts.read({...owner,authorityRevision:1,accountRevision:2},'draft1'),{status:'missing'});
});

test('current revocation fences old reads, retries and edits after restart; no stale restoration',linux,async t=>{
  const {store,path,openMailDraftStore}=await fresh(t);
  assert.deepEqual(store.drafts.create(owner,create),save(1));
  assert.deepEqual(store.control.syncFence({...owner,state:'active'}),{status:'unchanged'});
  assert.deepEqual(store.control.syncFence({...owner,state:'revoked'}),{status:'conflict'});
  const revoked={...owner,authorityRevision:2};
  const otherProcessHandle=openMailDraftStore(path,'open-existing'); t.after(()=>otherProcessHandle.close());
  assert.deepEqual(otherProcessHandle.control.syncFence({...revoked,state:'revoked'}),{status:'updated'});
  assert.deepEqual(store.drafts.read(owner,'draft1'),{status:'missing'});
  assert.deepEqual(store.drafts.create(owner,create),{status:'missing'});
  otherProcessHandle.close();
  assert.deepEqual(store.control.syncFence({...owner,state:'active'}),{status:'stale'});
  store.close();
  const reopened=openMailDraftStore(path,'open-existing');t.after(()=>reopened.close());
  for(const scope of [owner,revoked]){
    assert.deepEqual(reopened.drafts.create(scope,create),{status:'missing'});
    assert.deepEqual(reopened.drafts.edit(scope,{...create,expectedRevision:1}),{status:'missing'});
    assert.deepEqual(reopened.drafts.read(scope,'draft1'),{status:'missing'});
  }
  const renewed={...owner,authorityRevision:3,accountRevision:2};
  assert.deepEqual(reopened.control.syncFence({...renewed,state:'active'}),{status:'updated'});
  assert.deepEqual(reopened.control.syncFence({...renewed,authorityRevision:4,accountRevision:1,state:'active'}),{status:'stale'});
  assert.deepEqual(reopened.drafts.read(renewed,'draft1'),{status:'missing'});
  assert.deepEqual(reopened.drafts.create(renewed,{...create,content:{...content,body:'new generation'}}),save(1));
  assert.deepEqual(reopened.drafts.read(owner,'draft1'),{status:'missing'});
  assert.equal(reopened.drafts.read(renewed,'draft1').status,'found');
});

test('strict incomplete draft and recipient, header, artifact, body and unknown-field validation',linux,async t=>{
  const {store}=await fresh(t);
  const bad=[{...content,to:['n@example.test\r\nBcc:hidden@example.test']},{...content,subject:'subject\nBcc:x@example.test'},
    {...content,subject:'subject\u2028Bcc:x@example.test'},{...content,to:['Name <n@example.test>']},{...content,to:['a..b@example.test']},
    {...content,to:['a@-bad.test']},{...content,bcc:['PRIMARY@example.test']},{...content,to:['a@example.test'],cc:['a@EXAMPLE.TEST']},
    {...content,to:Array.from({length:65},(_,i)=>'t'+i+'@example.test')},{...content,body:'x'.repeat(65537)},
    {...content,body:'\u0000'},{...content,body:'\ud800'},{...content,subject:'x'.repeat(513)},
    {...content,attachments:[{artifactId:'a1',digest:'b'.repeat(63)}]},
    {...content,attachments:[{artifactId:'a1',digest:'b'.repeat(64)},{artifactId:'a1',digest:'c'.repeat(64)}]},
    {...content,attachments:[{artifactId:'a1',digest:'b'.repeat(64),path:'/never-read'}]},
    {...content,send:true}];
  const getterArray:string[]=[];Object.defineProperty(getterArray,'0',{enumerable:true,get(){throw new Error('must not invoke');}});
  bad.push({...content,to:getterArray});
  for(const item of bad) assert.deepEqual(store.drafts.create(owner,{...create,content:item}),{status:'invalid'});
  assert.deepEqual(store.drafts.create(owner,{...create,id:'draft1\n'}),{status:'invalid'});
  assert.deepEqual(store.drafts.create(owner,{...create,send:true}),{status:'invalid'});
  assert.deepEqual(store.drafts.create({...owner,extra:true},create),{status:'missing'});
  assert.deepEqual(store.drafts.read(owner,'draft1'),{status:'missing'});
  const blank={to:[],cc:[],bcc:[],subject:'',body:'',attachments:[]};
  assert.deepEqual(store.drafts.create(owner,{...create,content:blank}),save(1));
  assert.deepEqual(store.drafts.read(owner,'draft1'),{status:'found',id:'draft1',revision:1,content:blank});
});

const worker=fileURLToPath(new URL('./worker.ts',import.meta.url));
function processEdit(path:string,op:string,key:string){
  const child=spawn(process.execPath,[worker,path,op,key],{stdio:['pipe','pipe','pipe']});
  let output='',err='';
  let readyResolve:()=>void;
  let readyReject:(error:Error)=>void;
  const ready=new Promise<void>((resolve,reject)=>{readyResolve=resolve;readyReject=reject;});
  child.stdout.on('data',data=>{
    output+=data.toString();
    if(output.startsWith('ready\n'))readyResolve();
  });
  child.stderr.on('data',data=>{err+=data.toString();});
  const done=new Promise<string>((resolve,reject)=>{
    child.once('error',e=>{readyReject(e);reject(e);});
    child.once('close',code=>{
      if(code!==0 || !output.startsWith('ready\n')) {
        const error=new Error('worker failed '+code+' '+err); readyReject(error);reject(error);
      } else resolve(output.slice('ready\n'.length).trim());
    });
  });
  return {ready,done,go:()=>child.stdin.end('go\n'),stop:()=>child.kill()};
}

test('two actual processes race one expected revision and survive reopen',linux,async t=>{
  const {store,path,openMailDraftStore}=await fresh(t);
  assert.deepEqual(store.drafts.create(owner,create),save(1));
  const a=processEdit(path,'edit','editA'), b=processEdit(path,'edit','editB');
  t.after(()=>{a.stop();b.stop();});
  await Promise.all([a.ready,b.ready]);
  a.go();b.go();
  const results=(await Promise.all([a.done,b.done])).map(x=>JSON.parse(x));
  assert.deepEqual(results.map(r=>r.status).sort(),['saved','stale']);
  assert.equal(results.find(r=>r.status==='saved').revision,2);
  store.close();
  const reopened=openMailDraftStore(path,'open-existing');t.after(()=>reopened.close());
  const found=reopened.drafts.read(owner,'draft1');
  assert.equal(found.status,'found');
  if(found.status==='found'){assert.equal(found.revision,2);assert.ok(['edit editA','edit editB'].includes(found.content.body));}
});

test('actual process death before commit rolls back, commit without response is replayable',linux,async t=>{
  const {store,path,openMailDraftStore}=await fresh(t);
  assert.deepEqual(store.drafts.create(owner,create),save(1));
  const abort=processEdit(path,'abort','abort');t.after(()=>abort.stop());
  await abort.ready;abort.go();await abort.done;
  assert.deepEqual(store.drafts.read(owner,'draft1'),{status:'found',id:'draft1',revision:1,content});
  const lost=processEdit(path,'lost','lost1');t.after(()=>lost.stop());
  await lost.ready;lost.go();assert.equal(await lost.done,'');
  store.close();
  const reopened=openMailDraftStore(path,'open-existing');t.after(()=>reopened.close());
  const edit={id:'draft1',key:'lost1',expectedRevision:1,content:{...content,body:'edit lost1'}};
  assert.deepEqual(reopened.drafts.edit(owner,edit),save(2));
  assert.deepEqual(reopened.drafts.read(owner,'draft1'),{status:'found',id:'draft1',revision:2,content:edit.content});
});

test('exclusive creation and exact foreign schema/file ownership refuse without data mutation',linux,async t=>{
  const {dir,path}=temp(t);
  const {openMailDraftStore}=await import('../index.ts');
  const {APPLICATION_ID}=await import('../storage.ts');
  const foreign=new DatabaseSync(path);foreign.exec('CREATE TABLE sqliteUserData(value TEXT); INSERT INTO sqliteUserData VALUES (\'untouched\')');foreign.close();chmodSync(path,0o600);
  const unchanged=readFileSync(path), names=readdirSync(dir).sort();
  assert.throws(()=>openMailDraftStore(path,'open-existing'),/Dedicated private/);
  assert.throws(()=>openMailDraftStore(path,'create-new'),/Dedicated private/);
  assert.deepEqual(readFileSync(path),unchanged);assert.deepEqual(readdirSync(dir).sort(),names);
  const forged=join(dir,'forged.sqlite');
  const raw=new DatabaseSync(forged);raw.exec('PRAGMA application_id='+APPLICATION_ID+'; PRAGMA user_version=1; CREATE TABLE sqliteUserData(value TEXT)');raw.close();chmodSync(forged,0o600);
  const forgedBytes=readFileSync(forged);const prior=readdirSync(dir).sort();
  assert.throws(()=>openMailDraftStore(forged,'open-existing'),/Dedicated private/);
  assert.deepEqual(readFileSync(forged),forgedBytes);assert.deepEqual(readdirSync(dir).sort(),prior);
  const empty=join(dir,'empty.sqlite');writeFileSync(empty,'',{mode:0o600});
  assert.throws(()=>openMailDraftStore(empty,'open-existing'),/Dedicated private/);
  assert.equal(readFileSync(empty).length,0);
  const store=openMailDraftStore(join(dir,'valid.sqlite'),'create-new');store.close();
  const valid=join(dir,'valid.sqlite'), link=join(dir,'link.sqlite');
  symlinkSync(valid,link);assert.throws(()=>openMailDraftStore(link,'open-existing'),/Dedicated private/);
  linkSync(valid,join(dir,'hard.sqlite'));assert.throws(()=>openMailDraftStore(valid,'open-existing'),/Dedicated private/);
  const otherDir=join(dir,'shared');mkdirSync(otherDir,{mode:0o755});
  const outside=join(otherDir,'database.sqlite');assert.throws(()=>openMailDraftStore(outside,'create-new'),/Dedicated private/);
  assert.equal(existsSync(outside),false);
});

test('current WAL schema drift refuses before persistent changes and rejects unsafe sidecars',linux,async t=>{
  const {dir,path,store,openMailDraftStore}=await fresh(t);
  store.close();
  const raw=new DatabaseSync(path);t.after(()=>raw.close());
  raw.exec('PRAGMA wal_autocheckpoint=0; CREATE TABLE unexpected(value TEXT); INSERT INTO unexpected VALUES (\'preserve\')');
  const before=readFileSync(path),wal=readFileSync(path+'-wal');
  assert.throws(()=>openMailDraftStore(path,'open-existing'),/Dedicated private/);
  assert.deepEqual(readFileSync(path),before);assert.deepEqual(readFileSync(path+'-wal'),wal);
  assert.equal(raw.prepare('SELECT value FROM unexpected').get()?.value,'preserve');
  const clean=join(dir,'clean.sqlite');openMailDraftStore(clean,'create-new').close();
  const target=join(dir,'target');writeFileSync(target,'do not alter');
  symlinkSync(target,clean+'-wal');
  assert.throws(()=>openMailDraftStore(clean,'open-existing'),/Dedicated private/);
  assert.equal(readFileSync(target,'utf8'),'do not alter');
});

test('capacity is bounded, never silently evicts, receipt replay survives exhaustion',linux,async t=>{
  const {store}=await fresh(t);
  const blank={to:[],cc:[],bcc:[],subject:'',body:'',attachments:[]};
  assert.deepEqual(store.drafts.create(owner,create),save(1));
  for(let i=1;i<64;i++){
    const result=store.drafts.create(owner,{id:'d'+i,key:'k'+i,content:blank});
    assert.equal(result.status,'saved');
  }
  assert.deepEqual(store.drafts.create(owner,{id:'overflow',key:'overflow',content:blank}),{status:'capacity'});
  assert.deepEqual(store.drafts.create(owner,create),save(1));
  assert.deepEqual(store.drafts.edit(owner,{...create,key:'edit-limit',expectedRevision:1}),save(2));
  assert.equal(store.drafts.read(owner,'draft1').status,'found');
});
