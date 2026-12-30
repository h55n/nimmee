import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {bindSelectedFileIntake} from './index.ts';
import {MAX_ARTIFACT_BYTES} from '../artifact-intake/service.ts';
import {createFileIntakeFixture,scope,textSource,jsonSource,bytesOf,reviewed} from './fixture.ts';
function fixture(t:TestContext){const f=createFileIntakeFixture();t.after(()=>f.close());return f;}
test('exact selected text and JSON bytes reach native ready storage; same reviewed repeat and reopen are idempotent',async t=>{
 const f=fixture(t),text=bytesOf(textSource),json=bytesOf(jsonSource),r=reviewed('selected-text',text),j=reviewed('selected-json',json,'application/json');
 assert.equal(f.tableExists(),false);const ready=await f.commit(r,text);assert.deepEqual(ready,{status:'ready',length:r.length,digest:r.digest,contentType:r.contentType});
 const row=f.rows()[0];assert.equal(row.state,'ready');assert.equal(row.workspace_id,scope.workspaceId);assert.equal(row.authorization_revision,scope.revision);assert.deepEqual(Buffer.from(row.content as Uint8Array),Buffer.from(text));
 assert.deepEqual(await f.commit(r,text),ready);assert.equal(f.rows().length,1);assert.deepEqual(f.rows()[0],row);
 const old=f.bound;f.reopen();assert.deepEqual(await old.commit(r,text),{status:'unknown'});assert.deepEqual(await f.commit(r,text),ready);assert.deepEqual(f.rows()[0],row);
 assert.equal((await f.commit(j,json)).status,'ready');assert.equal(f.rows().length,2);assert.deepEqual(Buffer.from(f.rows().find(x=>x.request_key===j.requestKey)!.content as Uint8Array),Buffer.from(json));
 assert.equal(Object.hasOwn(ready,'id'),false);assert.equal(Object.hasOwn(ready,'requestKey'),false);
});
test('invalid reviewed length/digest/type and malicious input never initialize storage; native policy rejects invalid bytes',async t=>{
 const f=fixture(t),b=bytesOf('literal'),r=reviewed('review',b);
 for(const raw of [{...r,length:r.length+1},{...r,digest:'0'.repeat(64)},{...r,contentType:'text/html'},{...r,path:'foreign'},{...r,requestKey:'x\n'}])assert.deepEqual(await f.commit(raw,b),{status:'invalid'});
 const over=new Uint8Array(MAX_ARTIFACT_BYTES+1);assert.deepEqual(await f.commit(reviewed('over',over),over),{status:'invalid'});
 const shared=new Uint8Array(new SharedArrayBuffer(b.length));shared.set(b);assert.deepEqual(await f.commit(r,shared),{status:'invalid'});
 let accessed=0;const getter={...r};Object.defineProperty(getter,'digest',{enumerable:true,get(){accessed++;return r.digest;}});assert.deepEqual(await f.commit(getter,b),{status:'invalid'});assert.equal(accessed,0);assert.equal(f.tableExists(),false);assert.equal(f.counts().calls,0);
 const malformedJson=bytesOf('{invalid'),badUtf8=new Uint8Array([255]);
 assert.deepEqual(await f.commit(reviewed('bad-json',malformedJson,'application/json'),malformedJson),{status:'rejected'});assert.deepEqual(await f.commit(reviewed('bad-utf8',badUtf8),badUtf8),{status:'rejected'});
 assert.equal(f.rows().length,2);assert.ok(f.rows().every(x=>x.state==='rejected'&&x.content===null));
 assert.deepEqual(await f.commit(reviewed('bad-json',malformedJson,'application/json'),malformedJson),{status:'rejected'});assert.equal(f.rows().length,2);
});
test('wrong session, changed exact binding or missing read/write cannot reserve; explicit concurrent repeat cannot duplicate',async t=>{
 const f=fixture(t),b=bytesOf('one selected fixture'),r=reviewed('one',b),auth=f.authority!;
 assert.deepEqual(await f.wrongSession().commit(r,b),{status:'unknown'});
 f.setAuthority({...auth,workspaceId:'foreign'});assert.deepEqual(await f.commit(r,b),{status:'unknown'});
 f.setAuthority({...auth,revision:'new-revision'});assert.deepEqual(await f.commit(r,b),{status:'unknown'});
 f.setAuthority({...auth,read:false});assert.deepEqual(await f.commit(r,b),{status:'unknown'});f.setAuthority({...auth,write:false});assert.deepEqual(await f.commit(r,b),{status:'unknown'});assert.equal(f.tableExists(),false);
 f.setAuthority({...auth,expiresAt:Date.now()-1});assert.deepEqual(await f.commit(r,b),{status:'unknown'});assert.equal(f.tableExists(),false);
 f.setAuthority(auth);const pending=f.commit(r,b);assert.deepEqual(await f.commit(r,b),{status:'unknown'});assert.equal((await pending).status,'ready');assert.equal(f.rows().length,1);
 const changed=bytesOf('different bytes');assert.deepEqual(await f.commit(reviewed('one',changed),changed),{status:'unknown'});assert.equal(f.rows().length,1);
});
test('revocation after native stage read preserves reserved record; explicit same review under restored scope recovers',async t=>{
 const f=fixture(t),b=bytesOf('stage fixture'),r=reviewed('stage',b),auth=f.authority!,before=f.counts().calls;
 f.setHook(call=>{if(call===before+5)f.setAuthority({...auth,write:false});});assert.deepEqual(await f.commit(r,b),{status:'unknown'});assert.equal(f.counts().calls,before+5);
 assert.equal(f.rows().length,1);assert.equal(f.rows()[0].state,'reserved');assert.equal(f.rows()[0].content,null);
 f.setHook(undefined);f.setAuthority(auth);f.reopen();assert.equal((await f.commit(r,b)).status,'ready');assert.equal(f.rows().length,1);assert.deepEqual(Buffer.from(f.rows()[0].content as Uint8Array),Buffer.from(b));
});
test('final disclosure authorization loss after native ready read is unknown; exact reviewed repeat recovers one immutable row',async t=>{
 const f=fixture(t),b=bytesOf('final fixture'),r=reviewed('final',b),auth=f.authority!,before=f.counts().calls;
 f.setHook(call=>{if(call===before+9)f.setAuthority({...auth,read:false});});assert.deepEqual(await f.commit(r,b),{status:'unknown'});assert.equal(f.counts().calls,before+9);
 assert.equal(f.rows().length,1);const original=f.rows()[0];assert.equal(original.state,'ready');
 f.setHook(undefined);f.setAuthority(auth);f.reopen();assert.equal((await f.commit(r,b)).status,'ready');assert.deepEqual(f.rows(),[original]);
});

test('own buffer descriptor cannot disguise shared selected bytes as detached ordinary backing',async t=>{
 const f=fixture(t),b=bytesOf('synthetic shared disguise'),r=reviewed('shadowed-shared',b);
 const shared=new Uint8Array(new SharedArrayBuffer(b.length));shared.set(b);
 Object.defineProperty(shared,'buffer',{value:new ArrayBuffer(b.length)});
 assert.deepEqual({result:await f.commit(r,shared),calls:f.counts().calls,initialized:f.tableExists(),rows:f.rows().length},
  {result:{status:'invalid'},calls:0,initialized:false,rows:0});
 const good=await f.commit(reviewed('ordinary-after-shared',b),new Uint8Array(b));
 assert.equal(good.status,'ready');assert.equal(f.rows().length,1);assert.deepEqual(Buffer.from(f.rows()[0].content as Uint8Array),Buffer.from(b));
});
test('typed array shadow accessors never run during selected-byte validation',async t=>{
 const f=fixture(t),b=bytesOf('synthetic accessor probe'),r=reviewed('shadowed-accessors',b),raw=new Uint8Array(b);
 let bufferReads=0,lengthReads=0;
 Object.defineProperty(raw,'buffer',{get(){bufferReads++;return new ArrayBuffer(b.length);}});
 Object.defineProperty(raw,'byteLength',{get(){lengthReads++;return b.length;}});
 assert.deepEqual({result:await f.commit(r,raw),bufferReads,lengthReads,calls:f.counts().calls,initialized:f.tableExists(),rows:f.rows().length},
  {result:{status:'invalid'},bufferReads:0,lengthReads:0,calls:0,initialized:false,rows:0});
 const good=await f.commit(reviewed('ordinary-after-accessors',b),new Uint8Array(b));
 assert.equal(good.status,'ready');assert.equal(f.rows().length,1);assert.deepEqual(Buffer.from(f.rows()[0].content as Uint8Array),Buffer.from(b));
});

const workbookSource=JSON.stringify({sheets:[{id:'sheet',title:'Literal review',columns:['Value'],rows:[['<img src=x>'],['=blocked'],['Line\nBreak']]}]});
const selectedWorkbook=Object.freeze({storeRef:'selected-store',sessionRef:'selected-session',selectionRevision:'selected-revision'});
type WorkbookAuthority=import('./index.ts').HostWorkbookWitness;
function permitWorkbook(req:WorkbookAuthority){return {binding:req.binding,selected:true,read:true,preview:true};}

test('host receipt identifies exact committed artifact rather than a matching digest; public receipt remains unchanged',async t=>{
 const f=fixture(t),bytes=bytesOf(workbookSource),first=reviewed('workbook-one',bytes,'application/json'),second=reviewed('workbook-two',bytes,'application/json');
 const ready={status:'ready',length:first.length,digest:first.digest,contentType:first.contentType};
 assert.deepEqual(await f.commit(first,bytes),ready);
 const old=f.bound.committedReceipt(first);assert.ok(old);assert.equal(JSON.stringify(old),'{}');assert.ok(Object.isFrozen(old));assert.equal(f.bound.committedReceipt(first),old);
 assert.equal(f.bound.committedReceipt(second),null);assert.equal(f.bound.committedReceipt({...first,digest:'0'.repeat(64)}),null);
 assert.deepEqual(await f.commit(second,bytes),ready);
 const receipt=f.bound.committedReceipt(second);assert.ok(receipt);assert.notEqual(receipt,old);assert.equal(f.bound.committedReceipt(first),null);
 const before=f.rows(),firstRow=before.find(x=>x.request_key===first.requestKey)!,secondRow=before.find(x=>x.request_key===second.requestKey)!;
 assert.notEqual(firstRow.id,secondRow.id);assert.equal(firstRow.digest,secondRow.digest);
 let calls=0,observed:WorkbookAuthority|undefined;
 const authorize=(req:WorkbookAuthority)=>{
  calls++;assert.equal(req.binding.artifactId,secondRow.id);assert.equal(req.binding.workspaceId,scope.workspaceId);
  assert.equal(req.binding.subjectId,scope.subjectId);assert.equal(req.binding.authorizationRevision,scope.revision);
  assert.deepEqual({storeRef:req.binding.storeRef,sessionRef:req.binding.sessionRef,selectionRevision:req.binding.selectionRevision},selectedWorkbook);
  assert.deepEqual(Reflect.ownKeys(req),['binding','phase']);assert.ok(Object.isFrozen(req));assert.ok(Object.isFrozen(req.binding));
  assert.equal(Object.hasOwn(req,'store'),false);assert.equal(Object.hasOwn(req,'session'),false);
  if(observed)assert.equal(req.binding,observed.binding);else observed=req;
  return permitWorkbook(req);
 };
 assert.throws(()=>f.bound.readWorkbook(old,selectedWorkbook,authorize),/unavailable/i);
 assert.throws(()=>f.bound.readWorkbook(JSON.parse(JSON.stringify(receipt)),selectedWorkbook,authorize),/unavailable/i);
 assert.throws(()=>f.wrongSession().readWorkbook(receipt,selectedWorkbook,authorize),/unavailable/i);assert.equal(calls,0);
 const workbook=f.bound.readWorkbook(receipt,selectedWorkbook,authorize);assert.equal(workbook.source,workbookSource);
 assert.equal(workbook.workbook.sheets[0].rows[0][0],'<img src=x>');assert.equal(calls,4);assert.deepEqual(f.rows(),before);
});

test('host receipt requires explicit current selection and native authority for every read and disclosure',async t=>{
 const f=fixture(t),bytes=bytesOf(workbookSource),r=reviewed('workbook-grants',bytes,'application/json'),auth=f.authority!;
 assert.equal((await f.commit(r,bytes)).status,'ready');let receipt=f.bound.committedReceipt(r)!;assert.ok(receipt);
 const before=f.rows();let calls=0;
 for(const field of ['selected','read','preview'] as const){
  assert.throws(()=>f.bound.readWorkbook(receipt,selectedWorkbook,req=>({...permitWorkbook(req),[field]:false})),/unavailable/i);
 }
 for(const altered of [
  (req:WorkbookAuthority)=>({...permitWorkbook(req),binding:{...req.binding,selectionRevision:'foreign-selection'}}),
  (req:WorkbookAuthority)=>({...permitWorkbook(req),binding:{...req.binding,artifactId:'00000000-0000-4000-8000-000000000000'}}),
  (req:WorkbookAuthority)=>({...permitWorkbook(req),session:Object.freeze({})}),
  (req:WorkbookAuthority)=>({...permitWorkbook(req),store:Object.freeze({})}),
  (req:WorkbookAuthority)=>({...permitWorkbook(req),binding:{...req.binding,workspaceId:'foreign-workspace'}}),
  (req:WorkbookAuthority)=>({...permitWorkbook(req),binding:{...req.binding,subjectId:'foreign-subject'}}),
  (req:WorkbookAuthority)=>({...permitWorkbook(req),binding:{...req.binding,authorizationRevision:'foreign-revision'}}),
  (req:WorkbookAuthority)=>({...permitWorkbook(req),binding:{...req.binding,storeRef:'another-store'}})
 ])assert.throws(()=>f.bound.readWorkbook(receipt,selectedWorkbook,altered),/unavailable/i);
 let getterCalls=0;const badSelection={...selectedWorkbook};Object.defineProperty(badSelection,'selectionRevision',{enumerable:true,get(){getterCalls++;return selectedWorkbook.selectionRevision;}});
 assert.throws(()=>f.bound.readWorkbook(receipt,badSelection,permitWorkbook),/unavailable/i);assert.equal(getterCalls,0);
 assert.throws(()=>f.bound.readWorkbook(receipt,selectedWorkbook,req=>{calls++;return {...permitWorkbook(req),preview:calls<4};}),/unavailable/i);assert.equal(calls,4);
 assert.throws(()=>f.bound.readWorkbook(receipt,selectedWorkbook,req=>{f.setAuthority({...auth,read:false});return permitWorkbook(req);}),/unavailable/i);
 assert.equal(f.bound.committedReceipt(r),null);f.setAuthority(auth);assert.equal(f.bound.committedReceipt(r),null);
 assert.throws(()=>f.bound.readWorkbook(receipt,selectedWorkbook,permitWorkbook),/unavailable/i);
 assert.equal((await f.commit(r,bytes)).status,'ready');receipt=f.bound.committedReceipt(r)!;assert.ok(receipt);
 assert.equal(f.bound.readWorkbook(receipt,selectedWorkbook,permitWorkbook).source,workbookSource);assert.deepEqual(f.rows(),before);
 f.setAuthority({...auth,revision:'changed-review'});assert.throws(()=>f.bound.readWorkbook(receipt,selectedWorkbook,permitWorkbook),/unavailable/i);assert.equal(f.bound.committedReceipt(r),null);
 f.setAuthority(auth);assert.deepEqual(f.rows(),before);
});

test('receipt retrieval does not reopen or reserve; explicit exact repeat after native reopen recovers same stored identity',async t=>{
 const f=fixture(t),bytes=bytesOf(workbookSource),r=reviewed('workbook-reopen',bytes,'application/json'),auth=f.authority!;
 assert.equal((await f.commit(r,bytes)).status,'ready');const prior=f.bound,receipt=prior.committedReceipt(r)!;const before=f.rows();
 f.reopen();assert.equal(prior.committedReceipt(r),null);assert.equal(f.bound.committedReceipt(r),null);
 assert.throws(()=>f.bound.readWorkbook(receipt,selectedWorkbook,permitWorkbook),/unavailable/i);
 assert.deepEqual(f.rows(),before);assert.equal((await f.commit(r,bytes)).status,'ready');
 const current=f.bound.committedReceipt(r)!;assert.ok(current);assert.notEqual(current,receipt);
 assert.equal(f.bound.readWorkbook(current,selectedWorkbook,req=>{assert.equal(req.binding.artifactId,before[0].id);return permitWorkbook(req);}).source,workbookSource);
 assert.deepEqual(f.rows(),before);
 const calls=f.counts().calls;f.setHook(call=>{if(call===calls+9)f.setAuthority({...auth,read:false});});
 assert.equal((await f.commit(reviewed('unknown-workbook',bytes,'application/json'),bytes)).status,'unknown');
 assert.equal(f.bound.committedReceipt(r),null);assert.equal(f.bound.committedReceipt(reviewed('unknown-workbook',bytes,'application/json')),null);
 f.setHook(undefined);f.setAuthority(auth);assert.equal(f.bound.committedReceipt(r),null);
});

test('only complete bounded JSON workbooks may open; unsupported types or over-limit source never reach preview authority',async t=>{
 const f=fixture(t),size=bytesOf(workbookSource).byteLength,exact=workbookSource+' '.repeat(8192-size);
 const r=reviewed('workbook-limit',bytesOf(exact),'application/json');assert.equal((await f.commit(r,bytesOf(exact))).status,'ready');
 assert.equal(f.bound.readWorkbook(f.bound.committedReceipt(r)!,selectedWorkbook,permitWorkbook).source,exact);
 for(const [key,value,kind] of [['over',exact+' ','application/json'],['text',workbookSource,'text/plain']] as const){
  const bytes=bytesOf(value),review=reviewed(key,bytes,kind);assert.equal((await f.commit(review,bytes)).status,'ready');
  let calls=0;const before=f.rows();assert.throws(()=>f.bound.readWorkbook(f.bound.committedReceipt(review)!,selectedWorkbook,req=>{calls++;return permitWorkbook(req);}),/unavailable/i);
  assert.equal(calls,0);assert.deepEqual(f.rows(),before);
 }
 const bytes=bytesOf('{"not":"a workbook"}'),review=reviewed('not-workbook',bytes,'application/json');assert.equal((await f.commit(review,bytes)).status,'ready');
 const before=f.rows();assert.throws(()=>f.bound.readWorkbook(f.bound.committedReceipt(review)!,selectedWorkbook,permitWorkbook),/unavailable/i);assert.deepEqual(f.rows(),before);
});

test('an independently altered durable workbook with a matching changed digest cannot replace the exact host receipt',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'nimmee-uploaded-workbook-corruption-')),db=new DatabaseSync(join(directory,'private.sqlite')),session=Object.freeze({}),auth=Object.freeze({...scope,expiresAt:Date.now()+60_000,read:true,write:true});
 const bound=bindSelectedFileIntake(db,session,scope,value=>value===session?auth:null);
 try{
  const bytes=bytesOf(workbookSource),r=reviewed('workbook-corrupted',bytes,'application/json');
  assert.equal((await bound.commit(r,bytes)).status,'ready');const receipt=bound.committedReceipt(r)!;assert.ok(receipt);
  const replacement=bytesOf(workbookSource.replace('<img src=x>','<img src=y>')),other=reviewed('changed',replacement,'application/json');
  assert.equal(replacement.byteLength,bytes.byteLength);assert.notEqual(other.digest,r.digest);
  const change=db.prepare('UPDATE main.artifact_intake_v1 SET content=?,digest=?').run(replacement,other.digest);assert.equal(change.changes,1);
  const before=db.prepare('SELECT * FROM main.artifact_intake_v1').all();
  assert.throws(()=>bound.readWorkbook(receipt,selectedWorkbook,permitWorkbook),/unavailable/i);
  assert.equal(bound.committedReceipt(r),null);assert.deepEqual(db.prepare('SELECT * FROM main.artifact_intake_v1').all(),before);
 }finally{bound.disconnect();try{db.close();}finally{rmSync(directory,{recursive:true,force:true});}}
});
