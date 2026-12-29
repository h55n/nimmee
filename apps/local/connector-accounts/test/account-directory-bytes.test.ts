import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {openConnectorAccountMetadata,type ConnectorAccountMetadata} from '../index.ts';
import {account,scope,harness,snapshot,refresh,choose} from './fixture.ts';

const linux={skip:process.platform!=='linux'};
function fixture(){
  const path=join(mkdtempSync(join(tmpdir(),'nimmee-account-directory-bytes-')),'accounts.sqlite'),broker=harness();
  broker.reply={status:'current',snapshot:snapshot(1,[account('alpha','connected',{label:'Synthetic café 😀 \ufffd'}),account('beta')])};
  let store:ConnectorAccountMetadata|null=openConnectorAccountMetadata(path,'create-new',broker.deps);function close(){const prior=store;store=null;prior?.close();}
  return {path,get store(){if(!store)throw new Error('Fixture closed');return store;},close,reopen(){close();store=openConnectorAccountMetadata(path,'open-existing',broker.deps);}};
}
function evidence(path:string){const db=new DatabaseSync(path,{readOnly:true});try{
  const rows=[db.prepare(`SELECT workspace_id,scope_key,revision,broker_revision,fingerprint,hex(CAST(accounts AS BLOB)) AS bytes,selection_state,selected_id,selected_account_revision,selected_status_revision,selected_broker_revision,selected_fingerprint FROM connector_directory ORDER BY workspace_id,scope_key`).all(),
    db.prepare('SELECT * FROM connector_account_watermark ORDER BY workspace_id,scope_key,account_id').all(),db.prepare('SELECT * FROM connector_preference_receipt ORDER BY workspace_id,scope_key,operation,request_key').all()];
  return {counts:rows.map(list=>list.length),hash:createHash('sha256').update(JSON.stringify(rows)).digest('hex')};
}finally{db.close();}}
function seed(f:ReturnType<typeof fixture>){
  assert.deepEqual(f.store.refresh(scope,refresh()),{status:'refreshed',revision:1});assert.deepEqual(f.store.select(scope,choose()),{status:'selected',revision:2});
  const current=f.store.display(scope);assert.equal(current.status,'snapshot');if(current.status!=='snapshot')return assert.fail();
  assert.equal(current.localRevision,2);assert.deepEqual(current.choice,{state:'selected',accountId:'alpha',accountRevision:1,statusRevision:1});assert.ok(current.accounts[0].label==='Synthetic café 😀 \ufffd');return current;
}
function malformedStorage(path:string,kind:'suffix'|'encoding'){
  const db=new DatabaseSync(path);try{
    const original=db.prepare('SELECT CAST(accounts AS BLOB) AS bytes FROM connector_directory').get()?.bytes;assert.ok(original instanceof Uint8Array);const prior=Buffer.from(original);let malformed:Buffer;
    if(kind==='suffix')malformed=Buffer.concat([prior,Buffer.from('\u0000trailing synthetic storage data','utf8')]);
    else{const marker=Buffer.from('\ufffd','utf8'),position=prior.indexOf(marker);assert.ok(position>=0);malformed=Buffer.concat([prior.subarray(0,position),Buffer.from([255]),prior.subarray(position+marker.length)]);}
    assert.ok(!malformed.equals(prior)&&malformed.length<=65536);assert.equal(Number(db.prepare('UPDATE connector_directory SET accounts=CAST(? AS TEXT)').run(malformed).changes),1);
    const actual=db.prepare('SELECT CAST(accounts AS BLOB) AS bytes FROM connector_directory').get();assert.ok(actual?.bytes instanceof Uint8Array&&Buffer.from(actual.bytes).equals(malformed));
    let driverTextMatchesOriginal:boolean|null=null;
    try{driverTextMatchesOriginal=db.prepare('SELECT accounts FROM connector_directory').get()?.accounts===prior.toString('utf8');}catch{driverTextMatchesOriginal=null;}
    return {driverTextMatchesOriginal};
  }finally{db.close();}
}
for(const kind of ['suffix','encoding'] as const)test('malformed stored directory '+kind+' must not expose or rewrite a valid-looking saved choice',linux,()=>{
  const f=fixture();try{seed(f);const valid=evidence(f.path);assert.deepEqual(valid.counts,[1,2,2]);f.close();const observation=malformedStorage(f.path,kind),corrupted=evidence(f.path);assert.deepEqual(corrupted.counts,valid.counts);assert.notEqual(corrupted.hash,valid.hash);
    f.reopen();const result=f.store.display(scope);assert.equal(result.status,'unavailable',`Malformed persisted directory must refuse; complete raw bytes changed, driver text matched prior ${observation.driverTextMatchesOriginal}`);
    assert.deepEqual(result,{status:'unavailable'});assert.deepEqual(f.store.refresh(scope,refresh('refused-refresh',2,1)),{status:'unavailable'});assert.deepEqual(f.store.select(scope,choose('alpha',2,'refused-select',1)),{status:'unavailable'});assert.deepEqual(evidence(f.path),corrupted);
    f.reopen();assert.deepEqual(f.store.display(scope),{status:'unavailable'});assert.deepEqual(evidence(f.path),corrupted);
  }finally{f.close();}
});
test('complete valid Unicode directory selection and exact receipts reopen unchanged',linux,()=>{
  const f=fixture();try{const selected=seed(f),before=evidence(f.path);f.reopen();assert.deepEqual(f.store.display(scope),selected);assert.deepEqual(f.store.refresh(scope,refresh()),{status:'refreshed',revision:1});assert.deepEqual(f.store.select(scope,choose()),{status:'selected',revision:2});assert.deepEqual(f.store.display(scope),selected);assert.deepEqual(evidence(f.path),before);
  }finally{f.close();}
});
