import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawn,spawnSync} from "node:child_process";
import {DatabaseSync} from "node:sqlite";
import {fileURLToPath} from "node:url";
import {LeaseAuthority,type Lease} from "./authority.ts";
import {connect,setup,scope,e1,e2,step} from "./fixture.ts";
const child=fileURLToPath(new URL("./child.ts",import.meta.url));
function fixture(t:{after:(fn:()=>void)=>void}) {
  const home=mkdtempSync(join(tmpdir(),"nimmee-leases-")),path=join(home,"lease.sqlite");
  let now=100;
  const {db,authority:a}=connect(path,()=>now);
  setup(a);
  t.after(()=>{if(db.isOpen)db.close();rmSync(home,{recursive:true,force:true})});
  return {path,db,a,clock:(value:number)=>now=value}
}

test("a durable single claim returns the same generation on retry; other executor/host cannot claim",t=>{
  const {a}=fixture(t);
  assert.equal(a.wakes(scope).length,1);
  a.queue(step);assert.equal(a.wakes(scope).length,1);
  assert.throws(()=>a.queue({...step,deadline:99_999}),/key_reused/);
  const l=a.claim(e1,step.run,step.step,step.dispatch);
  assert.equal(l.generation,1);assert.equal(l.expires,30_100);
  assert.deepEqual(a.claim(e1,step.run,step.step,step.dispatch),l);
  assert.throws(()=>a.claim(e2,step.run,step.step,step.dispatch),/not_claimable/);
  assert.throws(()=>a.claim({...e1,host:"other"},step.run,step.step,step.dispatch),/unavailable/);
  assert.deepEqual(a.wakes(scope),[]);
});
test("renewal uses authority time, expiry exclusive, and clock regression blocks",t=>{
  const {a,clock}=fixture(t);const l=a.claim(e1,step.run,step.step,step.dispatch);
  clock(10_000);assert.equal(a.heartbeat(l).expires,40_000);
  clock(9_999);assert.throws(()=>a.heartbeat(l),/clock_regression/);
  clock(40_000);assert.throws(()=>a.heartbeat(l),/stale_lease/);
  assert.throws(()=>a.complete(l,"c-1"),/stale_lease/);
});
test("recover expired known-safe work with a new dispatch and generation; original queue retry does not create another",t=>{
  const {a,clock}=fixture(t);const l=a.claim(e1,step.run,step.step,step.dispatch);
  assert.throws(()=>a.recover(scope,step.run,step.step,"next"),/lease_current/);
  clock(l.expires);
  assert.throws(()=>a.recover(scope,step.run,step.step,step.dispatch),/dispatch_reused/);
  assert.equal(a.recover(scope,step.run,step.step,"next"),"queued");
  a.queue(step);assert.equal(a.wakes(scope).length,1);
  assert.throws(()=>a.claim(e1,step.run,step.step,step.dispatch),/unavailable/);
  const fresh=a.claim(e2,step.run,step.step,"next");assert.equal(fresh.generation,2);
  assert.throws(()=>a.complete(l,"c-1"),/stale_lease/);
  clock(fresh.expires);
  assert.throws(()=>a.recover(scope,step.run,step.step,step.dispatch),/UNIQUE|constraint/i);
  assert.equal(a.inspect(scope,step.run,step.step).state,"running");
  assert.equal(a.recover(scope,step.run,step.step,"final-dispatch"),"queued");
});
test("checkpoint and outbox commit once; exact replay returns receipt, different ref denied",t=>{
  const {a}=fixture(t);const l=a.claim(e1,step.run,step.step,step.dispatch);
  assert.deepEqual(a.complete(l,"checkpoint"),{replay:false});
  assert.deepEqual(a.complete(l,"checkpoint"),{replay:true});
  assert.throws(()=>a.complete(l,"changed"),/key_reused/);
  assert.deepEqual(a.wakes(scope).map(x=>x.kind),["checkpoint"]);
  assert.throws(()=>a.acknowledgeCheckpoint(scope,step.dispatch,2),/unavailable/);
  a.acknowledgeCheckpoint(scope,step.dispatch,1);a.acknowledgeCheckpoint(scope,step.dispatch,1);
  assert.deepEqual(a.wakes(scope),[]);
  assert.equal(a.inspect(scope,step.run,step.step).checkpoint,"checkpoint");
  a.revoke(e1);assert.throws(()=>a.complete(l,"checkpoint"),/unavailable/);
});
test("unknown mutation blocks checkpoint and retry; also blocks another step of the same run",t=>{
  const {a,clock}=fixture(t);const l=a.claim(e1,step.run,step.step,step.dispatch);
  a.queue({...step,step:"later",dispatch:"later"});a.markUncertain(l);
  assert.throws(()=>a.complete(l,"checkpoint"),/reconciliation_required/);
  assert.throws(()=>a.heartbeat(l),/reconciliation_required/);
  assert.throws(()=>a.claim(e2,step.run,"later","later"),/run_occupied/);
  clock(l.expires);
  assert.equal(a.recover(scope,step.run,step.step,"next"),"reconcile");
  assert.throws(()=>a.claim(e2,step.run,step.step,"next"),/unavailable/);
  assert.throws(()=>a.claim(e2,step.run,"later","later"),/run_occupied/);
  assert.equal(a.inspect(scope,step.run,step.step).uncertain,1);
});
test("executor revocation and capability mismatch fence callbacks; different workspace remains isolated",t=>{
  const {a}=fixture(t);const l=a.claim(e1,step.run,step.step,step.dispatch);
  assert.throws(()=>a.heartbeat({...l,executor:{...e1,capability:2}}),/unavailable/);
  a.revoke(e1);assert.throws(()=>a.heartbeat(l),/unavailable/);
  assert.equal(a.recover(scope,step.run,step.step,"after-revoke"),"queued");
  assert.throws(()=>a.registerExecutor(e1),/unavailable/);
  const other={...scope,workspace:"other-workspace"};a.registerWorkspace(other);
  a.registerExecutor({...e2,scope:other});a.queue({...step,scope:other});
  assert.equal(a.claim({...e2,scope:other},step.run,step.step,step.dispatch).executor.scope.workspace,"other-workspace");
  assert.equal(a.inspect(scope,step.run,step.step).dispatch,"after-revoke");
  a.advanceEpoch(scope,2);assert.throws(()=>a.inspect(scope,step.run,step.step),/unavailable/);
  assert.throws(()=>a.heartbeat(l),/unavailable/);
  assert.deepEqual(a.wakes({...scope,epoch:2}),[]);
});
test("run slot releases only at completed checkpoint and expired queued wake is consumed",t=>{
  const {a,clock}=fixture(t);
  a.queue({...step,step:"next",dispatch:"next",deadline:500});
  const l=a.claim(e1,step.run,step.step,step.dispatch);
  assert.throws(()=>a.claim(e2,step.run,"next","next"),/run_occupied/);
  a.complete(l,"checkpoint");const k=a.claim(e2,step.run,"next","next");
  assert.equal(k.expires,500);
  clock(500);assert.equal(a.recover(scope,step.run,"next","retry"),"expired");
  a.queue({...step,run:"other",dispatch:"other",deadline:600});
  clock(600);assert.equal(a.recover(scope,"other",step.step,"no-replay"),"expired");
  assert.ok(a.wakes(scope).every(x=>x.kind==="checkpoint"));
});
test("outbox constraint failure is atomic for enqueue/checkpoint",t=>{
  const {a,db}=fixture(t);
  db.exec("CREATE TRIGGER fail_claim BEFORE INSERT ON outbox WHEN NEW.kind='claim' BEGIN SELECT RAISE(ABORT,'fixture_failure'); END;");
  assert.throws(()=>a.queue({...step,run:"new-run",dispatch:"new-dispatch"}),/fixture_failure/);
  assert.throws(()=>a.inspect(scope,"new-run",step.step),/unavailable/);
  db.exec("DROP TRIGGER fail_claim; CREATE TRIGGER fail_checkpoint BEFORE INSERT ON outbox WHEN NEW.kind='checkpoint' BEGIN SELECT RAISE(ABORT,'fixture_failure'); END;");
  const l=a.claim(e1,step.run,step.step,step.dispatch);assert.throws(()=>a.complete(l,"c-1"),/fixture_failure/);
  assert.equal(a.inspect(scope,step.run,step.step).state,"running");
  db.exec("DROP TRIGGER fail_checkpoint");assert.deepEqual(a.complete(l,"c-1"),{replay:false});
});
test("malformed inputs and incompatible pre-existing database fail closed",t=>{
  const {a}=fixture(t);
  assert.throws(()=>a.queue({...step,dispatch:"../bad"}),/invalid_step/);
  assert.throws(()=>a.claim({...e1,capability:0},step.run,step.step,step.dispatch),/invalid_executor/);
  const other=new DatabaseSync(":memory:");try {
    other.exec("CREATE TABLE foreign_data(id)");
    assert.throws(()=>new LeaseAuthority(other,()=>100),/incompatible_database/);
    assert.ok(other.prepare("SELECT * FROM foreign_data").all().length===0);
  }finally{other.close();}
});
test("a legal foreign table beginning sqlite without underscore is never initialized over",()=>{
  const db=new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE sqliteMetadata(label TEXT NOT NULL); INSERT INTO sqliteMetadata VALUES('synthetic-preserve');");
    assert.throws(()=>new LeaseAuthority(db,()=>100),/incompatible_database/);
    assert.equal(db.prepare("SELECT label FROM sqliteMetadata").get()?.label,"synthetic-preserve");
    assert.equal(db.prepare("PRAGMA application_id").get()?.application_id,0);
    assert.equal(db.prepare("PRAGMA user_version").get()?.user_version,0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table'").get()?.n,1);
  } finally {db.close();}
});
test("foreign attached database, namesake schema, or added object on reopening are not an owned database",()=>{
  const db=new DatabaseSync(":memory:");
  try {
    db.exec("ATTACH ':memory:' AS foreign_store");
    assert.throws(()=>new LeaseAuthority(db,()=>100),/private_database_required/);
    db.exec("DETACH foreign_store");
    new LeaseAuthority(db,()=>100);
    db.exec("CREATE TABLE extra(label TEXT); INSERT INTO extra VALUES('synthetic-preserve')");
    assert.throws(()=>new LeaseAuthority(db,()=>100),/incompatible_database/);
    assert.equal(db.prepare("SELECT label FROM extra").get()?.label,"synthetic-preserve");
  } finally {db.close();}
});
function runChild(path:string,id:string):Promise<{ok:boolean;lease?:Lease;reason?:string}> {
  return new Promise((resolve,reject)=>{
    const proc=spawn(process.execPath,[child,path,id,"claim"],{stdio:["ignore","pipe","pipe"]});
    let out="",err="";
    proc.stdout.on("data",x=>out+=x);proc.stderr.on("data",x=>err+=x);
    const timeout=setTimeout(()=>proc.kill(),8000);
    proc.on("error",e=>{clearTimeout(timeout);reject(e)});
    proc.on("close",code=>{clearTimeout(timeout);if(code!==0)reject(Error(err||"child_failed"));else try{resolve(JSON.parse(out))}catch(e){reject(e)}});
  });
}
test("two independent OS processes racing for the same SQLite run can obtain only one owner", async t=>{
  const {a,path}=fixture(t);
  const rs=await Promise.all([runChild(path,"a"),runChild(path,"b")]);assert.equal(rs.filter(x=>x.ok).length,1);
  assert.equal(rs.filter(x=>x.reason==="not_claimable").length,1);
  assert.equal(a.inspect(scope,step.run,step.step).generation,1);
});
test("claim and checkpoint survive deliberate subprocess death before response delivery",t=>{
  const {db,path}=fixture(t);db.close();
  assert.equal(spawnSync(process.execPath,[child,path,"a","lost-result"],{timeout:8000}).status,37);
  let c=connect(path,()=>100);try {
    const l=c.authority.claim(e1,step.run,step.step,step.dispatch);assert.equal(l.generation,1);
    assert.equal(c.authority.wakes(scope).length,0);
  }finally{c.db.close();}
  assert.equal(spawnSync(process.execPath,[child,path,"a","lost-checkpoint"],{timeout:8000}).status,38);
  c=connect(path,()=>101);try {
    assert.equal(c.authority.inspect(scope,step.run,step.step).checkpoint,"checkpoint-1");
    assert.equal(c.authority.wakes(scope).length,1);
    const l:Lease={executor:e1,run:step.run,step:step.step,dispatch:step.dispatch,generation:1,expires:30_100};
    assert.deepEqual(c.authority.complete(l,"checkpoint-1"),{replay:true});
    assert.equal(c.authority.wakes(scope).length,1);
  }finally{c.db.close();}
});
function leaseBusinessRows(db:DatabaseSync) {
  return {
    workspaces:db.prepare("SELECT * FROM workspace ORDER BY rowid").all(),
    executors:db.prepare("SELECT * FROM executor ORDER BY rowid").all(),
    steps:db.prepare("SELECT * FROM step ORDER BY rowid").all(),
    outbox:db.prepare("SELECT * FROM outbox ORDER BY rowid").all(),
  };
}
const expiryDenials:readonly {name:string;reason:RegExp;reject:(a:LeaseAuthority,l:Lease)=>unknown}[]=[
  {name:"heartbeat",reason:/stale_lease/,reject:(a,l)=>a.heartbeat(l)},
  {name:"claim",reason:/not_claimable/,reject:(a,l)=>a.claim(l.executor,l.run,l.step,l.dispatch)},
  {name:"markUncertain",reason:/stale_lease/,reject:(a,l)=>a.markUncertain(l)},
  {name:"complete",reason:/stale_lease/,reject:(a,l)=>a.complete(l,"expired-checkpoint")},
  {name:"recover",reason:/dispatch_reused/,reject:(a,l)=>a.recover(scope,l.run,l.step,l.dispatch)},
  {name:"queue",reason:/deadline/,reject:(a,l)=>a.queue({...step,run:"expired-new-run",dispatch:"expired-new-dispatch",deadline:l.expires})},
];
for(const denial of expiryDenials) {
  test(`${denial.name} rejection persists the clock without business writes across reopen`,t=>{
    const {a,db,path,clock}=fixture(t);
    const original=a.claim(e1,step.run,step.step,step.dispatch);
    clock(10_000);
    const lease=a.heartbeat(original);
    assert.equal(lease.expires,40_000);
    const before=leaseBusinessRows(db);
    clock(lease.expires);
    assert.throws(()=>denial.reject(a,lease),denial.reason);
    assert.deepEqual(leaseBusinessRows(db),before);
    db.close();
    let now=lease.expires-1;
    const resumed=connect(path,()=>now);
    try {
      const b=resumed.authority;
      assert.throws(()=>b.heartbeat(lease),/clock_regression/);
      assert.equal(resumed.db.prepare("SELECT ms FROM clock WHERE singleton=1").get()?.ms,lease.expires);
      assert.deepEqual(leaseBusinessRows(resumed.db),before);
      for(const invalid of [-1,1.5,Number.NaN,Number.MAX_SAFE_INTEGER]) {
        now=invalid;
        assert.throws(()=>b.heartbeat(lease),/invalid_clock/);
        assert.equal(resumed.db.prepare("SELECT ms FROM clock WHERE singleton=1").get()?.ms,lease.expires);
        assert.deepEqual(leaseBusinessRows(resumed.db),before);
      }
      now=lease.expires;
      assert.throws(()=>b.heartbeat(lease),/stale_lease/);
      assert.equal(b.recover(scope,lease.run,lease.step,"after-expiry"),"queued");
      const fresh=b.claim(e2,lease.run,lease.step,"after-expiry");
      assert.equal(fresh.generation,lease.generation+1);
      assert.throws(()=>b.heartbeat(lease),/stale_lease/);
    }finally{resumed.db.close()}
  });
}
test("storage refusal rolls back both the business operation and clock observation",t=>{
  const {a,db,path,clock}=fixture(t);
  const lease=a.claim(e1,step.run,step.step,step.dispatch);
  const before=leaseBusinessRows(db);
  const floor=db.prepare("SELECT ms FROM clock WHERE singleton=1").get()?.ms;
  const observed=1000;
  clock(observed);
  db.exec("CREATE TRIGGER fail_storage_checkpoint BEFORE INSERT ON outbox WHEN NEW.kind='checkpoint' BEGIN SELECT RAISE(ABORT,'fixture_storage_refusal'); END;");
  assert.throws(()=>a.complete(lease,"checkpoint"),/fixture_storage_refusal/);
  assert.equal(db.isTransaction,false);
  assert.deepEqual(leaseBusinessRows(db),before);
  assert.equal(db.prepare("SELECT ms FROM clock WHERE singleton=1").get()?.ms,floor);
  db.exec("DROP TRIGGER fail_storage_checkpoint");
  db.close();
  const resumed=connect(path,()=>observed);
  try {
    assert.deepEqual(leaseBusinessRows(resumed.db),before);
    assert.equal(resumed.db.prepare("SELECT ms FROM clock WHERE singleton=1").get()?.ms,floor);
    assert.deepEqual(resumed.authority.complete(lease,"checkpoint"),{replay:false});
    assert.equal(resumed.db.prepare("SELECT ms FROM clock WHERE singleton=1").get()?.ms,observed);
    assert.deepEqual(resumed.authority.complete(lease,"checkpoint"),{replay:true});
    assert.equal(resumed.authority.wakes(scope).length,1);
  }finally{resumed.db.close()}
});
