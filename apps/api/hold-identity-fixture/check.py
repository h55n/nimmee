"""Red/green against a disposable PG cluster only. No existing database/DSN accepted."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import time
from uuid import UUID

HERE = Path(__file__).resolve().parent
API = HERE.parent
BIN = Path(os.environ.get("PG_BINDIR", Path(shutil.which("initdb") or "/missing/initdb").parent)).resolve()
AT = "2027-02-01T00:00:00Z"
FOLLOW = "2027-02-02T00:00:00Z"
OWNER = str(UUID(int=9999))
WORKER = str(UUID(int=9998))
def lit(value):
    return "'" + value.replace("'", "''") + "'"
def uid(i):
    return str(UUID(int=i))
def j(value):
    return lit(json.dumps(value, separators=(",", ":"))) + "::jsonb"

@contextmanager
def cluster():
    if os.name != "posix" or os.geteuid() == 0:
        raise RuntimeError("Run as an unprivileged POSIX user.")
    for name in ("initdb", "postgres", "psql"):
        if not (BIN / name).is_file():
            raise RuntimeError("Set PG_BINDIR to verified disposable PostgreSQL binaries.")
    with tempfile.TemporaryDirectory(prefix="nimmee-hold-") as directory:
        root = Path(directory)
        sock = root / "s"
        sock.mkdir(mode=0o700)
        env = {"PATH":str(BIN)+os.pathsep+os.defpath, "HOME":str(root), "LANG":"C", "LC_ALL":"C",
               "PGHOST":str(sock), "PGPORT":"5432", "PGDATABASE":"postgres", "PGUSER":"test_admin",
               "PGCLIENTENCODING":"UTF8"}
        init = [str(BIN/"initdb"), "-D", str(root/"db"), "--no-instructions", "-U", "test_admin",
                "--auth-local=trust", "--auth-host=reject", "--locale=C", "--encoding=UTF8"]
        if os.environ.get("PG_SHAREDIR"):
            init += ["-L", str(Path(os.environ["PG_SHAREDIR"]).resolve())]
        subprocess.run(init, env=env, stdout=subprocess.DEVNULL, check=True, timeout=30)
        with (root/"log").open("w") as log:
            server = subprocess.Popen([str(BIN/"postgres"), "-D", str(root/"db"), "-k", str(sock),
                "-c","listen_addresses=", "-c","unix_socket_permissions=0700", "-c","shared_buffers=16MB",
                "-c","max_connections=8", "-c","autovacuum=off", "-c","jit=off", "-c","timezone=UTC",
                "-c","logging_collector=off"], env=env, stdout=log, stderr=log)
            cli = [str(BIN/"psql"), "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose"]
            def call(args, error=None):
                p = subprocess.run(cli+args, env=env, capture_output=True, encoding="utf-8", timeout=20)
                if error:
                    assert p.returncode != 0 and error in p.stderr, (p.returncode, p.stderr)
                else:
                    assert p.returncode == 0, p.stderr
                return p.stdout.strip()
            def query(sql, error=None):
                return call(["-c", sql], error)
            def apply(path, error=None):
                return call(["-f", str(path)], error)
            def tx(w, statement, role="ledger_worker"):
                assert role in ("ledger_worker","queue_producer","receipt_verifier")
                return (f"BEGIN ISOLATION LEVEL SERIALIZABLE; SET LOCAL ROLE {role}; "
                        f"SET LOCAL nimmee.workspace_id={lit(w)}; SET LOCAL statement_timeout='8s'; {statement}; COMMIT;")
            def execute(w, statement, role="ledger_worker", error=None):
                return query(tx(w, statement, role), error)
            def wait(app, field, value):
                assert field in ("wait_event","wait_event_type")
                for _ in range(100):
                    if query(f"SELECT count(*) FROM pg_stat_activity WHERE application_name={lit(app)} AND {field}={lit(value)}")=="1":
                        return
                    time.sleep(.025)
                raise AssertionError("Race did not reach expected lock barrier")
            def race(w, first, first_role, second, second_role):
                def launch(tag, stmt, role):
                    return subprocess.Popen(cli+["-c",tx(w,stmt,role)],env={**env,"PGAPPNAME":tag},
                        stdout=subprocess.PIPE,stderr=subprocess.PIPE,encoding="utf-8")
                processes = []
                try:
                    a = launch("first_hold",first+"; SELECT pg_sleep(3)",first_role)
                    processes.append(a)
                    wait("first_hold","wait_event","PgSleep")
                    b = launch("second_hold",second,second_role)
                    processes.append(b)
                    wait("second_hold","wait_event_type","Lock")
                    ao, ae = a.communicate(timeout=10)
                    bo, be = b.communicate(timeout=10)
                    assert a.returncode==0, ae
                    assert b.returncode!=0 and "40001" in be, (bo,be)
                    return ao.strip()
                finally:
                    for p in processes:
                        if p.poll() is None:
                            p.kill(); p.wait()
            try:
                for _ in range(100):
                    p=subprocess.run(cli+["-c","SELECT 1"],env=env,capture_output=True,timeout=2)
                    if p.returncode==0: break
                    if server.poll() is not None: raise RuntimeError("PostgreSQL startup refused")
                    time.sleep(.05)
                else: raise RuntimeError("PostgreSQL startup timeout")
                assert query("SHOW listen_addresses")=="" and query("SHOW unix_socket_permissions")=="0700"
                for path in [API/"billing/001_usage.sql", API/"billing/002_scheduler.sql",
                             API/"cloud-occurrences/queue.sql", API/"billing/003_delivery.sql",
                             API/"billing/004_history.sql"]:
                    apply(path)
                # Same disposable fixture role boundaries as the merged billing harness.
                query("""CREATE ROLE ledger_worker NOLOGIN NOSUPERUSER NOBYPASSRLS;
                  GRANT USAGE ON SCHEMA nimmee_billing,cloud_queue TO ledger_worker;
                  GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA nimmee_billing TO ledger_worker;
                  GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA nimmee_billing TO ledger_worker;
                  GRANT SELECT,UPDATE,INSERT ON ALL TABLES IN SCHEMA cloud_queue TO ledger_worker;
                  GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA cloud_queue TO ledger_worker;
                  REVOKE INSERT,UPDATE ON nimmee_billing.delivery_command FROM ledger_worker;
                  REVOKE EXECUTE ON FUNCTION nimmee_billing.enqueue_delivery(uuid,bigint,bigint,timestamptz,timestamptz,timestamptz,
                    nimmee_billing.ident,nimmee_billing.ident,nimmee_billing.ident,text) FROM ledger_worker;
                  CREATE ROLE queue_producer NOLOGIN NOSUPERUSER NOBYPASSRLS;
                  GRANT USAGE ON SCHEMA nimmee_billing,cloud_queue TO queue_producer;
                  GRANT SELECT,UPDATE(next_due) ON cloud_queue.routine TO queue_producer;
                  GRANT SELECT,INSERT,UPDATE(generation) ON cloud_queue.occurrence TO queue_producer;
                  GRANT SELECT,UPDATE(prepaid_held) ON nimmee_billing.wallet TO queue_producer;
                  GRANT SELECT ON nimmee_billing.usage_hold TO queue_producer;
                  GRANT SELECT,INSERT ON nimmee_billing.delivery_command TO queue_producer;
                  GRANT EXECUTE ON FUNCTION cloud_queue.scope_id(),nimmee_billing.require_context(),
                    cloud_queue.enqueue(uuid,bigint,bigint,timestamptz,timestamptz,timestamptz),
                    nimmee_billing.enqueue_delivery(uuid,bigint,bigint,timestamptz,timestamptz,timestamptz,
                      nimmee_billing.ident,nimmee_billing.ident,nimmee_billing.ident,text) TO queue_producer;
                  CREATE ROLE receipt_verifier NOLOGIN NOSUPERUSER NOBYPASSRLS;
                  GRANT USAGE ON SCHEMA nimmee_billing TO receipt_verifier;
                  GRANT SELECT ON nimmee_billing.usage_hold,nimmee_billing.charge_binding TO receipt_verifier;
                  GRANT INSERT ON nimmee_billing.charge_binding TO receipt_verifier;
                  GRANT EXECUTE ON FUNCTION nimmee_billing.require_context(),
                    nimmee_billing.bind_charge(nimmee_billing.ident,nimmee_billing.ident,nimmee_billing.ident,nimmee_billing.ident,nimmee_billing.amount),
                    nimmee_billing.tuple_key(text,text,text) TO receipt_verifier;
                  REVOKE INSERT,UPDATE ON nimmee_billing.charge_binding FROM ledger_worker;
                  REVOKE EXECUTE ON FUNCTION nimmee_billing.bind_charge(nimmee_billing.ident,nimmee_billing.ident,nimmee_billing.ident,nimmee_billing.ident,nimmee_billing.amount) FROM ledger_worker;""")
                yield query, execute, apply, race
            finally:
                if server.poll() is None:
                    server.send_signal(signal.SIGINT)
                    try: server.wait(timeout=8)
                    except subprocess.TimeoutExpired: server.kill(); server.wait()

def setup(query, n):
    w, r1, r2 = uid(n*10),uid(n*10+1),uid(n*10+2)
    query(f"""INSERT INTO nimmee_billing.wallet(workspace_id) VALUES({lit(w)});
      INSERT INTO nimmee_billing.allowance(workspace_id,kind,id,starts_at,ends_at,included_limit) VALUES
      ({lit(w)},'week','w2','2027-02-01','2027-02-08',100),
      ({lit(w)},'month','m2','2027-02-01','2027-03-01',100);
      INSERT INTO nimmee_billing.rate(workspace_id,route_id,revision,provider_id,starts_at,ends_at)
      VALUES({lit(w)},'r','v1','synthetic','2027-02-01','2027-03-01');
      INSERT INTO cloud_queue.routine(workspace,id,owner_id,revision,grant_revision,enabled,next_due)
      VALUES({lit(w)},{lit(r1)},{lit(OWNER)},1,1,true,{lit(AT)}),
            ({lit(w)},{lit(r2)},{lit(OWNER)},1,1,true,{lit(AT)});""")
    return w,r1,r2

def enqueue(r, hold):
    return (f"SELECT nimmee_billing.enqueue_delivery({lit(r)},1,1,{lit(AT)},"
            f"{lit(FOLLOW)},{lit(AT)},'plan',{lit(hold)},'req',repeat('a',64))")
def reserve(hold, run="ordinary"):
    return f"SELECT nimmee_billing.reserve({lit(hold)},{lit(run)},'plan',1,'r','v1','synthetic','account0',12,{lit(AT)})"
def command(w, run, hold):
    return dict(workspace=w,run=run,step="plan",attempt=1,hold=hold,request="req",intentDigest="a"*64)
def estimate(c):
    # Use the existing merged planner rather than reconstruct price policy in the fixture.
    js = """import {fixture} from './apps/api/billing/scheduler-fixture.ts';
import {planCloudAttempt} from './apps/api/cloud-admission/plan.ts';
const c=JSON.parse(process.argv[1]), f=fixture(c.workspace);
const p=planCloudAttempt(c,f.usage,f.request,f.registry,f.now);
if(p.kind!=='estimate')throw Error('synthetic estimate denied');
console.log(JSON.stringify(p));"""
    node=shutil.which("node")
    if node is None: raise RuntimeError("Node 24 needed for existing planner")
    result=subprocess.run([node,"--input-type=module","-e",js,json.dumps(c)],cwd=API.parent.parent,
                          env={"PATH":os.defpath},capture_output=True,encoding="utf-8",timeout=10,check=True)
    return json.loads(result.stdout)
def schedule(c):
    return f"SELECT nimmee_billing.schedule_synthetic({j(c)},{j(estimate(c))},1,{lit(AT)})"
def snapshot(query,w):
    return json.loads(query(f"""SELECT jsonb_build_object(
      'routines',(SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM cloud_queue.routine r WHERE workspace={lit(w)}),
      'occurrence',(SELECT coalesce(jsonb_agg(to_jsonb(o) ORDER BY o.run_id),'[]'::jsonb) FROM cloud_queue.occurrence o WHERE workspace={lit(w)}),
      'commands',(SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.job),'[]'::jsonb) FROM nimmee_billing.delivery_command d WHERE workspace_id={lit(w)}),
      'holds',(SELECT coalesce(jsonb_agg(to_jsonb(h) ORDER BY h.id),'[]'::jsonb) FROM nimmee_billing.usage_hold h WHERE workspace_id={lit(w)}),
      'outbox',(SELECT coalesce(jsonb_agg(to_jsonb(o) ORDER BY o.hold_id),'[]'::jsonb) FROM nimmee_billing.dispatch_outbox o WHERE workspace_id={lit(w)}),
      'allowances',(SELECT jsonb_agg(to_jsonb(a) ORDER BY a.kind,a.id) FROM nimmee_billing.allowance a WHERE workspace_id={lit(w)}),
      'wallet',(SELECT to_jsonb(v) FROM nimmee_billing.wallet v WHERE workspace_id={lit(w)}))"""))

def red():
    with cluster() as (query, execute, apply, _race):
        w,r1,r2=setup(query,1)
        assert execute(w,enqueue(r1,"same"),"queue_producer") != execute(w,enqueue(r2,"same"),"queue_producer")
        assert len(snapshot(query,w)["commands"])==2
        # Historical prototype must fail without changing the bad records.
        before=snapshot(query,w)
        apply(HERE/"prototype.sql","hold_identity_duplicate")
        assert snapshot(query,w)==before
        assert query("SELECT to_regclass('nimmee_billing.fixture_hold_identity_unique') IS NULL")=="t"
        print("RED baseline admits duplicate immutable registrations; migration preflight refuses",flush=True)
    with cluster() as (query, execute, apply, _race):
        w,r1,_=setup(query,2)
        execute(w,reserve("same"))
        execute(w,enqueue(r1,"same"),"queue_producer")
        before=snapshot(query,w)
        apply(HERE/"prototype.sql","hold_identity_conflict")
        assert snapshot(query,w)==before
        print("RED ordinary reservation already owns registered hold; migration preflight refuses",flush=True)
        w,r1,_=setup(query,3)
        execute(w,enqueue(r1,"same"),"queue_producer")
        execute(w,reserve("same"))
        assert len(snapshot(query,w)["holds"])==1
        w,r1,_=setup(query,4)
        execute(w,enqueue(r1,"same"),"queue_producer")
        assert json.loads(execute(w,schedule(command(w,"other","same"))))["dispatch"]
        w,r1,_=setup(query,5)
        assert json.loads(execute(w,schedule(command(w,"other","same"))))["dispatch"]
        execute(w,enqueue(r1,"same"),"queue_producer")
        print("RED existing ordinary and scheduled paths accept cross-job collision in both orders",flush=True)

def green():
    with cluster() as (query,execute,apply,race):
        # A legal pre-existing command survives the additive migration unchanged.
        existing_w,existing_r,_=setup(query,9)
        existing_job=execute(existing_w,enqueue(existing_r,"Case"),"queue_producer")
        before=snapshot(query,existing_w)
        apply(HERE/"prototype.sql")
        after=snapshot(query,existing_w)
        assert after["commands"][0].pop("fixture_hold_id")=="Case"
        assert after==before
        assert query("SELECT format_type(atttypid,atttypmod)||'|'||attgenerated::text FROM pg_attribute WHERE attrelid='nimmee_billing.delivery_command'::regclass AND attname='fixture_hold_id'").endswith("|s")
        assert query("SELECT a.atttypid=b.atttypid AND a.attcollation=b.attcollation FROM pg_attribute a,pg_attribute b WHERE a.attrelid='nimmee_billing.delivery_command'::regclass AND a.attname='fixture_hold_id' AND b.attrelid='nimmee_billing.usage_hold'::regclass AND b.attname='id'")=="t"
        assert execute(existing_w,enqueue(existing_r,"Case"),"queue_producer")==existing_job
        def reject(w,stmt,role="ledger_worker"):
            before=snapshot(query,w)
            execute(w,stmt,role,"delivery_hold_conflict")
            assert snapshot(query,w)==before
        for i, mode in enumerate(("enqueue","ordinary-first","ordinary-last","scheduled-first","scheduled-last"),10):
            w,r1,r2=setup(query,i)
            reg=enqueue(r1,"same")
            alt=reserve("same") if mode.startswith("ordinary") else schedule(command(w,"other","same"))
            if mode=="enqueue":
                original=execute(w,reg,"queue_producer")
                assert execute(w,reg,"queue_producer")==original
                reject(w,enqueue(r2,"same"),"queue_producer")
                execute(w,enqueue(r2,"different"),"queue_producer")
            elif mode.endswith("first"):
                execute(w,alt)
                reject(w,reg,"queue_producer")
            else:
                execute(w,reg,"queue_producer")
                reject(w,alt)
        # Bytewise case remains significant within a workspace.
        w,r1,r2=setup(query,19)
        execute(w,enqueue(r1,"Case"),"queue_producer")
        execute(w,enqueue(r2,"case"),"queue_producer")
        assert len(snapshot(query,w)["commands"])==2
        # Separate tenant may re-use same opaque hold identifier. The selected fixture
        # also proves bridge consumption/replay and separate receipt reconciliation.
        w,r1,_=setup(query,20)
        job=execute(w,enqueue(r1,"same"),"queue_producer")
        before=snapshot(query,w)
        execute(w,reserve("different",job),error="delivery_bridge_required")
        assert snapshot(query,w)==before
        c=command(w,job,"same")
        offer=json.loads(execute(w,f"SELECT cloud_queue.claim_delivery({lit(WORKER)},{lit(AT)})"))
        assert offer["run"]==job and offer["generation"]==1
        admit=f"SELECT nimmee_billing.admit_delivery({lit(job)},{lit(WORKER)},1,{j(c)},{j(estimate(c))},1,{lit(AT)})"
        ticket=json.loads(execute(w,admit))
        assert ticket["dispatch"] is True and ticket["hold"]=="same" and ticket["run"]==job
        assert json.loads(execute(w,admit))=={"dispatch":False,"state":"unknown"}
        execute(w,"SELECT nimmee_billing.bind_charge('same','synthetic','account0','fixture-receipt',3)","receipt_verifier")
        assert json.loads(execute(w,f"SELECT nimmee_billing.reconcile_next({lit(AT)})"))["recovered"]
        assert not json.loads(execute(w,f"SELECT nimmee_billing.reconcile_next({lit(AT)})"))["recovered"]
        assert snapshot(query,w)["holds"][0]["state"]=="settled"
        for i, mode in enumerate(("enqueue","ordinary-first","ordinary-last","scheduled-first","scheduled-last"),30):
            w,r1,r2=setup(query,i)
            reg=enqueue(r1,"same")
            alt=enqueue(r2,"same") if mode=="enqueue" else (
                reserve("same") if mode.startswith("ordinary") else schedule(command(w,"other","same")))
            first,fr,second,sr = (reg,"queue_producer",alt,"queue_producer" if mode=="enqueue" else "ledger_worker")
            if mode.endswith("first"): first,fr,second,sr=second,sr,first,fr
            race(w,first,fr,second,sr)
            reject(w,second,sr) # retry exact loser after 40001; denial must be durable
            s=snapshot(query,w)
            assert len(s["commands"])+len(s["holds"])==1
        print("GREEN sequential and contended ownership, retry, bridge replay and receipt reconciliation",flush=True)
if __name__=="__main__":
    import sys
    if len(sys.argv)!=1: raise SystemExit("No external database arguments accepted")
    red()
    green()
