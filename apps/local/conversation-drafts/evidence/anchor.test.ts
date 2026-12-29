import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {createHash} from 'node:crypto';
import {copyFileSync,constants,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {authorityFixture,connect,scope} from '../fixture.ts';

function scenario(t:TestContext){
  const authority=authorityFixture();
  t.after(()=>{authority.raw.fill(0);});
  const dir=mkdtempSync(join(tmpdir(),'nimmee-draft-stage-'));
  let anchor=join(mkdtempSync(join(tmpdir(),'nimmee-draft-anchor-')),'receipt.sqlite');
  const live=join(dir,'live.sqlite');
  function anchored<T>(action:(db:DatabaseSync)=>T){
    const db=new DatabaseSync(anchor);
    try{return action(db);}finally{db.close();}
  }
  anchored(db=>db.exec("CREATE TABLE head(slot INTEGER PRIMARY KEY CHECK(slot=1), revision INTEGER NOT NULL, digest TEXT NOT NULL) STRICT; INSERT INTO head VALUES(1,0,'')"));
  function local<T>(path:string,action:(store:ReturnType<typeof connect>)=>T){
    const store=connect(path,authority.broker);
    try{return action(store);}finally{store.db.close();}
  }
  function copy(name:string){
    const path=join(dir,name);
    copyFileSync(live,path,constants.COPYFILE_EXCL);
    return path;
  }
  function inspect(path:string){
    return local(path,({cache,db})=>{
      const value=cache.read(scope);
      if(!value)throw Error('Missing stage');
      const rows=db.prepare(`SELECT d.scope_hash,d.key_id,d.revision,hex(d.nonce) AS iv,
        hex(d.cipher) AS ciphertext,hex(d.tag) AS tag,r.receipt_hash,r.command_hash,r.result_hash,r.cleared
        FROM draft d JOIN receipt r USING(scope_hash,key_id,revision)`).all();
      if(rows.length!==1||rows[0].revision!==value.revision)throw Error('Ambiguous stage');
      const digest=createHash('sha256').update(JSON.stringify(rows[0])).digest('hex');
      return {value,digest};
    });
  }
  function commit(path:string,expected:number,previous:string){
    const {value,digest}=inspect(path);
    if(value.revision!==expected+1||!authority.broker.current(scope,'write'))return false;
    return anchored(db=>db.prepare('UPDATE head SET revision=?,digest=? WHERE slot=1 AND revision=? AND digest=?')
      .run(value.revision,digest,expected,previous).changes===1);
  }
  function recover(path:string,beforeDisclosure=()=>{}){
    const {value,digest}=inspect(path);
    const key=authority.broker.key(scope);
    beforeDisclosure();
    const match=anchored(db=>db.prepare('SELECT 1 FROM head WHERE slot=1 AND revision=? AND digest=?').get(value.revision,digest));
    if(!match||!authority.broker.current(scope,'read')||!key||authority.broker.key(scope)!==key)throw Error('Recovery unavailable');
    return value;
  }
  local(live,({cache})=>cache.save(scope,null,'first synthetic draft','first-operation'));
  assert.equal(commit(live,0,''),true);
  const prior=inspect(live).digest;
  function missingHead(){
    anchor=join(mkdtempSync(join(tmpdir(),'nimmee-empty-anchor-')),'empty.sqlite');
    anchored(db=>db.exec("CREATE TABLE head(slot INTEGER PRIMARY KEY, revision INTEGER NOT NULL, digest TEXT NOT NULL) STRICT"));
  }
  return {authority,live,local,copy,commit,recover,prior,missingHead};
}

test('only the anchored encrypted stage survives reopen and conflicting writers',t=>{
  const {live,local,copy,commit,recover,prior}=scenario(t);
  const old=copy('old.sqlite'),peer=copy('peer.sqlite');
  local(live,({cache})=>cache.save(scope,1,'second synthetic draft','second-operation'));
  local(peer,({cache})=>cache.save(scope,1,'competing draft','peer-operation'));
  assert.throws(()=>recover(live),/Recovery unavailable/);
  assert.equal(recover(old).revision,1);
  assert.equal(commit(live,1,prior),true);
  assert.equal(commit(peer,1,prior),false);
  assert.equal(recover(live).revision,2);
  assert.equal(local(old,({cache})=>cache.read(scope)?.revision),1);
  assert.throws(()=>recover(old),/Recovery unavailable/);
  assert.throws(()=>recover(peer),/Recovery unavailable/);
});

test('a clear receipt prevents restored content and missing authority never recreates a head',t=>{
  const {live,local,copy,commit,recover,prior,missingHead}=scenario(t);
  const old=copy('old.sqlite');
  local(live,({cache})=>cache.clear(scope,1,'clear-operation'));
  assert.equal(commit(live,1,prior),true);
  assert.equal(recover(live).text,null);
  assert.throws(()=>recover(old),/Recovery unavailable/);
  missingHead();
  assert.throws(()=>recover(live),/Recovery unavailable/);
  assert.equal(commit(old,0,''),false);
});

test('scope drift, revoked writes and revocation before disclosure refuse recovery',t=>{
  const {authority,live,local,copy,commit,recover,prior}=scenario(t);
  const old=copy('old.sqlite');
  local(live,({cache})=>cache.save(scope,1,'next synthetic draft','next-operation'));
  authority.setReadOnly(true);
  assert.equal(commit(live,1,prior),false);
  authority.setReadOnly(false);
  assert.throws(()=>recover(old,()=>authority.setActive(false)),/Recovery unavailable/);
  authority.setActive(true);
  authority.setScope({...scope,epoch:2});
  assert.throws(()=>recover(old),/Draft cache unavailable/);
});

test('newer authority receipt during recovery withholds the old selection',t=>{
  const {live,local,copy,commit,recover,prior}=scenario(t);
  const old=copy('old.sqlite');
  local(live,({cache})=>cache.save(scope,1,'later text','later-operation'));
  assert.throws(()=>recover(old,()=>{
    assert.equal(commit(live,1,prior),true);
  }),/Recovery unavailable/);
  assert.equal(recover(live).revision,2);
});

test('loss or replacement of current key before disclosure withholds the draft',t=>{
  const {live,authority,recover}=scenario(t);
  assert.throws(()=>recover(live,()=>authority.setKey(null)),/Recovery unavailable/);
  authority.setKey(authority.original);
  assert.throws(()=>recover(live,()=>authority.setKey(authority.replacement('fixture-key-v2'))),/Recovery unavailable/);
});
