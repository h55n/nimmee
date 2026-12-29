import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { AgentProfiles, type Authority, type Commit, type Confirmation, type Permission, type Preview } from './index.ts';

const actor: Authority = { workspaceId: 'fixture-workspace-a', subjectId: 'fixture-user-a', authorizationRevision: 1, policyRevision: 1 };
const target: Authority = { ...actor, workspaceId: 'fixture-workspace-b' };
const other: Authority = { ...actor, subjectId: 'fixture-user-b' };
const clock = () => Date.parse('2026-12-01T10:00:00.000Z');
const initial = Object.freeze({ name: 'Research helper', job: 'Review public documents',
  instructions: 'Summarize confirmed details.\nFlag unclear evidence.', avatar: 'leaf', color: '#AACA11', backdrop: 'linen', notifications: 'all' });
const create = { kind: 'create', profile: initial };
const allow = (s: Authority) => [actor,target,other].some(x => x.workspaceId === s.workspaceId && x.subjectId === s.subjectId &&
  x.authorizationRevision === s.authorizationRevision && x.policyRevision === s.policyRevision);

function fixture() {
  const dir = mkdtempSync(join(tmpdir(),'nimmee-agent-profile-fixture-'));
  const file = join(dir,'profiles.sqlite'), approved = new Map<string, string>();
  let authorize: (s: Authority,p: Permission) => boolean = allow;
  const make = () => new AgentProfiles(file,{ clock, authorize:(s,p) => authorize(s,p),
    confirmReview: (proof: Confirmation) => approved.get(proof.reviewId) === proof.reviewDigest });
  let service = make();
  return {
    file, get service() { return service; },
    proof(p: Preview, key: string, reviewId = 'review-' + key) {
      approved.set(reviewId,p.digest); return { key, digest: p.digest, reviewId };
    },
    authorization(value: typeof authorize) { authorize = value; },
    reopen() { service.close(); service = make(); },
    cleanup() { service.close(); rmSync(dir,{ recursive:true,force:true }); },
  };
}

function seeded(f: ReturnType<typeof fixture>) {
  const preview = f.service.preview(actor,create);
  return f.service.apply(actor,create,f.proof(preview,'seed'));
}

function count(file: string, table: 'agent'|'version'|'receipt'): number {
  const db = new DatabaseSync(file);
  try { return Number(db.prepare('SELECT count(*) AS count FROM ' + table).get()?.count); }
  finally { db.close(); }
}

function child(file: string, wanted: unknown, proof: { key:string; digest:string; reviewId:string },
  mode: 'normal'|'pending-exit'|'committed-exit'): Promise<{ code: number | null; data: string; stderr: string }> {
  const uri = new URL('./index.ts',import.meta.url).href, storage = new URL('./store.ts',import.meta.url).href;
  const script = `
    import {AgentProfiles} from ${JSON.stringify(uri)};
    import {ProfileDatabase} from ${JSON.stringify(storage)};
    const actor=${JSON.stringify(actor)}, request=${JSON.stringify(wanted)}, proof=${JSON.stringify(proof)}, mode=${JSON.stringify(mode)};
    const store = new AgentProfiles(process.argv[1], {
      authorize: s => Object.keys(actor).every(k=>actor[k]===s[k]),
      confirmReview: p => p.reviewDigest===proof.digest && p.reviewId===proof.reviewId,
      clock: () => ${clock()},
    });
    if (mode==='pending-exit') {
      const orig=ProfileDatabase.prototype.run;
      ProfileDatabase.prototype.run=function(sql,...params) {
        const n=orig.call(this,sql,...params);
        if (sql.startsWith('INSERT INTO receipt')) process.exit(73);
        return n;
      }
    }
    process.stdin.once('data', () => {
      let result;
      try { result=store.apply(actor,request,proof); }
      catch(e) { result={error:e.message}; }
      if (mode==='committed-exit' && !result.error) process.exit(74);
      process.stdout.write(JSON.stringify(result),() => process.exit(0));
    });
  `;
  return new Promise((resolve,reject)=>{
    const p=spawn(process.execPath,['--input-type=module','-e',script,file],{stdio:['pipe','pipe','pipe'],timeout:10_000});
    let data='',stderr='';
    p.stdout.setEncoding('utf8').on('data',s=>{data+=s;});
    p.stderr.setEncoding('utf8').on('data',s=>{stderr+=s;});
    p.on('error',reject).on('close',code=>resolve({code,data,stderr}));
    p.stdin.on('error',reject);p.stdin.end('proceed');
  });
}

test('preview persists nothing; explicit exact review creates one private profile without starting a process', () => {
  const f = fixture();
  try {
    assert.throws(() => f.service.preview(other,{ kind:'create',profile:{ ...initial,token:'not-a-profile-field' } }), /invalid_fields/);
    const p = f.service.preview(actor,create);
    assert.equal(p.profile.color,'#aaca11');
    assert.equal(p.expected,null);
    assert.deepEqual([count(f.file,'agent'),count(f.file,'version'),count(f.file,'receipt')],[0,0,0]);
    assert.throws(() => f.service.apply(actor,create,{ key:'cmd',digest:p.digest,reviewId:'not-approved' }), /review_required/);
    assert.deepEqual([count(f.file,'agent'),count(f.file,'version'),count(f.file,'receipt')],[0,0,0]);
    const result = f.service.apply(actor,create,f.proof(p,'cmd'));
    assert.match(result.id,/^[0-9a-f-]{36}$/);
    assert.deepEqual(f.service.get(actor,result.id),{ id:result.id,revision:1,profile:p.profile,savedAt:'2026-12-01T10:00:00.000Z' });
    assert.throws(() => f.service.get(other,result.id), /agent_not_found/);
    assert.throws(() => f.service.get(target,result.id), /agent_not_found/);
  } finally { f.cleanup(); }
});

test('edited proposal or changed policy cannot reuse an earlier review', () => {
  const f = fixture();
  try {
    const result=seeded(f), command={kind:'edit',id:result.id,expected:1,profile:{...initial,name:'New display name'}};
    const proof=f.proof(f.service.preview(actor,command),'edit');
    const changed={...command,profile:{...command.profile,job:'Unreviewed label'}};
    assert.throws(()=>f.service.apply(actor,changed,proof),/preview_changed/);
    const next={...actor,policyRevision:2};
    f.authorization(s=>s.policyRevision===2 && s.authorizationRevision===1);
    assert.throws(()=>f.service.apply(actor,command,proof),/not_authorized/);
    assert.throws(()=>f.service.apply(next,command,proof),/preview_changed/);
    const p2=f.service.preview(next,command);
    assert.notEqual(p2.digest,proof.digest);
    const updated=f.service.apply(next,command,f.proof(p2,'edit2'));
    assert.equal(updated.revision,2);
    assert.equal(f.service.get(next,result.id).profile.job,initial.job);
  } finally { f.cleanup(); }
});

test('review requires trusted intent, and one approved identifier cannot create a second profile under a new key', () => {
  const f = fixture();
  try {
    const p=f.service.preview(actor,create), proof=f.proof(p,'once');
    const first=f.service.apply(actor,create,proof);
    assert.deepEqual(f.service.apply(actor,create,proof),{...first,replay:true});
    assert.throws(()=>f.service.apply(actor,create,{...proof,key:'new-key-same-review'}),/review_used/);
    const changed={...create,profile:{...initial,name:'New profile'}};
    assert.throws(()=>f.service.apply(actor,changed,proof),/key_reused/);
    assert.equal(count(f.file,'agent'),1);
    assert.equal(count(f.file,'receipt'),1);
  } finally { f.cleanup(); }
});

test('reopen replays a committed receipt before stale revision, after current authorization', () => {
  const f = fixture();
  try {
    const seed=seeded(f);
    const edit1={kind:'edit',id:seed.id,expected:1,profile:{...initial,name:'Edit one'}};
    const proof1=f.proof(f.service.preview(actor,edit1),'first-edit');
    const one=f.service.apply(actor,edit1,proof1);
    const edit2={kind:'edit',id:seed.id,expected:2,profile:{...initial,name:'Edit two'}};
    f.service.apply(actor,edit2,f.proof(f.service.preview(actor,edit2),'second-edit'));
    f.reopen();
    f.authorization(s=>s.authorizationRevision===2 && s.policyRevision===3 && s.workspaceId===actor.workspaceId &&
      s.subjectId===actor.subjectId);
    assert.throws(()=>f.service.apply(actor,edit1,proof1),/not_authorized/);
    const current={...actor,authorizationRevision:2,policyRevision:3};
    assert.deepEqual(f.service.apply(current,edit1,proof1),{...one,replay:true});
    assert.throws(()=>f.service.preview(current,edit1),/stale_revision/);
    assert.equal(f.service.get(current,seed.id).revision,3);
    assert.deepEqual(f.service.history(current,seed.id,1,1).map(x=>x.profile.name),['Edit one']);
    assert.deepEqual(f.service.history(current,seed.id,2,1).map(x=>x.profile.name),['Edit two']);
  } finally { f.cleanup(); }
});

test('duplicate requires separate source and destination roles, and copies only approved configuration', () => {
  const f = fixture();
  try {
    const src=seeded(f), copy={kind:'duplicate',sourceId:src.id,expected:1,name:'Reviewed copy',copyInstructions:false};
    assert.throws(()=>f.service.preview(target,copy),/not_authorized/);
    assert.throws(()=>f.service.preview(actor,copy,actor),/not_authorized/);
    assert.throws(()=>f.service.preview(target,copy,other),/not_authorized/);
    const plan=f.service.preview(target,copy,actor);
    assert.equal(plan.sourceWorkspace,actor.workspaceId); assert.equal(plan.destinationWorkspace,target.workspaceId);
    assert.deepEqual(plan.profile,{...initial,name:'Reviewed copy',color:'#aaca11',instructions:'',notifications:'off'});
    const ack=f.proof(plan,'copy');
    assert.throws(()=>f.service.apply(target,{...copy,copyInstructions:true},ack,actor),/preview_changed/);
    const dup=f.service.apply(target,copy,ack,actor);
    assert.notEqual(dup.id,src.id);
    assert.deepEqual(f.service.history(target,dup.id).map(p=>p.profile),[plan.profile]);
    assert.throws(()=>f.service.get(actor,dup.id),/agent_not_found/);
    const withInstructions={...copy,copyInstructions:true,name:'Another reviewed copy'};
    const p2=f.service.preview(target,withInstructions,actor);
    assert.equal(p2.profile.instructions,initial.instructions);
    const second=f.service.apply(target,withInstructions,f.proof(p2,'copy2'),actor);
    assert.equal(f.service.get(target,second.id).profile.instructions,initial.instructions);
  } finally { f.cleanup(); }
});

test('revoking source duplication permission blocks even a duplicate receipt replay', () => {
  const f=fixture();
  try {
    const src=seeded(f), copy={kind:'duplicate',sourceId:src.id,expected:1,name:'One copy',copyInstructions:false};
    const p=f.proof(f.service.preview(target,copy,actor),'copy');
    f.service.apply(target,copy,p,actor);
    f.authorization((s,op)=>allow(s) && op!=='duplicate-source');
    assert.throws(()=>f.service.apply(target,copy,p,actor),/not_authorized/);
    assert.equal(count(f.file,'agent'),2);
    assert.ok(f.service.get(actor,src.id));
  } finally { f.cleanup(); }
});

test('source changes invalidate duplication before any new profile or receipt is written', () => {
  const f=fixture();
  try {
    const src=seeded(f), copy={kind:'duplicate',sourceId:src.id,expected:1,name:'One copy',copyInstructions:true};
    const p=f.proof(f.service.preview(target,copy,actor),'copy');
    const edit={kind:'edit',id:src.id,expected:1,profile:{...initial,instructions:'New text'}};
    f.service.apply(actor,edit,f.proof(f.service.preview(actor,edit),'edit'));
    assert.throws(()=>f.service.apply(target,copy,p,actor),/stale_revision/);
    assert.equal(count(f.file,'agent'),1);
    assert.equal(count(f.file,'receipt'),2);
  } finally { f.cleanup(); }
});

test('concurrent independent creates with one review and different keys commit exactly one identity', async () => {
  const f=fixture();
  try {
    const proof=f.proof(f.service.preview(actor,create),'concurrent-create');
    const results=await Promise.all([child(f.file,create,proof,'normal'),
      child(f.file,create,{...proof,key:'another-key'},'normal')]);
    for (const r of results) assert.equal(r.code,0,r.stderr);
    const records=results.map(r=>JSON.parse(r.data));
    assert.equal(records.filter(x=>x.error==='review_used').length,1);
    assert.equal(records.filter(x=>x.revision===1 && !x.replay).length,1);
    assert.deepEqual([count(f.file,'agent'),count(f.file,'version'),count(f.file,'receipt')],[1,1,1]);
  } finally { f.cleanup(); }
});

test('independent competing editors get one revision and one stale result', async () => {
  const f=fixture();
  try {
    const src=seeded(f);
    const a={kind:'edit',id:src.id,expected:1,profile:{...initial,name:'One edit'}};
    const b={kind:'edit',id:src.id,expected:1,profile:{...initial,name:'Other edit'}};
    const proofA=f.proof(f.service.preview(actor,a),'edit-a'),proofB=f.proof(f.service.preview(actor,b),'edit-b');
    const results=await Promise.all([child(f.file,a,proofA,'normal'),child(f.file,b,proofB,'normal')]);
    for (const r of results) assert.equal(r.code,0,r.stderr);
    const records=results.map(r=>JSON.parse(r.data));
    assert.equal(records.filter(x=>x.error==='stale_revision').length,1);
    assert.equal(records.filter(x=>x.revision===2).length,1);
    assert.deepEqual(f.service.history(actor,src.id).map(v=>v.revision),[1,2]);
  } finally { f.cleanup(); }
});

test('process loss before commit rolls back all three records; lost response replays committed identity', async () => {
  const f=fixture();
  try {
    const proof=f.proof(f.service.preview(actor,create),'crash');
    const before=await child(f.file,create,proof,'pending-exit');
    assert.equal(before.code,73,before.stderr);
    f.reopen();
    assert.deepEqual([count(f.file,'agent'),count(f.file,'version'),count(f.file,'receipt')],[0,0,0]);
    const after=await child(f.file,create,proof,'committed-exit');
    assert.equal(after.code,74,after.stderr);
    f.reopen();
    const final: Commit=f.service.apply(actor,create,proof);
    assert.equal(final.replay,true);
    assert.equal(f.service.get(actor,final.id).profile.name,initial.name);
    assert.deepEqual([count(f.file,'agent'),count(f.file,'version'),count(f.file,'receipt')],[1,1,1]);
  } finally { f.cleanup(); }
});

test('append-only profile history protects prior saved configurations at the storage boundary', () => {
  const f=fixture();
  try {
    seeded(f);
    const db=new DatabaseSync(f.file);
    try {
      assert.throws(()=>db.exec("UPDATE version SET profile='{}'"),/immutable_revision/);
      assert.throws(()=>db.exec('DELETE FROM version'),/immutable_revision/);
    } finally { db.close(); }
    assert.equal(count(f.file,'version'),1);
  } finally { f.cleanup(); }
});

test('foreign schema and marker lookalike are refused without mutations', () => {
  const dir=mkdtempSync(join(tmpdir(),'nimmee-agent-profile-foreign-'));
  try {
    for(const [name,app,version] of [['other',0,0],['marker-lookalike',0x4e505246,1]] as const){
      const file=join(dir,name+'.sqlite'),db=new DatabaseSync(file);
      db.exec(`PRAGMA application_id=${app}; PRAGMA user_version=${version};
        CREATE TABLE sqliteMetadata (note TEXT); INSERT INTO sqliteMetadata VALUES ('fixture-only');`);
      db.close();
      assert.throws(()=>new AgentProfiles(file,{authorize:allow,confirmReview:()=>false}),/unrecognized_database/);
      const check=new DatabaseSync(file);
      try {
        assert.equal(check.prepare('SELECT note FROM sqliteMetadata').get()?.note,'fixture-only');
        assert.equal(check.prepare('PRAGMA application_id').get()?.application_id,app);
        assert.equal(check.prepare('PRAGMA user_version').get()?.user_version,version);
        assert.equal(check.prepare('PRAGMA journal_mode').get()?.journal_mode,'delete');
      } finally { check.close(); }
    }
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('strict validation rejects extra authorization fields, malformed controls and unsafe input sizes', () => {
  const f=fixture();
  try {
    for(const malformed of [{...create,workspaceId:'not-trusted'}, {...create,profile:{...initial,avatar:'https://example.test/avatar'}},
      {...create,profile:{...initial,instructions:'instruction\0hidden'}}, {...create,profile:{...initial,instructions:'i'.repeat(16385)}},
      {...create,profile:{...initial,color:'#ababab\n'}}, {...create,profile:{...initial,name:' '}}])
      assert.throws(()=>f.service.preview(actor,malformed),/invalid_/);
    const src=seeded(f);
    assert.throws(()=>f.service.history(actor,src.id,0,65),/invalid_integer/);
    assert.throws(()=>f.service.history(actor,'\ud800'),/invalid_id/);
    assert.throws(()=>f.service.apply(actor,create,{ key:'k',digest:'none',reviewId:'r' }),/invalid_digest/);
    assert.equal(count(f.file,'agent'),1);
  } finally { f.cleanup(); }
});
