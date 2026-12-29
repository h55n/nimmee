import { DatabaseSync } from "node:sqlite";

export type Scope = Readonly<{ workspace: string; epoch: number }>;
export type Executor = Readonly<{ scope: Scope; id: string; host: string; capability: number }>;
export type Step = Readonly<{ scope: Scope; run: string; step: string; host: string; dispatch: string; deadline: number }>;
export type Lease = Readonly<{ executor: Executor; run: string; step: string; dispatch: string; generation: number; expires: number }>;
type Identity = { workspace: string; epoch: number; run: string; step: string };
type StepRow = Identity & { host: string; dispatch: string; deadline: number; state: string; generation: number; owner: string|null;
  capability: number|null; expires: number|null; uncertain: number; checkpoint: string|null };
export type Wake = Readonly<Identity & { dispatch: string; kind: "claim"|"checkpoint"; generation: number }>;
const application = 0x4e4c5345;
const leaseMs = 30_000;
const max = Number.MAX_SAFE_INTEGER;
const id = (x: unknown): x is string => typeof x === "string" && x.length>0 && x.length<=96 && !/[^A-Za-z0-9_-]/.test(x);
const integer = (x:unknown): x is number => typeof x==="number" && Number.isSafeInteger(x) && x>=0;
class LeaseDecisionError extends Error {}
function need(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new LeaseDecisionError(reason);
}
function validScope(s:Scope) { need(s && id(s.workspace) && integer(s.epoch) && s.epoch>0,"invalid_scope"); }
function validExecutor(e:Executor) {
  need(e && id(e.id) && id(e.host) && integer(e.capability) && e.capability>0,"invalid_executor"); validScope(e.scope);
}
function validStep(s:Step) {
  need(s && id(s.run)&&id(s.step)&&id(s.host)&&id(s.dispatch)&&integer(s.deadline),"invalid_step"); validScope(s.scope);
}
function validLease(l:Lease) {
  need(l && id(l.run)&&id(l.step)&&id(l.dispatch)&&integer(l.generation)&&l.generation>0&&integer(l.expires),"invalid_lease");
  validExecutor(l.executor);
}
const schema = `
CREATE TABLE workspace(id TEXT PRIMARY KEY, epoch INTEGER NOT NULL CHECK(epoch>0)) STRICT;
CREATE TABLE clock(singleton INTEGER PRIMARY KEY CHECK(singleton=1), ms INTEGER NOT NULL CHECK(ms>=0)) STRICT;
INSERT INTO clock VALUES(1,0);
CREATE TABLE executor(
 workspace TEXT NOT NULL REFERENCES workspace(id),epoch INTEGER NOT NULL,id TEXT NOT NULL,host TEXT NOT NULL,
 capability INTEGER NOT NULL CHECK(capability>0),active INTEGER NOT NULL CHECK(active IN(0,1)),PRIMARY KEY(workspace,epoch,id)
) STRICT;
CREATE TABLE step(
 workspace TEXT NOT NULL REFERENCES workspace(id), epoch INTEGER NOT NULL, run TEXT NOT NULL, step TEXT NOT NULL,
 host TEXT NOT NULL, dispatch TEXT NOT NULL, deadline INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN('queued','running','reconcile','complete','expired')),
 generation INTEGER NOT NULL CHECK(generation>=0),owner TEXT, capability INTEGER,expires INTEGER,
 uncertain INTEGER NOT NULL CHECK(uncertain IN(0,1)),checkpoint TEXT,
 PRIMARY KEY(workspace,epoch,run,step),UNIQUE(workspace,epoch,dispatch),
 FOREIGN KEY(workspace,epoch,owner) REFERENCES executor(workspace,epoch,id),
 CHECK ((state='running' AND owner IS NOT NULL AND capability IS NOT NULL AND expires IS NOT NULL)
 OR state<>'running')
) STRICT;
CREATE UNIQUE INDEX one_run_slot ON step(workspace,epoch,run) WHERE state IN('running','reconcile');
CREATE TABLE outbox(
 workspace TEXT NOT NULL, epoch INTEGER NOT NULL, run TEXT NOT NULL, step TEXT NOT NULL, dispatch TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN('claim','checkpoint')),generation INTEGER NOT NULL, consumed INTEGER NOT NULL CHECK(consumed IN(0,1)),
 PRIMARY KEY(workspace,epoch,dispatch,kind),FOREIGN KEY(workspace,epoch,run,step) REFERENCES step(workspace,epoch,run,step)
) STRICT;
CREATE INDEX due ON outbox(workspace,epoch,consumed);
`;

// Owns no file path or external effect. The trusted host supplies a dedicated connection. https://nodejs.org/api/sqlite.html#class-databasesync
// Keep the authoritative clock and identity inputs private. SQLite's current time comes from its VFS. https://sqlite.org/lang_datefunc.html
export class LeaseAuthority {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(db:DatabaseSync, authorityClock:()=>number) {
    this.#db=db;this.#now=authorityClock;
    need(db.prepare("PRAGMA database_list").all().every(x=>x.name==="main"),"private_database_required");
    this.#tx(() => {
      const aid=db.prepare("PRAGMA main.application_id").get()?.application_id;
      const version=db.prepare("PRAGMA main.user_version").get()?.user_version;
      const objects=db.prepare("SELECT name,sql FROM main.sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name").all();
      if(aid===application&&version===1){
        const expected=schema.split(";").map(x=>x.trim()).filter(x=>x.startsWith("CREATE ")).sort();
        const actual=objects.map(x=>x.sql).sort();
        need(actual.length===expected.length&&actual.every((x,i)=>x===expected[i]),"incompatible_database");
        return;
      }
      need(aid===0&&version===0&&objects.length===0,"incompatible_database");
      db.exec(schema);
      db.exec("PRAGMA main.application_id="+application+"; PRAGMA main.user_version=1");
    });
    db.exec("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=3000; PRAGMA main.journal_mode=WAL; PRAGMA main.synchronous=FULL;");
  }

  #tx<T>(fn:()=>T):T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {const r=fn();this.#db.exec("COMMIT");return r}
    catch(e){if(this.#db.isTransaction)this.#db.exec("ROLLBACK");throw e}
  }
  #timedTx<T>(fn:(now:number)=>T,check?:()=>void):T {
    const outcome=this.#tx(()=>{
      check?.();
      const now=this.#time();
      this.#db.exec("SAVEPOINT lease_operation");
      let value:T;
      try {value=fn(now)}
      catch(error){
        if(!(error instanceof LeaseDecisionError)||!this.#db.isTransaction)throw error;
        this.#db.exec("ROLLBACK TO SAVEPOINT lease_operation");
        this.#db.exec("RELEASE SAVEPOINT lease_operation");
        return {ok:false,error} as const;
      }
      this.#db.exec("RELEASE SAVEPOINT lease_operation");
      return {ok:true,value} as const;
    });
    if(!outcome.ok)throw outcome.error;
    return outcome.value;
  }
  #time():number {
    const x=this.#now();
    need(integer(x)&&x<=max-leaseMs,"invalid_clock");
    const floor=this.#db.prepare("SELECT ms FROM clock WHERE singleton=1").get()?.ms;
    need(typeof floor==="number"&&integer(floor)&&x>=floor,"clock_regression");
    this.#db.prepare("UPDATE clock SET ms=? WHERE singleton=1").run(x);
    return x;
  }
  #scope(s:Scope) {
    validScope(s);
    const r=this.#db.prepare("SELECT epoch FROM workspace WHERE id=?").get(s.workspace);
    need(r?.epoch===s.epoch,"unavailable");
  }
  #executor(e:Executor) {
    validExecutor(e);this.#scope(e.scope);
    const r=this.#db.prepare("SELECT host,capability,active FROM executor WHERE workspace=? AND epoch=? AND id=?").get(e.scope.workspace,e.scope.epoch,e.id);
    need(r?.host===e.host&&r.capability===e.capability&&r.active===1,"unavailable");
  }
  #row(s:Scope,run:string,step:string):StepRow {
    need(id(run)&&id(step),"invalid_step");this.#scope(s);
    const row=this.#db.prepare("SELECT * FROM step WHERE workspace=? AND epoch=? AND run=? AND step=?").get(s.workspace,s.epoch,run,step);
    need(row,"unavailable");return row as StepRow;
  }
  #lease(r:StepRow,e:Executor):Lease {
    if(r.expires===null)throw new Error("lease_missing");
    return {executor:{...e,scope:{...e.scope}},run:r.run,step:r.step,dispatch:r.dispatch,generation:r.generation,expires:r.expires};
  }
  #checkLease(l:Lease,now:number):StepRow {
    validLease(l);this.#executor(l.executor);
    const r=this.#row(l.executor.scope,l.run,l.step);
    need(r.state==="running"&&r.owner===l.executor.id&&r.capability===l.executor.capability&&r.host===l.executor.host&&
      r.dispatch===l.dispatch&&r.generation===l.generation&&r.expires!==null&&now<r.expires&&now<r.deadline,"stale_lease");
    return r;
  }
  #wake(r:Identity,dispatch:string,generation:number,kind:Wake["kind"]) {
    this.#db.prepare("INSERT INTO outbox(workspace,epoch,run,step,dispatch,kind,generation,consumed) VALUES(?,?,?,?,?,?,?,0)")
      .run(r.workspace,r.epoch,r.run,r.step,dispatch,kind,generation);
  }

  registerWorkspace(s:Scope) {
    validScope(s);this.#tx(() => {
      this.#db.prepare("INSERT INTO workspace VALUES(?,?) ON CONFLICT DO NOTHING").run(s.workspace,s.epoch);
      this.#scope(s);
    });
  }
  advanceEpoch(previous:Scope,next:number) {
    need(integer(next)&&next>previous.epoch,"invalid_epoch");
    this.#timedTx(()=>{this.#db.prepare("UPDATE workspace SET epoch=? WHERE id=?").run(next,previous.workspace)},()=>this.#scope(previous));
  }
  registerExecutor(e:Executor) {
    validExecutor(e);this.#tx(()=>{
      this.#scope(e.scope);this.#db.prepare("INSERT INTO executor VALUES(?,?,?,?,?,1) ON CONFLICT DO NOTHING")
        .run(e.scope.workspace,e.scope.epoch,e.id,e.host,e.capability);
      this.#executor(e);
    });
  }
  revoke(e:Executor) {
    this.#timedTx(()=>{this.#db.prepare("UPDATE executor SET active=0 WHERE workspace=? AND epoch=? AND id=?")
      .run(e.scope.workspace,e.scope.epoch,e.id)},()=>this.#executor(e));
  }
  queue(s:Step) {
    validStep(s);this.#timedTx(now=>{
      const old=this.#db.prepare("SELECT host,dispatch,deadline FROM step WHERE workspace=? AND epoch=? AND run=? AND step=?")
        .get(s.scope.workspace,s.scope.epoch,s.run,s.step);
      if(old){
        const initial=this.#db.prepare("SELECT dispatch FROM outbox WHERE workspace=? AND epoch=? AND run=? AND step=? AND kind='claim' AND generation=0")
          .get(s.scope.workspace,s.scope.epoch,s.run,s.step);
        need(old.host===s.host&&initial?.dispatch===s.dispatch&&old.deadline===s.deadline,"key_reused");return;
      }
      need(s.deadline>now,"deadline");
      this.#db.prepare("INSERT INTO step VALUES(?,?,?,?,?,?,?,'queued',0,NULL,NULL,NULL,0,NULL)")
        .run(s.scope.workspace,s.scope.epoch,s.run,s.step,s.host,s.dispatch,s.deadline);
      this.#wake({workspace:s.scope.workspace,epoch:s.scope.epoch,run:s.run,step:s.step},s.dispatch,0,"claim");
    },()=>this.#scope(s.scope));
  }
  wakes(s:Scope):Wake[] {
    return this.#tx(()=>{
      this.#scope(s);
      return this.#db.prepare("SELECT workspace,epoch,run,step,dispatch,kind,generation FROM outbox WHERE workspace=? AND epoch=? AND consumed=0 ORDER BY rowid LIMIT 128")
        .all(s.workspace,s.epoch) as Wake[];
    });
  }
  claim(e:Executor,run:string,step:string,dispatch:string):Lease {
    return this.#timedTx(now=>{
      const r=this.#row(e.scope,run,step);
      need(r.host===e.host&&r.dispatch===dispatch&&now<r.deadline,"unavailable");
      if(r.state==="running"&&r.owner===e.id&&r.capability===e.capability&&r.expires!==null&&now<r.expires&&!r.uncertain)
        return this.#lease(r,e);
      need(r.state==="queued"&&!r.uncertain&&r.generation<max,"not_claimable");
      const busy=this.#db.prepare("SELECT 1 AS occupied FROM step WHERE workspace=? AND epoch=? AND run=? AND state IN('running','reconcile')")
        .get(r.workspace,r.epoch,r.run);
      need(!busy,"run_occupied");
      const expiry=Math.min(now+leaseMs,r.deadline),generation=r.generation+1;
      this.#db.prepare("UPDATE step SET state='running',generation=?,owner=?,capability=?,expires=? WHERE workspace=? AND epoch=? AND run=? AND step=?")
        .run(generation,e.id,e.capability,expiry,r.workspace,r.epoch,run,step);
      const receipt=this.#db.prepare("UPDATE outbox SET consumed=1 WHERE workspace=? AND epoch=? AND dispatch=? AND kind='claim' AND consumed=0")
        .run(r.workspace,r.epoch,dispatch);
      if(receipt.changes!==1)throw new Error("missing_wake");
      return this.#lease({...r,generation,expires:expiry},e);
    },()=>{this.#executor(e);need(id(dispatch),"invalid_dispatch")});
  }
  heartbeat(l:Lease):Lease {
    return this.#timedTx(now=>{
      const r=this.#checkLease(l,now);
      need(!r.uncertain,"reconciliation_required");
      const expires=Math.min(now+leaseMs,r.deadline);
      this.#db.prepare("UPDATE step SET expires=? WHERE workspace=? AND epoch=? AND run=? AND step=?")
        .run(expires,r.workspace,r.epoch,r.run,r.step);
      return this.#lease({...r,expires},l.executor);
    });
  }
  markUncertain(l:Lease) {
    this.#timedTx(now=>{
      const r=this.#checkLease(l,now);
      this.#db.prepare("UPDATE step SET uncertain=1 WHERE workspace=? AND epoch=? AND run=? AND step=?")
        .run(r.workspace,r.epoch,r.run,r.step);
    });
  }
  complete(l:Lease,checkpoint:string) {
    validLease(l);need(id(checkpoint),"invalid_checkpoint");
    return this.#timedTx(now=>{
      const r=this.#row(l.executor.scope,l.run,l.step);
      if(r.state==="complete"){
        need(r.owner===l.executor.id&&r.host===l.executor.host&&r.capability===l.executor.capability&&r.dispatch===l.dispatch&&
          r.generation===l.generation&&r.checkpoint===checkpoint,"key_reused");return {replay:true};
      }
      this.#checkLease(l,now);need(!r.uncertain,"reconciliation_required");
      this.#db.prepare("UPDATE step SET state='complete',checkpoint=? WHERE workspace=? AND epoch=? AND run=? AND step=?")
        .run(checkpoint,r.workspace,r.epoch,r.run,r.step);
      this.#wake(r,r.dispatch,r.generation,"checkpoint");
      return {replay:false};
    },()=>this.#executor(l.executor));
  }
  recover(s:Scope,run:string,step:string,nextDispatch:string):"queued"|"reconcile"|"expired" {
    need(id(nextDispatch),"invalid_dispatch");
    return this.#timedTx(now=>{
      const r=this.#row(s,run,step);
      if(r.state==="queued"&&now>=r.deadline){
        this.#db.prepare("UPDATE step SET state='expired' WHERE workspace=? AND epoch=? AND run=? AND step=?")
          .run(r.workspace,r.epoch,r.run,r.step);
        this.#db.prepare("UPDATE outbox SET consumed=1 WHERE workspace=? AND epoch=? AND dispatch=? AND kind='claim'")
          .run(r.workspace,r.epoch,r.dispatch);
        return "expired";
      }
      need(r.state==="running"&&r.expires!==null,"not_running");
      const registered=this.#db.prepare("SELECT active,capability FROM executor WHERE workspace=? AND epoch=? AND id=?").get(r.workspace,r.epoch,r.owner);
      need(now>=r.expires||registered?.active!==1||registered.capability!==r.capability,"lease_current");
      const state=r.uncertain?"reconcile":now>=r.deadline?"expired":"queued";
      if(state==="queued") {
        need(nextDispatch!==r.dispatch&&r.generation<max,"dispatch_reused");
        // Permanent outbox identity prevents reusing an earlier wake through SQLite uniqueness checks. https://sqlite.org/lang_createtable.html#unique_constraints
        this.#db.prepare("UPDATE step SET state='queued',dispatch=?,owner=NULL,capability=NULL,expires=NULL WHERE workspace=? AND epoch=? AND run=? AND step=?")
          .run(nextDispatch,r.workspace,r.epoch,r.run,r.step);
        this.#wake(r,nextDispatch,r.generation,"claim");
      } else {
        this.#db.prepare("UPDATE step SET state=? WHERE workspace=? AND epoch=? AND run=? AND step=?")
          .run(state,r.workspace,r.epoch,r.run,r.step);
      }
      return state;
    });
  }
  acknowledgeCheckpoint(s:Scope,dispatch:string,generation:number) {
    need(id(dispatch)&&integer(generation)&&generation>0,"invalid_checkpoint");
    this.#tx(()=>{
      this.#scope(s);
      const wake=this.#db.prepare("SELECT generation FROM outbox WHERE workspace=? AND epoch=? AND dispatch=? AND kind='checkpoint'")
        .get(s.workspace,s.epoch,dispatch);
      need(wake?.generation===generation,"unavailable");
      this.#db.prepare("UPDATE outbox SET consumed=1 WHERE workspace=? AND epoch=? AND dispatch=? AND kind='checkpoint'")
        .run(s.workspace,s.epoch,dispatch);
    });
  }
  inspect(s:Scope,run:string,step:string):Readonly<StepRow> {
    return this.#tx(()=>({...this.#row(s,run,step)}));
  }
}
