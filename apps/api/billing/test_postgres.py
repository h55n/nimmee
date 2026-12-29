"""Disposable PostgreSQL integration check. Never accepts an existing database URL/host."""
from __future__ import annotations
import json
import os
from pathlib import Path
import random
import shutil
import signal
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
BIN = Path(os.environ.get("PG_BINDIR", Path(shutil.which("initdb") or "/missing/initdb").parent)).resolve()
SHARE = os.environ.get("PG_SHAREDIR")  # only for a relocated, verified distribution
AT = "2027-01-31T23:59:59.999Z"
NEXT = "2027-02-01T00:00:00Z"
LATER = "2027-02-08T00:00:00Z"
REVIEWED = "2f27a689bdf95470831f48af2c899c0aaae9b77a"


def literal(s):
    assert "\0" not in s
    return "'" + s.replace("'", "''") + "'"


def opaque(seed):
    return "".join(chr(n) for n in random.Random(seed).sample(range(0x10000, 0x1FAFF), 256))


def run(reviewed=False):
    if os.name == "posix" and os.geteuid() == 0:
        raise RuntimeError("Run as a non-root user.")
    for tool in ("initdb", "postgres", "psql"):
        if not (BIN / tool).is_file():
            raise RuntimeError("Set PG_BINDIR to a verified PostgreSQL installation with initdb, postgres and psql.")
    with tempfile.TemporaryDirectory(prefix="nimmee-ledger-") as tmp:
        root = Path(tmp); data = root / "db"; sock = root / "s"; sock.mkdir(mode=0o700)
        env = {"PATH":str(BIN)+os.pathsep+os.defpath, "HOME":str(root), "LANG":"C", "LC_ALL":"C",
               "PGHOST":str(sock), "PGPORT":"5432", "PGDATABASE":"postgres","PGUSER":"test_admin","PGCLIENTENCODING":"UTF8"}
        init = [str(BIN/"initdb"),"-D",str(data),"--no-instructions","-U","test_admin","--auth-local=trust",
                "--auth-host=reject","--locale=C","--encoding=UTF8","-c","shared_buffers=16MB","-c","max_connections=8"]
        if SHARE: init.extend(["-L",str(Path(SHARE).resolve())])
        subprocess.run(init, env=env, stdout=subprocess.DEVNULL, check=True, timeout=25)
        cmd=[str(BIN/"postgres"),"-D",str(data),"-k",str(sock),"-c","listen_addresses=","-c","shared_buffers=16MB",
             "-c","work_mem=1MB","-c","max_connections=8","-c","autovacuum=off","-c","jit=off",
             "-c","unix_socket_permissions=0700","-c","timezone=UTC","-c","logging_collector=off"]
        with (root/"server.log").open("w") as log:
            server=subprocess.Popen(cmd,env=env,stderr=log,stdout=log)
            cli=[str(BIN/"psql"),"-X","-qAt","-v","ON_ERROR_STOP=1","-v","VERBOSITY=verbose"]
            def query(sql, err=None):
                p=subprocess.run(cli+["-c",sql],env=env,capture_output=True,encoding="utf-8",timeout=12)
                if err:
                    assert p.returncode and err in p.stderr, (err,p.stderr,p.stdout)
                else: assert p.returncode==0,p.stderr
                return p.stdout.strip()
            def tx(w,sql,role="ledger_worker"):
                assert role in ("ledger_worker","receipt_verifier","queue_producer")
                return (f"BEGIN ISOLATION LEVEL SERIALIZABLE; SET LOCAL ROLE {role}; "
                        f"SET LOCAL nimmee.workspace_id={literal(w)}; SET LOCAL statement_timeout='8s'; {sql}; COMMIT;")
            def reserve(id,cost,at=AT,route="r",revision="v1",attempt=1,run_id=None,step="step",provider="synthetic",account="acct"):
                a=", ".join(map(literal,(route,revision,provider,account)))
                return (f"SELECT nimmee_billing.reserve({literal(id)},{literal('run-'+id if run_id is None else run_id)},"
                        f"{literal(step)},{attempt},{a},{cost},{literal(at)})")
            def bind(id,receipt,cost,provider="synthetic",account="acct"):
                a=", ".join(map(literal,(id,provider,account,receipt)))
                return f"SELECT nimmee_billing.bind_charge({a},{cost})"
            def settle(id,receipt,cost,at=NEXT,account="acct",provider="synthetic"):
                a=", ".join(map(literal,(id,provider,account,receipt)))
                return f"SELECT nimmee_billing.settle({a},{cost},{literal(at)})"
            def trusted(w,id,receipt,cost,provider="synthetic",account="acct"):
                return query(tx(w,bind(id,receipt,cost,provider,account),"receipt_verifier"))
            def result(w,statement): return json.loads(query(tx(w,statement)))
            def denied(w,statement,error): return query(tx(w,statement),error)
            def wait_state(app, field, value):
                for _ in range(70):
                    if query(f"SELECT count(*) FROM pg_stat_activity WHERE application_name='{app}' AND {field}='{value}'")=="1": return
                    time.sleep(.025)
                raise AssertionError(f"{app} never observed in {field}={value}")
            def race(w,first,second,other=None,role="ledger_worker"):
                def start(tag,workspace,sql):
                    return subprocess.Popen(cli+["-c",tx(workspace,sql,role)],env={**env,"PGAPPNAME":tag},
                        stdout=subprocess.PIPE,stderr=subprocess.PIPE,encoding="utf-8")
                pa=start("ledger_race_first",w,first+"; SELECT pg_sleep(2.0)")
                pb=None
                try:
                    wait_state("ledger_race_first","wait_event","PgSleep")
                    pb=start("ledger_race_second",w if other is None else other,second)
                    wait_state("ledger_race_second","wait_event_type","Lock")
                    oa,ea=pa.communicate(timeout=9); ob,eb=pb.communicate(timeout=9)
                    assert pa.returncode==0,ea
                    # A serialization abort has not committed anything. The caller retries the whole command.
                    assert pb.returncode!=0 and "40001" in eb,(ob,eb)
                    return json.loads(oa.strip()) if oa.strip() else None
                finally:
                    for p in (pa,pb):
                        if p and p.poll() is None:
                            p.kill();p.wait()
            try:
                for _ in range(70):
                    if server.poll() is not None: raise RuntimeError("Disposable PostgreSQL failed to start: "+(root/"server.log").read_text()[-3000:])
                    try:
                        if query("SELECT 1")=="1": break
                    except AssertionError: pass
                    time.sleep(.04)
                else: raise RuntimeError("Disposable PostgreSQL timed out starting")
                assert query("SHOW listen_addresses")=="" and query("SHOW max_connections")=="8"
                assert query("SHOW shared_buffers")=="16MB" and query("SHOW jit")=="off"
                assert query("SHOW unix_socket_permissions")=="0700"
                print("PostgreSQL",query("SHOW server_version"),"private socket; TCP disabled",flush=True)
                if reviewed:
                    source=subprocess.run(["git","show",f"{REVIEWED}:apps/api/billing/001_usage.sql"],cwd=HERE,
                                          capture_output=True,check=True,timeout=12).stdout
                    subprocess.run(cli,env=env,input=source,check=True,timeout=12)
                else:
                    subprocess.run(cli+["-f",str(HERE/"001_usage.sql")],env=env,check=True,timeout=12)
                    subprocess.run(cli+["-f",str(HERE/"002_scheduler.sql")],env=env,check=True,timeout=12)
                    for script in (HERE.parent/"cloud-occurrences"/"queue.sql", HERE/"003_delivery.sql"):
                        subprocess.run(cli+["-f",str(script)],env=env,check=True,timeout=12)
                query("""CREATE ROLE ledger_worker NOLOGIN NOSUPERUSER NOBYPASSRLS;
                    GRANT USAGE ON SCHEMA nimmee_billing TO ledger_worker;
                    GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA nimmee_billing TO ledger_worker;
                    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA nimmee_billing TO ledger_worker;
                    SET search_path=nimmee_billing,pg_catalog;
                    INSERT INTO wallet(workspace_id) VALUES ('race'),('dupe'),('roll'),('prepaid'),('deny'),('risk'),('unknown'),('other'),('monthcap'),('invalid'),('abort'),('collisiona'),('collisionb'),('differentacct'),('cloud'),('scheduled'),('ambiguous'),('aaaaaaaa-0000-4000-8000-000000000001'),('bench');
                    INSERT INTO allowance(workspace_id,kind,id,starts_at,ends_at,included_limit)
                    SELECT workspace_id,x.k,x.i,x.s::timestamptz,x.e::timestamptz,100 FROM wallet CROSS JOIN (VALUES
                     ('week','w1','2027-01-25T00:00:00Z','2027-02-01T00:00:00Z'),('week','w2','2027-02-01T00:00:00Z','2027-02-08T00:00:00Z'),('week','w3','2027-02-08T00:00:00Z','2027-02-15T00:00:00Z'),
                     ('month','m1','2027-01-01T00:00:00Z','2027-02-01T00:00:00Z'),('month','m2','2027-02-01T00:00:00Z','2027-03-01T00:00:00Z')) AS x(k,i,s,e);
                    INSERT INTO rate(workspace_id,route_id,revision,provider_id,starts_at,ends_at) SELECT workspace_id,'r','v1','synthetic','2027-01-01T00:00:00Z','2027-03-01T00:00:00Z' FROM wallet;
                    UPDATE wallet SET prepaid_balance=50,allow_prepaid=true WHERE workspace_id='prepaid';
                    UPDATE allowance SET prepaid_limit=30 WHERE workspace_id='prepaid' AND kind='month';""")
                for w in ("collisiona","collisionb"):
                    result(w,reserve("charge",20))
                if reviewed:
                    query("INSERT INTO nimmee_billing.wallet(workspace_id) VALUES ("+literal("😀"*100)+")","23514")
                    assert result("collisiona",settle("charge","shared",12))["included"]=="12"
                    assert result("collisionb",settle("charge","shared",12))["included"]=="12"
                    print("RED reviewed head rejected a valid 100-code-point ID and settled the same physical charge twice",flush=True)
                    return

                query("""CREATE ROLE receipt_verifier NOLOGIN NOSUPERUSER NOBYPASSRLS;
                    GRANT USAGE ON SCHEMA nimmee_billing TO receipt_verifier;
                    GRANT SELECT ON nimmee_billing.usage_hold,nimmee_billing.charge_binding TO receipt_verifier;
                    GRANT INSERT ON nimmee_billing.charge_binding TO receipt_verifier;
                    GRANT EXECUTE ON FUNCTION nimmee_billing.require_context(),
                        nimmee_billing.tuple_key(text,text,text),
                        nimmee_billing.bind_charge(nimmee_billing.ident,nimmee_billing.ident,
                            nimmee_billing.ident,nimmee_billing.ident,nimmee_billing.amount) TO receipt_verifier;
                    REVOKE INSERT, UPDATE ON nimmee_billing.charge_binding FROM ledger_worker;
                    REVOKE EXECUTE ON FUNCTION nimmee_billing.bind_charge(nimmee_billing.ident,nimmee_billing.ident,
                            nimmee_billing.ident,nimmee_billing.ident,nimmee_billing.amount) FROM ledger_worker;""")
                denied("collisionb",settle("charge","shared",12),"receipt_unbound")
                denied("collisionb",bind("charge","shared",12),"42501")
                query(tx("collisiona",settle("charge","shared",12),"receipt_verifier"),"42501")
                query(tx("collisionb",bind("charge","shared",12,account="wrong"),"receipt_verifier"),"charge_binding_rejected")
                race("collisiona",bind("charge","shared",12),bind("charge","shared",12),
                     other="collisionb",role="receipt_verifier")
                trusted("collisiona","charge","shared",12)
                query(tx("collisiona",bind("charge","shared",13),"receipt_verifier"),"charge_binding_rejected")
                query(tx("collisiona",bind("charge","replacement",12),"receipt_verifier"),"charge_binding_rejected")
                query(tx("collisionb",bind("charge","shared",12),"receipt_verifier"),"charge_binding_rejected")
                assert query(tx("collisionb","SELECT count(*) FROM nimmee_billing.charge_binding"))=="0"
                denied("collisionb",settle("charge","shared",12),"receipt_unbound")
                denied("collisionb",settle("charge","absent",12),"receipt_unbound")
                denied("collisiona",settle("charge","shared",11),"receipt_unbound")
                assert result("collisiona",settle("charge","shared",12))["included"]=="12"
                assert result("collisiona",settle("charge","shared",12))["replay"]
                assert query(tx("collisionb","SELECT state FROM nimmee_billing.usage_hold"))=="held"
                assert query(tx("collisionb","SELECT count(*) FROM nimmee_billing.settlement"))=="0"
                assert query(tx("collisionb","SELECT sum(included_held) FROM nimmee_billing.allowance"))=="40"
                query("UPDATE nimmee_billing.charge_binding SET reported=13 WHERE workspace_id='collisiona'","immutable_ledger")
                trusted("collisionb","charge","separate",12)
                assert result("collisionb",settle("charge","separate",12))["included"]=="12"
                result("differentacct",reserve("charge",20,account="separate-account"))
                trusted("differentacct","charge","shared",12,account="separate-account")
                assert result("differentacct",settle("charge","shared",12,account="separate-account"))["included"]=="12"
                print("GREEN only a trusted, globally unique physical charge binding can settle its original tenant hold; collision race, account namespace and RLS verified",flush=True)

                workspace,hold,run_id,step,route,revision,provider,account,receipt=map(opaque,range(9))
                query("INSERT INTO nimmee_billing.wallet(workspace_id) VALUES ("+literal("😀"*100)+"),("+literal(workspace)+")")
                query(f"""INSERT INTO nimmee_billing.allowance(workspace_id,kind,id,starts_at,ends_at,included_limit)
                          SELECT {literal(workspace)},kind,id,starts_at,ends_at,100 FROM nimmee_billing.allowance
                          WHERE workspace_id='other'; INSERT INTO nimmee_billing.rate(
                              workspace_id,route_id,revision,provider_id,starts_at,ends_at)
                          VALUES ({literal(workspace)},{literal(route)},{literal(revision)},{literal(provider)},
                                 '2027-01-01T00:00:00Z','2027-03-01T00:00:00Z');""")
                r=reserve(hold,7,route=route,revision=revision,run_id=run_id,step=step,provider=provider,account=account)
                assert result(workspace,r)["id"]==hold and result(workspace,r)["replay"]
                trusted(workspace,hold,receipt,5,provider,account)
                t=settle(hold,receipt,5,provider=provider,account=account)
                assert result(workspace,t)["included"]=="5" and result(workspace,t)["replay"]
                assert query("SELECT char_length(U&'\\0085'::nimmee_billing.ident)")=="1"
                for value in ("",hold+"a","x\x01","x\x1f","x\x7f"):
                    query(f"SELECT {literal(value)}::nimmee_billing.ident","23514")
                print("GREEN v1 accepts a 100-emoji workspace, 256-code-point four-byte IDs through allocation and receipt replay, and rejects overbound/control IDs",flush=True)

                a=race("race",reserve("one",80),reserve("two",80));assert a["included"]=="80"
                denied("race",reserve("two",80),"insufficient_funds")
                assert query(tx("race","SELECT count(*) FROM nimmee_billing.dispatch_outbox"))=="1"
                a=race("dupe",reserve("same",80),reserve("same",80));assert not a["replay"]
                assert result("dupe",reserve("same",80))["replay"];denied("dupe",reserve("same",79),"key_reused")
                print("PASS competing reservations and duplicate key: lock wait, 40001, bounded replay; one outbox",flush=True)
                assert result("roll",reserve("old",80))["included"]=="80"
                assert result("roll",reserve("new",100,NEXT))["included"]=="100"
                trusted("roll","old","receipt1",65)
                assert result("roll",settle("old","receipt1",65))["included"]=="65"
                assert query(tx("roll","SELECT id||':'||included_used||':'||included_held FROM nimmee_billing.allowance ORDER BY id")).splitlines()==[
                    "m1:65:0","m2:0:100","w1:65:0","w2:0:100","w3:0:0"]
                result("monthcap",reserve("feb",100,NEXT));trusted("monthcap","feb","feb-receipt",100);result("monthcap",settle("feb","feb-receipt",100))
                denied("monthcap",reserve("newweek",1,LATER),"insufficient_funds")
                print("PASS exact UTC week/month edges; original-window settlement; no extra monthly allowance",flush=True)
                denied("deny",reserve("paid",101),"insufficient_funds")
                denied("prepaid",reserve("high",131),"insufficient_funds")
                paid=result("prepaid",reserve("ok",125));assert (paid["included"],paid["prepaid"])==("100","25")
                trusted("prepaid","ok","paid",112)
                paid=result("prepaid",settle("ok","paid",112));assert (paid["included"],paid["prepaid"])==("100","12")
                assert query(tx("prepaid","SELECT prepaid_balance||':'||prepaid_held FROM nimmee_billing.wallet"))=="38:0"
                assert result("prepaid",settle("ok","paid",112))["replay"]
                denied("prepaid",settle("ok","paid",113),"receipt_reused");denied("prepaid",settle("ok","other",112),"already_settled")
                print("PASS consent, cap, prepaid debit and release, replay and inconsistent receipts",flush=True)
                result("unknown",reserve("unknown",95));query(tx("unknown","SELECT nimmee_billing.mark_unknown('unknown')"))
                assert result("unknown",reserve("unknown",95))["state"]=="unknown"
                denied("unknown",reserve("next",6),"insufficient_funds");denied("other",settle("unknown","r",0),"hold_not_found")
                denied("unknown",settle("unknown","r",90,account="wrong"),"receipt_scope_mismatch")
                trusted("unknown","unknown","r",90)
                assert result("unknown",settle("unknown","r",90))["included"]=="90"
                result("risk",reserve("bill",10));trusted("risk","bill","billed",25);a=race("risk",settle("bill","billed",25),settle("bill","billed",25))
                assert (a["included"],a["operatorRisk"])==("10","15") and result("risk",settle("bill","billed",25))["replay"]
                denied("risk",reserve("after",1),"route_quarantined")
                denied("risk","UPDATE nimmee_billing.settlement SET reported=reported","immutable_ledger")
                assert result("other",reserve("good",10))["included"]=="10"
                print("PASS unknown keeps hold; tenant/account fence; duplicate settlement race; operator-risk quarantine",flush=True)
                query(tx("other","UPDATE nimmee_billing.settlement SET reported=reported WHERE workspace_id='risk'"))
                assert query(tx("other","SELECT count(*) FROM nimmee_billing.settlement WHERE workspace_id='risk'"))=="0"
                denied("invalid",reserve("no",1,revision="old"),"unpriced_route")
                denied("invalid",reserve("no",1,"2027-03-02T00:00:00Z"),"unpriced_route")
                query("SET ROLE ledger_worker; SELECT nimmee_billing.mark_unknown('x')","missing_workspace")
                query("BEGIN; SET LOCAL ROLE ledger_worker; SET LOCAL nimmee.workspace_id='other'; SELECT nimmee_billing.mark_unknown('x')","serializable_required")
                query("""CREATE FUNCTION public.inject_failure() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RAISE EXCEPTION 'simulated_outbox_failure'; END $f$;
                      CREATE TRIGGER inject_outbox BEFORE INSERT ON nimmee_billing.dispatch_outbox FOR EACH ROW WHEN(NEW.workspace_id='abort') EXECUTE FUNCTION public.inject_failure()""")
                denied("abort",reserve("fail",100),"simulated_outbox_failure")
                assert query(tx("abort","SELECT count(*) FROM nimmee_billing.usage_hold"))=="0"
                assert query(tx("abort","SELECT sum(included_held) FROM nimmee_billing.allowance"))=="0"
                print("PASS row policies, missing context/price/isolation; induced outbox failure rolls back full reservation",flush=True)
                query("""DELETE FROM nimmee_billing.allowance WHERE workspace_id='invalid' AND id='w1'""")
                denied("invalid",reserve("missingWindow",1),"invalid_allowance_windows")
                query("""INSERT INTO nimmee_billing.allowance(workspace_id,kind,id,starts_at,ends_at,included_limit)
                       VALUES ('invalid','month','overlap','2027-02-01T00:00:01Z','2027-02-20T00:00:00Z',100)""")
                denied("invalid",reserve("overlap",1,"2027-02-02T00:00:00Z"),"invalid_allowance_windows")
                # Reopen the same disposable data, not a reconstructed fixture or an application cache.
                def restart_database(abrupt=False):
                    nonlocal server
                    server.send_signal(signal.SIGQUIT if abrupt else signal.SIGINT); server.wait(timeout=6)
                    server=subprocess.Popen(cmd,env=env,stderr=log,stdout=log)
                    for _ in range(70):
                        if server.poll() is not None: raise RuntimeError("Disposable PostgreSQL failed to restart: "+(root/"server.log").read_text()[-3000:])
                        try:
                            if query("SELECT 1")=="1": break
                        except AssertionError: pass
                        time.sleep(.04)
                    else: raise RuntimeError("Disposable PostgreSQL timed out restarting")
                restart_database()
                assert result("prepaid",settle("ok","paid",112))["replay"]
                assert query(tx("prepaid","SELECT prepaid_balance||':'||prepaid_held FROM nimmee_billing.wallet"))=="38:0"
                assert query(tx("prepaid","SELECT count(*) FROM nimmee_billing.dispatch_outbox"))=="1"
                assert result("collisiona",settle("charge","shared",12))["replay"]
                assert query(tx("collisionb","SELECT count(*) FROM nimmee_billing.charge_binding WHERE receipt_id='shared'"))=="0"
                print("PASS missing and overlapping windows fail closed; binding, receipt and balance survive database restart",flush=True)
                def take(key,at=AT):
                    return f"SELECT nimmee_billing.take_synthetic({literal(key)},{literal(at)})"
                def cancel(key):
                    return f"SELECT nimmee_billing.cancel_pending({literal(key)})"
                def recover(key):
                    return f"SELECT nimmee_billing.reconcile_bound({literal(key)},{literal(NEXT)})"
                result("ambiguous",reserve("amb",12))
                query("""INSERT INTO nimmee_billing.allowance(workspace_id,kind,id,starts_at,ends_at,included_limit)
                    VALUES ('ambiguous','month','overlap','2027-01-15T00:00Z','2027-02-02T00:00Z',100)""")
                denied("ambiguous",take("amb"),"dispatch_unavailable")
                assert result("ambiguous",reserve("amb",12))["state"]=="held"
                print("PASS overlapping active month leaves reservation held",flush=True)
                def balances():
                    return query(tx("cloud","""SELECT prepaid_balance,prepaid_held,
                        (SELECT included_held FROM nimmee_billing.allowance WHERE id='w1'),
                        (SELECT included_held FROM nimmee_billing.allowance WHERE id='m1'),
                        (SELECT prepaid_held FROM nimmee_billing.allowance WHERE id='m1')
                        FROM nimmee_billing.wallet"""))
                query("UPDATE nimmee_billing.wallet SET prepaid_balance=50,allow_prepaid=true WHERE workspace_id='cloud'")
                query("UPDATE nimmee_billing.allowance SET prepaid_limit=30 WHERE workspace_id='cloud' AND kind='month'")
                assert not result("cloud",reserve("expire",125))["replay"]
                assert balances()=="50|25|100|100|25"
                denied("cloud",take("expire",NEXT),"dispatch_unavailable")
                denied("cloud",take("expire","2027-01-31T00:00:00Z"),"dispatch_unavailable")
                denied("other",take("expire"),"dispatch_unavailable")
                denied("other",cancel("expire"),"cancel_unavailable")
                query("UPDATE nimmee_billing.wallet SET allow_prepaid=false WHERE workspace_id='cloud'")
                denied("cloud",take("expire"),"dispatch_unavailable")
                assert query(tx("cloud",cancel("expire")))=="cancelled"
                assert query(tx("cloud",cancel("expire")))=="cancelled"
                assert balances()=="50|0|0|0|0"
                assert result("cloud",reserve("expire",125,NEXT))["state"]=="cancelled"
                assert not result("cloud",take("expire"))["dispatch"]
                query(tx("cloud",bind("expire","void",1),"receipt_verifier"),"charge_binding_rejected")
                query("UPDATE nimmee_billing.wallet SET allow_prepaid=true WHERE workspace_id='cloud'")
                result("cloud",reserve("one",120))
                assert race("cloud",take("one"),cancel("one"))["dispatch"]
                denied("cloud",cancel("one"),"cancel_unavailable")
                denied("cloud",recover("one"),"reconciliation_pending")
                assert result("cloud",take("one"))=={"dispatch":False,"state":"unknown"}
                assert balances()=="50|20|100|100|20"
                trusted("cloud","one","cloud-one",105)
                denied("other",recover("one"),"reconciliation_pending")
                assert result("cloud",recover("one"))["prepaid"]=="5"
                assert result("cloud",recover("one"))["replay"]
                assert balances()=="45|0|0|0|0"
                assert query(tx("cloud","SELECT included_used FROM nimmee_billing.allowance WHERE kind='week' ORDER BY id"))=="100\n0\n0"
                result("cloud",reserve("race",10,NEXT))
                assert race("cloud",take("race",NEXT),take("race",NEXT))["dispatch"]
                assert not result("cloud",take("race",NEXT))["dispatch"]
                trusted("cloud","race","race-recovered",2)
                assert not result("cloud",recover("race"))["replay"]
                print("PASS claim races, cancellation, consent, replay, original windows and receipt recovery",flush=True)

                def pump():
                    pending=query(tx("cloud","""SELECT o.hold_id FROM nimmee_billing.dispatch_outbox o
                        JOIN nimmee_billing.usage_hold h ON (h.workspace_id,h.id)=(o.workspace_id,o.hold_id)
                        WHERE h.provider_id='synthetic' AND h.state='held' ORDER BY o.created_at,o.hold_id LIMIT 1"""))
                    if not pending:
                        return None
                    ticket=result("cloud",take(pending,NEXT))
                    if not ticket["dispatch"]:
                        return None
                    return subprocess.run([sys.executable,"-I",str(HERE/"synthetic_job.py"),str(root/"receipt.json")],
                        input=json.dumps(ticket),text=True,timeout=8,check=True).returncode

                result("cloud",reserve("work",12,NEXT))
                assert pump()==0
                assert pump() is None
                assert result("cloud",reserve("work",12,NEXT))["state"]=="unknown"
                denied("cloud",recover("work"),"reconciliation_pending")
                restart_database(abrupt=True)
                assert pump() is None
                scan=f"SELECT nimmee_billing.reconcile_next({literal(NEXT)})"
                assert result("cloud",scan)=={"recovered":False}
                result("cloud",reserve("waiting",5,NEXT))
                assert result("cloud",take("waiting",NEXT))["dispatch"]
                receipt=json.loads((root/"receipt.json").read_text())
                assert receipt==dict(workspace="cloud",hold="work",run="run-work",account="acct",
                                     receipt="synthetic-work",actual=4,output=30)
                trusted(receipt["workspace"],receipt["hold"],receipt["receipt"],receipt["actual"],account=receipt["account"])
                restart_database()
                assert result("other",scan)=={"recovered":False}
                denied("cloud","SELECT nimmee_billing.reconcile_next(NULL)","invalid_recovery_clock")
                recovered=race("cloud",scan,scan)
                assert recovered["recovered"] and recovered["settlement"]["id"]=="work"
                assert recovered["settlement"]["included"]=="4"
                assert result("cloud",scan)=={"recovered":False}
                assert result("cloud",take("waiting",NEXT))=={"dispatch":False,"state":"unknown"}
                assert query(tx("cloud","SELECT included_held FROM nimmee_billing.allowance WHERE id='w2'"))=="5"
                print("PASS two database restarts and competing recovery scans skip unverified holds",flush=True)
                assert result("cloud",recover("work"))["replay"]
                assert pump() is None
                assert query(tx("cloud","SELECT included_used FROM nimmee_billing.allowance WHERE id='w2'"))=="6"
                print("PASS disposable outbox to subprocess, lost response, verified recovery and no repeat effect",flush=True)
                def scheduler(phase,*args):
                    node=shutil.which("node")
                    if not node:
                        raise RuntimeError("Node 24 required for scheduler integration")
                    subprocess.run([node,str(HERE/"disposable-scheduler.ts"),phase,*args],cwd=root,
                        env={**env,"NIMMEE_DISPOSABLE":"scheduled"},check=True,timeout=20)

                scheduler("deliver")
                duplicate=reserve("extra",12,NEXT,attempt=2,run_id="run",step="plan",account="account0")
                denied("scheduled",duplicate,"scheduler_conflict")
                assert query(tx("scheduled","SELECT count(*) FROM nimmee_billing.dispatch_outbox"))=="1"
                assert query(tx("scheduled","SELECT included_held FROM nimmee_billing.allowance WHERE id='w2'"))=="12"
                restart_database()
                proof=json.loads((root/"scheduled.json").read_text())
                assert proof==dict(hold="hold",account="account0",receipt="scheduled-receipt",actual=3,output=12)
                trusted("scheduled",proof["hold"],proof["receipt"],proof["actual"],account=proof["account"])
                scheduler("recover")
                assert query(tx("scheduled","SELECT included_used,included_held FROM nimmee_billing.allowance WHERE id='w2'"))=="3|0"
                assert query(tx("scheduled","SELECT count(*) FROM nimmee_billing.dispatch_outbox"))=="1"
                print("PASS scheduled route to reservation, execution, restart, verified recovery and replay",flush=True)
                denied("scheduled",duplicate,"scheduler_conflict")
                result("scheduled",reserve("legacy",1,NEXT,run_id="legacy-run",step="plan"))
                result("scheduled",reserve("legacy2",1,NEXT,attempt=2,run_id="legacy-run",step="plan"))
                denied("scheduled","""SELECT nimmee_billing.schedule_synthetic(
                    '{"workspace":"scheduled","run":"legacy-run","step":"plan"}', '{}', 3, now())""","scheduler_conflict")
                print("PASS scheduler and ordinary reserve exclude duplicate steps in both directions",flush=True)
                tenant="aaaaaaaa-0000-4000-8000-000000000001"
                worker="aaaaaaaa-0000-4000-8000-000000000002"
                routine="aaaaaaaa-0000-4000-8000-000000000003"
                query(f"""GRANT USAGE ON SCHEMA cloud_queue TO ledger_worker;
                    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA cloud_queue TO ledger_worker;
                    GRANT SELECT,UPDATE,INSERT ON ALL TABLES IN SCHEMA cloud_queue TO ledger_worker;
                    REVOKE INSERT,UPDATE ON nimmee_billing.delivery_command FROM ledger_worker;
                    REVOKE EXECUTE ON FUNCTION nimmee_billing.enqueue_delivery(uuid,bigint,bigint,timestamptz,timestamptz,timestamptz,
                      nimmee_billing.ident,nimmee_billing.ident,nimmee_billing.ident,text) FROM ledger_worker;
                    INSERT INTO cloud_queue.routine(workspace,id,owner_id,revision,grant_revision,enabled,next_due)
                    VALUES('{tenant}','{routine}',gen_random_uuid(),1,1,true,'2027-01-31T23:59:30Z')""")
                query("""CREATE ROLE queue_producer NOLOGIN NOSUPERUSER NOBYPASSRLS;
                    GRANT USAGE ON SCHEMA nimmee_billing,cloud_queue TO queue_producer;
                    GRANT SELECT,UPDATE(next_due) ON cloud_queue.routine TO queue_producer;
                    GRANT SELECT,INSERT,UPDATE(generation) ON cloud_queue.occurrence TO queue_producer;
                    GRANT SELECT,UPDATE(prepaid_held) ON nimmee_billing.wallet TO queue_producer;
                    GRANT SELECT ON nimmee_billing.usage_hold TO queue_producer;
                    GRANT SELECT,INSERT ON nimmee_billing.delivery_command TO queue_producer;
                    GRANT EXECUTE ON FUNCTION cloud_queue.scope_id(),nimmee_billing.require_context(),
                      cloud_queue.enqueue(uuid,bigint,bigint,timestamptz,timestamptz,timestamptz),
                      nimmee_billing.enqueue_delivery(uuid,bigint,bigint,timestamptz,timestamptz,timestamptz,
                        nimmee_billing.ident,nimmee_billing.ident,nimmee_billing.ident,text) TO queue_producer;""")
                from history_check import start_history, single, pagination
                subprocess.run(cli+["-f",str(HERE/"004_history.sql")],env=env,check=True,timeout=12)
                page=start_history(query,tenant,routine,NEXT)
                def produce(r,slot,following,hold):
                    after=literal(following) if following else "NULL"
                    return (f"SELECT nimmee_billing.enqueue_delivery('{r}',1,1,'{slot}',{after},'{slot}',"
                            f"'plan','{hold}','req',repeat('a',64))")
                before="2027-01-31T23:59:30Z"
                create=produce(routine,before,NEXT,"queued")
                denied(tenant,create,"42501")
                query(tx(tenant,create+"; SELECT 1/0","queue_producer"),"division by zero")
                assert query(tx(tenant,"SELECT count(*) FROM cloud_queue.occurrence"))=="0"
                assert query(tx(tenant,"SELECT count(*) FROM nimmee_billing.delivery_command"))=="0"
                job=query(tx(tenant,create,"queue_producer"))
                single(page,job,"queued")
                assert query(tx(tenant,create,"queue_producer"))==job
                query(tx(tenant,produce(routine,before,NEXT,"changed"),"queue_producer"),"delivery_command_conflict")
                command=dict(workspace=tenant,run=job,step="plan",attempt=1,hold="queued",request="req",intentDigest="a"*64)
                print("PASS atomic scheduled command creation, rollback, role separation and replay",flush=True)
                first=result(tenant,f"SELECT cloud_queue.claim_delivery('{worker}','2027-01-31T23:59:30Z')")
                offer=result(tenant,f"SELECT cloud_queue.claim_delivery('{worker}','{NEXT}')")
                single(page,job,"leased")
                assert first["run"]==offer["run"]==job and offer["generation"]==2
                denied("other",f"SELECT nimmee_billing.admit_delivery('{job}','{worker}',1,'{{}}','{{}}',1,'{NEXT}')","delivery_scope")
                denied(tenant,f"SELECT cloud_queue.accept_delivery('{job}','{worker}',2,'{NEXT}')","delivery_bridge_required")
                denied(tenant,reserve("legacy-bypass",12,NEXT,run_id=job,step="other"),"delivery_bridge_required")
                denied(tenant,take("legacy-bypass",NEXT),"dispatch_unavailable")
                assert query(tx(tenant,"SELECT count(*) FROM cloud_queue.occurrence WHERE accepted_at IS NOT NULL"))=="0"
                assert query(tx(tenant,"SELECT count(*) FROM nimmee_billing.usage_hold"))=="0"
                scheduler("queue",job,str(offer["generation"]))
                assert query(tx(tenant,"SELECT count(*) FROM cloud_queue.occurrence WHERE accepted_at IS NOT NULL"))=="1"
                assert query(tx(tenant,"SELECT included_held FROM nimmee_billing.allowance WHERE id='w2'"))=="12"
                restart_database(abrupt=True)
                assert result(tenant,f"SELECT cloud_queue.claim_delivery('{worker}','{LATER}')") is None
                single(page,job,"reconciling")
                proof=json.loads((root/"queued.json").read_text())
                assert proof==dict(hold="queued",account="account0",receipt="queue-receipt",actual=3,output=12)
                trusted(tenant,proof["hold"],proof["receipt"],proof["actual"],account=proof["account"])
                scheduler("queue-recover",job,str(offer["generation"]))
                assert query(tx(tenant,"SELECT included_used,included_held FROM nimmee_billing.allowance WHERE id='w2'"))=="3|0"
                assert query(tx(tenant,"SELECT count(*) FROM nimmee_billing.dispatch_outbox"))=="1"
                print("PASS atomic queue admission, denied and rolled back offers, immediate shutdown and single settlement",flush=True)
                earlier=single(page,job,"settled")
                other_job=query(tx(tenant,produce(routine,NEXT,LATER,"queued-race"),"queue_producer"))
                pagination(page,other_job,earlier)
                continuation=page(size=1)["next"]
                newer=query(tx(tenant,produce(routine,LATER,None,"history-newer"),"queue_producer"))
                restart_database(abrupt=True)
                assert page(size=1)["next"]==newer
                assert page(cursor=continuation,size=1)==dict(rows=[earlier],next=None)
                print("PASS history continuation after newer insert and immediate shutdown",flush=True)
                other_command={**command,"run":other_job,"hold":"queued-race"}
                payload=literal(json.dumps(other_command))
                assert query(tx(tenant,f"SELECT command={payload}::jsonb FROM nimmee_billing.delivery_command WHERE job='{other_job}'"))=="t"
                other_offer=result(tenant,f"SELECT cloud_queue.claim_delivery('{worker}','{NEXT}')")
                assert other_offer["run"]==other_job and other_offer["generation"]==1
                scheduler("queue-plan",other_job,str(other_offer["generation"]))
                plan=literal((root/(other_job+".json")).read_text())
                submit=f"SELECT nimmee_billing.admit_delivery('{other_job}','{worker}',1,{payload},{plan},1,'{NEXT}')"
                winner=race(tenant,submit,submit)
                assert winner["dispatch"] and winner["hold"]=="queued-race"
                assert result(tenant,submit)==dict(dispatch=False,state="unknown")
                assert query(tx(tenant,"SELECT included_held FROM nimmee_billing.allowance WHERE id='w2'"))=="12"
                assert query(tx(tenant,"SELECT count(*) FROM nimmee_billing.dispatch_outbox"))=="2"
                print("PASS lease rollover and concurrent queue admission produce one ticket per occurrence",flush=True)
                third="aaaaaaaa-0000-4000-8000-000000000004"
                query(f"INSERT INTO cloud_queue.routine(workspace,id,owner_id,revision,grant_revision,enabled,next_due) VALUES('{tenant}','{third}',gen_random_uuid(),1,1,true,'{NEXT}')")
                other_job=query(tx(tenant,produce(third,NEXT,None,"blocked"),"queue_producer"))
                page(cursor=other_job,deny=True)
                print("PASS history refuses a real foreign routine cursor",flush=True)
                payload=literal(json.dumps({**command,"run":other_job,"hold":"blocked"}))
                assert query(tx(tenant,f"SELECT command={payload}::jsonb FROM nimmee_billing.delivery_command WHERE job='{other_job}'"))=="t"
                assert result(tenant,f"SELECT cloud_queue.claim_delivery('{worker}','{NEXT}')")["run"]==other_job
                trusted(tenant,"queued-race","race-final",1,account="account0")
                result(tenant,f"SELECT nimmee_billing.reconcile_next('{NEXT}')")
                scheduler("queue-plan",other_job,"1")
                plan=literal((root/(other_job+".json")).read_text())
                query(f"UPDATE cloud_queue.routine SET enabled=false WHERE workspace='{tenant}'")
                page(deny=True)
                page(epoch=2,cursor=job,deny=True)
                assert page(epoch=2)==dict(rows=[],next=None)
                print("PASS history authority change",flush=True)
                denied(tenant,f"SELECT nimmee_billing.admit_delivery('{other_job}','{worker}',1,{payload},{plan},1,'{NEXT}')","stale_delivery")
                denied(tenant,f"SELECT nimmee_billing.schedule_synthetic({payload},{plan},1,'{NEXT}')","delivery_bridge_required")
                denied(tenant,reserve("after-disable",12,NEXT,run_id=other_job),"delivery_bridge_required")
                print("PASS disabled routine and legacy entry paths cannot acknowledge or reserve registered deliveries",flush=True)
                elapsed=[]
                for i in range(24):
                    run_id=f"timed{i}"
                    start=time.perf_counter()
                    result("bench",reserve(run_id,1))
                    trusted("bench",run_id,run_id,1)
                    assert result("bench",settle(run_id,run_id,1))["included"]=="1"
                    elapsed.append((time.perf_counter()-start)*1000)
                elapsed.sort()
                assert query(tx("bench","SELECT count(*) FROM nimmee_billing.settlement"))=="24"
                print(f"BENCH 24 reserve-bind-settle triplets including three psql processes each; "
                      f"p50={elapsed[11]:.3f}ms p95={elapsed[22]:.3f}ms",
                      flush=True)
            finally:
                if server.poll() is None:
                    server.send_signal(signal.SIGINT)
                    try: server.wait(timeout=6)
                    except subprocess.TimeoutExpired:
                        server.kill();server.wait()
if __name__=="__main__":
    if sys.argv[1:]==["--verify-reviewed-base"]:
        run(reviewed=True)
    elif sys.argv[1:]:
        raise SystemExit("The only optional argument is --verify-reviewed-base")
    run()
