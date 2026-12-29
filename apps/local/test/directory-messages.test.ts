import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LocalJournal } from '../src/journal.ts';
import { JournalError } from '../src/database.ts';
const denied=(code:string)=>(error:unknown)=>error instanceof JournalError&&error.code===code;
const base={workspace:'workspace',owner:'owner-a',thread:'room-a',agent:'same-agent'};
const member=(id:string,text=id,agent=base.agent)=>({id,parts:[{kind:'text',text}],mentions:[agent]});
function fixture(f:(a:LocalJournal,b:LocalJournal,db:DatabaseSync)=>void):void {
    const dir=mkdtempSync(join(tmpdir(),'nimmee-directory-messages-'));
    const file=join(dir,'a.sqlite'), a=new LocalJournal(file,base.workspace,base.owner), b=new LocalJournal(join(dir,'b.sqlite'),base.workspace,'owner-b'), db=new DatabaseSync(file);
    try{f(a,b,db);}finally{db.close();b.close();a.close();rmSync(dir,{recursive:true,force:true});}
}
test('directory read has only actual accepted member text for exact same-agent room and owner; empty rooms stay empty',()=>fixture((a,b,db)=>{
    a.create(base.thread,'key-a',member('message-a','  original\n  '));
    a.create('room-b','key-b',member('message-b'));
    a.create(base.thread,'key-agent',member('other-agent','hidden','other-agent'));
    b.create(base.thread,'key-other',member('other-owner'));
    const snapshot=()=>['run','events','command_receipt','binding'].map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all());
    const before=snapshot();
    const page=a.directoryMessagePage(base);
    assert.equal(page.messages.length,1);
    assert.deepEqual({...page.messages[0],createdAt:null,status:{...page.messages[0].status,changedAt:null}},{messageId:'message-a',author:'member',text:'  original\n  ',createdAt:null,status:{state:'queued',changedAt:null}});
    assert.equal(page.messages[0].createdAt,page.messages[0].status.changedAt);
    assert.equal(page.nextCursor,null);
    assert.deepEqual(a.directoryMessagePage({...base,thread:'empty'}).messages,[]);
    assert.equal(a.directoryMessagePage({...base,thread:'room-b'}).messages[0].messageId,'message-b');
    assert.throws(()=>a.directoryMessagePage({...base,owner:'owner-b'}),denied('not_found'));
    assert.throws(()=>a.directoryMessagePage({...base,workspace:'other'}),denied('not_found'));
    assert.equal(b.directoryMessagePage({...base,owner:'owner-b'}).messages[0].messageId,'other-owner');
    assert.deepEqual(snapshot(),before);
}));
test('anchored keyset ignores later append and rejects nonmax metadata drift',()=>fixture((a,_b,db)=>{
    for(let i=1;i<=23;i++)a.create(base.thread,'key-'+i,member('message-'+i));
    const first=a.directoryMessagePage(base);
    assert.equal(first.messages.length,20);assert.ok(first.nextCursor);
    assert.equal(first.messages[0].messageId,'message-23');
    a.create(base.thread,'new-key',member('new-message'));
    assert.deepEqual(a.directoryMessagePage(base,first.nextCursor).messages.map(m=>m.messageId),['message-3','message-2','message-1']);
    db.prepare('UPDATE run SET message=? WHERE message=?').run('different','message-1');
    assert.throws(()=>a.directoryMessagePage(base,first.nextCursor),denied('version_conflict'));
}));
test('bad payload, v1 cause and oversized body are rejected before disclosure',()=>fixture((a,_b,db)=>{
    const run=a.create(base.thread,'key',member('message','original'));
    db.prepare('UPDATE run SET payload=? WHERE id=?').run('tampered',run.id);
    assert.throws(()=>a.directoryMessagePage(base),denied('projection_unavailable'));
    db.prepare('UPDATE run SET payload=? WHERE id=?').run('original',run.id);
    db.prepare('UPDATE events SET cause=? WHERE run_id=? AND version=1').run('other',run.id);
    assert.throws(()=>a.directoryMessagePage(base),denied('projection_unavailable'));
    db.prepare('UPDATE events SET cause=? WHERE run_id=? AND version=1').run('message',run.id);
    db.prepare('UPDATE run SET payload=? WHERE id=?').run('x'.repeat(8193),run.id);
    assert.throws(()=>a.directoryMessagePage(base),denied('projection_unavailable'));
}));
test('JSON escape bound advances only past delivered messages',()=>fixture(a=>{
    const heavy='x'+'\u0000'.repeat(8191);
    for(let i=1;i<=6;i++)a.create(base.thread,'key-'+i,member('message-'+i,heavy));
    const found:string[]=[];let page=a.directoryMessagePage(base);
    for(let i=0;i<6;i++){
        assert.ok(Buffer.byteLength(JSON.stringify(page.messages))<=112*1024);
        found.push(...page.messages.map(m=>m.messageId));
        if(!page.nextCursor)break;
        page=a.directoryMessagePage(base,page.nextCursor);
    }
    assert.deepEqual(found,['message-6','message-5','message-4','message-3','message-2','message-1']);
}));
test('malformed UTF-8 and noncanonical creation witness fail closed',()=>fixture((a,_b,db)=>{
    const run=a.create(base.thread,'key',member('message','original'));
    db.prepare("UPDATE run SET payload=CAST(x'FF' AS TEXT) WHERE id=?").run(run.id);
    assert.throws(()=>a.directoryMessagePage(base),denied('projection_unavailable'));
    db.prepare('UPDATE run SET payload=? WHERE id=?').run('original',run.id);
    db.prepare("UPDATE events SET detail=CAST(x'FF' AS TEXT) WHERE run_id=? AND version=1").run(run.id);
    assert.throws(()=>a.directoryMessagePage(base),denied('projection_unavailable'));
    db.prepare('UPDATE events SET detail=? WHERE run_id=? AND version=1').run(JSON.stringify({taskId:run.id,agentId:base.agent,conversationId:base.thread})+' ',run.id);
    assert.throws(()=>a.directoryMessagePage(base),denied('projection_unavailable'));
}));
