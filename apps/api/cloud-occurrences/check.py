from pathlib import Path
import json
import os
import subprocess
import tempfile
import time

BIN = Path("/usr/lib/postgresql/16/bin")
HERE = Path(__file__).resolve().parent
W, OTHER, R, OWNER, A, B = [f"00000000-0000-4000-8000-{n:012}" for n in range(6)]


def check(root):
    data = root / "db"
    env = dict(PATH=str(BIN)+os.pathsep+os.defpath, HOME=str(root), PGHOST=str(root),
               PGUSER="admin", PGDATABASE="postgres", LANG="C", PGOPTIONS="-c timezone=UTC")
    def run(*args):
        subprocess.run(args, env=env, check=True, timeout=20, stdout=subprocess.DEVNULL)

    run("initdb", "-D", data, "-U", "admin", "--locale=C", "--encoding=UTF8",
        "--auth-host=reject", "--auth-local=trust")
    ctl = ["pg_ctl", "-D", data, "-l", root/"postgres.log", "-w"]
    run(*ctl, "-o", f"-k {root} -c listen_addresses= -c unix_socket_permissions=0700", "start")
    cli = ["psql", "-XqAt", "-v", "ON_ERROR_STOP=1"]
    def sql(statement, error=None):
        p = subprocess.run(cli+["-c", statement], env=env, text=True, capture_output=True, timeout=10)
        if error:
            assert p.returncode and error in p.stderr, (p.stdout,p.stderr)
        else:
            assert p.returncode == 0, p.stderr
        return p.stdout.strip()

    def tx(body, workspace=W):
        return (f"BEGIN ISOLATION LEVEL SERIALIZABLE; SET LOCAL ROLE consumer; "
                f"SET LOCAL nimmee.workspace_id='{workspace}'; SET LOCAL search_path=cloud_queue,pg_catalog; "
                f"SET LOCAL statement_timeout='6s'; {body}; COMMIT")
    def instant(seconds):
        return f"timestamptz '2027-01-01 00:00Z'+interval '{seconds} seconds'"
    def enqueue(slot, after, now, epoch=1):
        return f"SELECT enqueue('{R}',1,{epoch},{instant(slot)},{instant(after)},{instant(now)})"
    def claim(worker, now):
        return f"SELECT claim_delivery('{worker}',{instant(now)})"
    def take(worker, now):
        return json.loads(sql(tx(claim(worker,now))))
    def accept(job, worker, generation, now):
        return f"SELECT accept_delivery('{job}','{worker}',{generation},{instant(now)})"

    try:
        assert sql("SHOW listen_addresses")==""
        run(*cli,"-f",HERE/"queue.sql")
        sql(f"""CREATE ROLE consumer NOLOGIN NOBYPASSRLS;
            GRANT USAGE ON SCHEMA cloud_queue TO consumer;
            GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA cloud_queue TO consumer;
            GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA cloud_queue TO consumer;
            INSERT INTO cloud_queue.routine VALUES ('{W}','{R}','{OWNER}',1,1,true,{instant(0)})""")
        sql("SELECT cloud_queue.scope_id()","invalid_context")
        sql(tx(enqueue(0,60,-1)),"not_due")
        sql(tx(enqueue(0,0,0)),"not_due")
        first = sql(tx(enqueue(0,60,0)))
        assert first == sql(tx(enqueue(0,60,-1)))
        sql(tx(enqueue(0,120,0)),"slot_conflict")
        assert sql(tx(claim(A,0),OTHER))=="null"
        assert sql(tx("SELECT count(*) FROM occurrence"))=="1"
        with subprocess.Popen(cli+["-c",tx(claim(A,0)+"; SELECT pg_sleep(2)")],
                              env={**env,"PGAPPNAME":"held_claim"},stdout=subprocess.PIPE,text=True) as p:
            for _ in range(80):
                if sql("SELECT count(*) FROM pg_stat_activity WHERE application_name='held_claim' AND wait_event='PgSleep'")=="1":
                    break
                time.sleep(.02)
            else:
                raise AssertionError("Claim never held")
            assert take(B,0) is None
            output=p.communicate(timeout=6)[0]
            assert p.returncode==0 and json.loads(output)["run"]==first
        run(*ctl,"restart")
        assert take(B,29) is None
        retry=take(B,30)
        assert retry["run"]==first and retry["generation"]==2
        sql(tx(accept(first,A,1,30)),"stale_delivery")
        sql(tx(accept(first,B,2,29)),"stale_delivery")
        sql(tx(accept(first,B,2,60)),"stale_delivery")
        sql(tx(accept(first,B,2,31)+"; SELECT 1/0"),"division by zero")
        assert sql(tx(accept(first,B,2,31)))=="t"
        assert sql(tx(accept(first,B,2,90)))=="f"
        assert take(B,90) is None
        print("PASS slot replay, tenant isolation, concurrent claims, restart, generation fencing and atomic rollback")
        second=sql(tx(enqueue(60,120,60)))
        for i in range(5):
            item=take(A,60+30*i)
            assert item["run"]==second and item["generation"]==i+1
        assert take(A,210) is None
        for i,change in enumerate(("enabled=false","grant_revision=2","revision=2",f"owner_id='{OTHER}'")):
            slot=120+60*i
            now=slot+90
            job=sql(tx(enqueue(slot,slot+60,now,1+2*i)))
            offer=take(B,now)
            assert offer["run"]==job and offer["authorityEpoch"]==str(1+2*i)
            sql(tx("UPDATE routine SET "+change))
            sql(tx(accept(job,B,1,now+1)),"stale_delivery")
            sql(tx(f"UPDATE routine SET enabled=true,grant_revision=1,revision=1,owner_id='{OWNER}'"))
            sql(tx(accept(job,B,1,now+2)),"stale_delivery")
            sql(tx(enqueue(slot+60,slot+120,now,1+2*i)),"not_due")
            assert take(A,now+31) is None
            sql(tx("UPDATE routine SET authority_epoch=1"),"immutable_authority")
        run(*ctl,"restart")
        assert take(A,500) is None
        assert sql(tx("SELECT authority_epoch FROM routine"))=="9"
        print("PASS restored grants, revisions, owners and enablement cannot revive stale offers after restart")
        assert sql(tx("SELECT count(*) FROM occurrence WHERE accepted_at IS NOT NULL"))=="1"
        print("PASS bounded redelivery, no starvation, disabled routine, owner and grant changes")
    finally:
        run(*ctl,"stop")


if __name__=="__main__":
    if os.geteuid()==0 or not __debug__:
        raise RuntimeError("Use an unprivileged user with assertions enabled")
    with tempfile.TemporaryDirectory(prefix="queue-",dir="/tmp") as directory:
        check(Path(directory))
