"""Native read-only composition gate. Creates and destroys a private PostgreSQL 16 cluster."""
import argparse
from pathlib import Path
import os
import shutil
import signal
import subprocess
import sys
from tempfile import TemporaryDirectory
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "usage-report-fixture"))
from report import query_report
from server import FixtureAuthority, serve

A = "aaaaaaaa-0000-4000-8000-000000000101"
B = "aaaaaaaa-0000-4000-8000-000000000102"
OWNER_A = "aaaaaaaa-0000-4000-8000-000000000111"
OWNER_B = "aaaaaaaa-0000-4000-8000-000000000112"
OWNER_C = "aaaaaaaa-0000-4000-8000-000000000113"
ROUTINE_A = "aaaaaaaa-0000-4000-8000-000000000121"
ROUTINE_B = "aaaaaaaa-0000-4000-8000-000000000122"
ROUTINE_C = "aaaaaaaa-0000-4000-8000-000000000123"
TODAY = "2027-02-02"
BIG = 9007199254740993


def run(browser):
    if os.name != "posix" or os.geteuid() == 0:
        raise RuntimeError("Unprivileged POSIX user required")
    bindir = Path(os.environ.get("PG_BINDIR", Path(shutil.which("initdb") or "/missing/initdb").parent)).resolve()
    for tool in ("initdb", "postgres", "psql"):
        if not (bindir / tool).is_file():
            raise RuntimeError("Use PG_BINDIR pointing to verified PostgreSQL 16")
    node = shutil.which("node")
    if not node:
        raise RuntimeError("Node 24 required")
    browser_env = {}
    if browser:
        for key in ("PLAYWRIGHT_MODULE", "CHROMIUM_PATH"):
            if key not in os.environ:
                raise RuntimeError("Verified Playwright and sandbox-capable Chromium required")
            browser_env[key] = os.environ[key]
    with TemporaryDirectory(prefix="nimmee-usage-history-") as temp:
        root = Path(temp)
        data, sock = root / "db", root / "s"
        sock.mkdir(mode=0o700)
        env = dict(PATH=str(bindir)+os.pathsep+os.defpath, HOME=str(root), LANG="C", LC_ALL="C",
                   PGHOST=str(sock), PGPORT="5432", PGDATABASE="postgres", PGUSER="test_admin", PGCLIENTENCODING="UTF8")
        init = [str(bindir/"initdb"), "-D", str(data), "--no-instructions", "-U", "test_admin",
                "--auth-local=trust", "--auth-host=reject", "--locale=C", "--encoding=UTF8"]
        if os.environ.get("PG_SHAREDIR"):
            init.extend(["-L", str(Path(os.environ["PG_SHAREDIR"]).resolve())])
        subprocess.run(init, env=env, stdout=subprocess.DEVNULL, check=True, timeout=30)
        cmd = [str(bindir/"postgres"), "-D", str(data), "-k", str(sock), "-c", "listen_addresses=",
               "-c", "unix_socket_permissions=0700", "-c", "shared_buffers=16MB", "-c", "max_connections=8",
               "-c", "autovacuum=off", "-c", "jit=off", "-c", "timezone=UTC"]
        cli = [str(bindir/"psql"), "-X", "-qAt", "-v", "ON_ERROR_STOP=1"]

        def query(sql):
            result = subprocess.run(cli, env=env, input=sql, capture_output=True, encoding="utf-8", timeout=12)
            if result.returncode:
                raise RuntimeError("Private PostgreSQL statement failed")
            return result.stdout.strip()

        def tx(workspace, sql):
            assert workspace in (A, B)
            return query(f"BEGIN ISOLATION LEVEL SERIALIZABLE; SET LOCAL nimmee.workspace_id='{workspace}'; {sql}; COMMIT;")

        def snapshot():
            # All durable tables in both fixture schemas, including sibling rows, not merely counts.
            tables = ("nimmee_billing.wallet", "nimmee_billing.allowance", "nimmee_billing.rate",
                      "nimmee_billing.usage_hold", "nimmee_billing.dispatch_outbox", "nimmee_billing.charge_binding",
                      "nimmee_billing.settlement", "nimmee_billing.quarantined_route", "nimmee_billing.scheduled_step",
                      "nimmee_billing.delivery_command", "cloud_queue.routine", "cloud_queue.occurrence",
                      "fixture_access.member", "fixture_access.device")
            return tuple(query(f"SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]') FROM {table} t;")
                         for table in tables)

        def stop(pg):
            if pg.poll() is None:
                pg.send_signal(signal.SIGINT)
            try:
                pg.wait(timeout=10)
            except subprocess.TimeoutExpired:
                pg.kill()
                pg.wait()
                raise RuntimeError("Private database shutdown exceeded bound")

        with (root/"postgres.log").open("w") as log:
            def launch():
                pg = subprocess.Popen(cmd, env=env, stdout=log, stderr=log)
                try:
                    for _ in range(100):
                        if pg.poll() is not None:
                            raise RuntimeError("Private database stopped")
                        try:
                            if query("SELECT 1;") == "1":
                                return pg
                        except RuntimeError:
                            pass
                        time.sleep(.05)
                    raise RuntimeError("Private database startup timed out")
                except BaseException:
                    stop(pg)
                    raise

            pg = launch()
            hosts = []
            try:
                assert query("SHOW listen_addresses;") == "" and query("SHOW unix_socket_permissions;") == "0700"
                assert query("SHOW server_version_num;").startswith("16")
                billing = HERE.parent/"billing"
                for file in (billing/"001_usage.sql", billing/"002_scheduler.sql", HERE.parent/"cloud-occurrences"/"queue.sql",
                             billing/"003_delivery.sql", billing/"004_history.sql"):
                    query(file.read_text())
                cloud = HERE.parent / "cloud-execution-fixture"
                query((cloud / "enrollment.sql").read_text())
                query(f"""INSERT INTO fixture_access.member (workspace, subject, revision, enabled) VALUES
                    ('{A}', '{OWNER_A}', 1, true),
                    ('{B}', '{OWNER_B}', 1, true),
                    ('{A}', '{OWNER_C}', 1, true);
                  INSERT INTO fixture_access.device (workspace, subject, device, revision, active)
                    SELECT workspace, subject, 1, 1, true FROM fixture_access.member;""")
                query((cloud / "authority.sql").read_text())
                # Identical read-only grants from each existing disposable harness. No new product grants.
                query("""CREATE ROLE usage_reader NOLOGIN NOSUPERUSER NOBYPASSRLS;
                  GRANT USAGE ON SCHEMA nimmee_billing TO usage_reader;
                  GRANT SELECT(workspace_id,prepaid_balance,prepaid_held) ON nimmee_billing.wallet TO usage_reader;
                  GRANT SELECT(workspace_id,kind,starts_at,ends_at,included_limit,included_used,included_held,prepaid_limit,prepaid_used,prepaid_held) ON nimmee_billing.allowance TO usage_reader;
                  GRANT SELECT(workspace_id,provider_id,state,max_cost,included,prepaid,created_at) ON nimmee_billing.usage_hold TO usage_reader;
                  GRANT SELECT(workspace_id,provider_id,reported,included,prepaid,operator_risk,at) ON nimmee_billing.settlement TO usage_reader;
                  CREATE ROLE history_reader NOLOGIN NOSUPERUSER NOBYPASSRLS;
                  GRANT USAGE ON SCHEMA nimmee_billing,cloud_queue TO history_reader;
                  GRANT SELECT(workspace,id,owner_id,revision,grant_revision,enabled,authority_epoch) ON cloud_queue.routine TO history_reader;
                  GRANT EXECUTE ON FUNCTION cloud_queue.scope_id() TO history_reader;
                  GRANT EXECUTE ON FUNCTION nimmee_billing.run_history(uuid,bigint,uuid,integer,timestamptz) TO history_reader;""")
                query(f"""INSERT INTO nimmee_billing.wallet(workspace_id) VALUES ('{A}'),('{B}');
                  INSERT INTO nimmee_billing.allowance(workspace_id,kind,id,starts_at,ends_at,included_limit)
                    SELECT workspace_id,x.k,x.i,x.s::timestamptz,x.e::timestamptz,999999999999999999
                    FROM nimmee_billing.wallet CROSS JOIN (VALUES
                    ('week','w2','2027-02-01T00:00:00Z','2027-02-08T00:00:00Z'),
                    ('month','m2','2027-02-01T00:00:00Z','2027-03-01T00:00:00Z')) x(k,i,s,e);
                  INSERT INTO nimmee_billing.rate(workspace_id,route_id,revision,provider_id,starts_at,ends_at)
                    SELECT workspace_id,'r','v1','synthetic','2027-02-01','2027-03-01' FROM nimmee_billing.wallet;
                  INSERT INTO cloud_queue.routine(workspace,id,owner_id,revision,grant_revision,enabled,next_due) VALUES
                    ('{A}','{ROUTINE_A}','{OWNER_A}',1,1,true,'2027-02-01T00:00:00Z'),
                    ('{B}','{ROUTINE_B}','{OWNER_B}',1,1,true,'2027-02-01T00:04:00Z'),
                    ('{A}','{ROUTINE_C}','{OWNER_C}',1,1,true,'2027-02-01T00:09:00Z');""")
                # Both histories use the existing native scheduler; ledger reservations are independent
                # synthetic events, not inferred as monetary attribution to these occurrences.
                for w, routine, slot, kind in ((A, ROUTINE_A, "00:00", "primary"),
                                                (B, ROUTINE_B, "00:04", "foreign"),
                                                (A, ROUTINE_C, "00:09", "sibling")):
                    run_id = tx(w, f"SELECT nimmee_billing.enqueue_delivery('{routine}',1,1,'2027-02-01T{slot}:00Z',NULL,'2027-02-01T00:10:00Z','plan','fixture-{kind}','req',repeat('a',64));")
                    assert len(run_id) == 36
                for w, amount, suffix in ((A, BIG, "primary"), (B, 7, "foreign")):
                    tx(w, f"SELECT nimmee_billing.reserve('settled-{suffix}','usage-{suffix}','step',1,'r','v1','synthetic','account',{amount},'2027-02-01T00:00:00Z'); SELECT nimmee_billing.bind_charge('settled-{suffix}','synthetic','account','receipt-{suffix}',{amount}); SELECT nimmee_billing.settle('settled-{suffix}','synthetic','account','receipt-{suffix}',{amount},'2027-02-01T00:01:00Z');")
                tx(A, """SELECT nimmee_billing.reserve('held-fixture','usage-held','step',1,'r','v1','synthetic','account',20,'2027-02-01T00:02:00Z');
                  SELECT nimmee_billing.reserve('unknown-fixture','usage-unknown','step',1,'r','v1','synthetic','account',30,'2027-02-01T00:03:00Z');
                  SELECT nimmee_billing.mark_unknown('unknown-fixture');""")
                before = snapshot()
                def usage(w, start, end):
                    return query_report(cli, env, w, start, end, TODAY)
                assert usage(A, "2027-02-01", "2027-02-03")["realizedTotal"]["reported"] == str(BIG)
                assert usage(B, "2027-02-01", "2027-02-03")["realizedTotal"]["reported"] == "7"
                # Actual restart before composed reads; durable evidence must survive unchanged.
                stop(pg)
                pg = None
                pg = launch()
                assert snapshot() == before
                child_env = {**env, **browser_env, "PG_BINDIR": str(bindir),
                             "NIMMEE_DISPOSABLE": "usage-history-workflow", "FIXTURE_BROWSER": "1" if browser else "0"}
                for workspace, suffix in ((A, "A"), (B, "B")):
                    authority = FixtureAuthority(workspace)
                    host, thread = serve(authority, usage)
                    hosts.append((host, thread))
                    child_env["USAGE_URL_"+suffix] = f"http://127.0.0.1:{host.server_port}"
                    child_env["USAGE_TOKEN_"+suffix] = authority.token
                subprocess.run([node, "--test", "--test-concurrency=1", str(HERE/"native-integration.ts")],
                               cwd=root, env=child_env, check=True, timeout=180)
                assert snapshot() == before
                print("PASS: actual PostgreSQL 16 restart, scoped usage/history reads, sibling isolation, durable rows unchanged")
            finally:
                for host, thread in hosts:
                    host.shutdown()
                    host.server_close()
                    thread.join(timeout=5)
                if pg is not None:
                    stop(pg)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--browser", action="store_true")
    run(parser.parse_args().browser)
