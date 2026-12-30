"""Real disposable PostgreSQL + loopback HTTP integration, optional sandboxed Chromium."""
from pathlib import Path
from tempfile import TemporaryDirectory
import argparse
import json
import os
import shutil
import socket
import subprocess
import sys
import time
from urllib.request import Request, urlopen
from urllib.error import HTTPError

from report import query_report, parse_range, Unavailable
from server import FixtureAuthority, serve

HERE=Path(__file__).resolve().parent
OWNER="fixture-owner"
OTHER="fixture-other"
TODAY="2027-02-02"
START="2027-01-25"
END="2027-02-03"
BIG=9007199254740993

def run(browser):
    if os.name!="posix" or os.geteuid()==0:
        raise RuntimeError("Requires a non-root POSIX user")
    default=Path(shutil.which("initdb") or "/missing/initdb").parent
    bindir=Path(os.environ.get("PG_BINDIR",default)).resolve()
    for exe in ("initdb","postgres","psql"):
        if not (bindir/exe).is_file():
            raise RuntimeError("Use PG_BINDIR pointing to a verified PostgreSQL installation")
    with TemporaryDirectory(prefix="nimmee-usage-report-") as tmp:
        root=Path(tmp); data=root/"db"; sock=root/"s"; sock.mkdir(mode=0o700)
        env=dict(PATH=str(bindir)+os.pathsep+os.defpath,HOME=str(root),LANG="C",LC_ALL="C",
                 PGHOST=str(sock),PGPORT="5432",PGDATABASE="postgres",PGUSER="fixture_admin",PGCLIENTENCODING="UTF8")
        init=[str(bindir/"initdb"),"-D",str(data),"--no-instructions","-U","fixture_admin",
              "--auth-local=trust","--auth-host=reject","--locale=C","--encoding=UTF8"]
        if os.environ.get("PG_SHAREDIR"):
            init.extend(["-L",str(Path(os.environ["PG_SHAREDIR"]).resolve())])
        subprocess.run(init,env=env,stdout=subprocess.DEVNULL,check=True,timeout=30)
        server_cmd=[str(bindir/"postgres"),"-D",str(data),"-k",str(sock),"-c","listen_addresses=",
           "-c","unix_socket_permissions=0700","-c","shared_buffers=16MB","-c","max_connections=8",
           "-c","autovacuum=off","-c","jit=off","-c","timezone=UTC"]
        cli=[str(bindir/"psql"),"-X","-qAt","-v","ON_ERROR_STOP=1","-v","VERBOSITY=verbose"]
        def exec_sql(sql, denied=None):
            p=subprocess.run(cli,env=env,input=sql,capture_output=True,encoding="utf-8",timeout=12)
            if denied:
                assert p.returncode and denied in p.stderr,(p.returncode,p.stderr)
            else:
                assert not p.returncode,p.stderr
            return p.stdout.strip()
        def tx(workspace,sql):
            assert workspace in (OWNER,OTHER)
            return exec_sql(f"BEGIN ISOLATION LEVEL SERIALIZABLE; SET LOCAL nimmee.workspace_id='{workspace}'; {sql}; COMMIT;")
        def reserve(w,h,cost,at,provider="synthetic",route="r"):
            assert w in (OWNER,OTHER) and h in ("late","keep","lost","cancel","risk")
            return tx(w,f"SELECT nimmee_billing.reserve('{h}','run-{h}','step',1,'{route}','v1','{provider}','account',{cost},'{at}');")
        def settle(w,h,receipt,cost,at,provider="synthetic"):
            return tx(w,f"SELECT nimmee_billing.bind_charge('{h}','{provider}','account','{receipt}',{cost}); SELECT nimmee_billing.settle('{h}','{provider}','account','{receipt}',{cost},'{at}');")
        def snapshot():
            # Independently observe all native tables; no output of private IDs/rows.
            return exec_sql("""SELECT jsonb_build_array(
            (SELECT jsonb_agg(to_jsonb(t) ORDER BY workspace_id) FROM nimmee_billing.wallet t),
            (SELECT jsonb_agg(to_jsonb(t) ORDER BY workspace_id,kind,id) FROM nimmee_billing.allowance t),
            (SELECT jsonb_agg(to_jsonb(t) ORDER BY workspace_id,id) FROM nimmee_billing.usage_hold t),
            (SELECT jsonb_agg(to_jsonb(t) ORDER BY workspace_id,hold_id) FROM nimmee_billing.dispatch_outbox t),
            (SELECT jsonb_agg(to_jsonb(t) ORDER BY workspace_id,hold_id) FROM nimmee_billing.charge_binding t),
            (SELECT jsonb_agg(to_jsonb(t) ORDER BY workspace_id,hold_id) FROM nimmee_billing.settlement t),
            (SELECT jsonb_agg(to_jsonb(t) ORDER BY workspace_id,route_id) FROM nimmee_billing.quarantined_route t));""")
        pg=None; http=None; thread=None
        with (root/"postgres.log").open("w") as log:
            def launch():
                p=subprocess.Popen(server_cmd,env=env,stdout=log,stderr=log)
                try:
                    for _ in range(100):
                        if p.poll() is not None: raise RuntimeError("Private database stopped")
                        try:
                            if exec_sql("SELECT 1;")=="1":return p
                        except AssertionError: pass
                        time.sleep(.05)
                    raise RuntimeError("Private database did not start")
                except BaseException:
                    p.terminate();p.wait(timeout=10);raise
            def stop(p):
                p.terminate()
                try:p.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    p.kill();p.wait();raise RuntimeError("Private database shutdown exceeded bound")
            try:
                pg=launch()
                assert exec_sql("SHOW listen_addresses;")=="" and exec_sql("SHOW unix_socket_permissions;")=="0700"
                exec_sql((HERE.parent/"billing"/"001_usage.sql").read_text())
                exec_sql("""CREATE ROLE usage_reader NOLOGIN NOSUPERUSER NOBYPASSRLS;
                 GRANT USAGE ON SCHEMA nimmee_billing TO usage_reader;
                 GRANT SELECT(workspace_id,prepaid_balance,prepaid_held) ON nimmee_billing.wallet TO usage_reader;
                 GRANT SELECT(workspace_id,kind,starts_at,ends_at,included_limit,included_used,included_held,prepaid_limit,prepaid_used,prepaid_held) ON nimmee_billing.allowance TO usage_reader;
                 GRANT SELECT(workspace_id,provider_id,state,max_cost,included,prepaid,created_at) ON nimmee_billing.usage_hold TO usage_reader;
                 GRANT SELECT(workspace_id,provider_id,reported,included,prepaid,operator_risk,at) ON nimmee_billing.settlement TO usage_reader;
                 INSERT INTO nimmee_billing.wallet(workspace_id,prepaid_balance,allow_prepaid)
                 VALUES ('fixture-owner',1000,true),('fixture-other',1000,true);
                 INSERT INTO nimmee_billing.allowance(workspace_id,kind,id,starts_at,ends_at,included_limit,prepaid_limit)
                 SELECT workspace_id,x.k,x.i,x.s::timestamptz,x.e::timestamptz,x.inc,x.cash
                 FROM nimmee_billing.wallet CROSS JOIN (VALUES
                   ('week','w1','2027-01-25T00:00:00Z','2027-02-01T00:00:00Z',999999999999999999::bigint,0::bigint),
                   ('week','w2','2027-02-01T00:00:00Z','2027-02-08T00:00:00Z',100,0),
                   ('month','m1','2027-01-01T00:00:00Z','2027-02-01T00:00:00Z',999999999999999999,1000),
                   ('month','m2','2027-02-01T00:00:00Z','2027-03-01T00:00:00Z',1000,1000)) AS x(k,i,s,e,inc,cash);
                 INSERT INTO nimmee_billing.rate(workspace_id,route_id,revision,provider_id,starts_at,ends_at)
                 SELECT workspace_id,x.route,'v1',x.provider,'2027-01-01','2027-03-01'
                 FROM nimmee_billing.wallet CROSS JOIN (VALUES ('r','synthetic'),('secondary','synthetic-secondary')) x(route,provider);""")
                at1="2027-01-31T23:59:59.999Z"; at2="2027-02-01T00:00:00Z"; at3="2027-02-02T00:00:00Z"
                reserve(OWNER,"late",BIG,at1)
                settle(OWNER,"late","receipt-late",BIG,at2)
                # A settled replay is inert; original windows, not settlement window, are charged.
                settle(OWNER,"late","receipt-late",BIG,at3)
                reserve(OWNER,"keep",20,at2)
                reserve(OWNER,"lost",30,at2)
                tx(OWNER,"SELECT nimmee_billing.mark_unknown('lost');")
                reserve(OWNER,"cancel",5,at2)
                tx(OWNER,"SELECT nimmee_billing.cancel_pending('cancel');")
                reserve(OWNER,"risk",120,at2,provider="synthetic-secondary",route="secondary")
                settle(OWNER,"risk","receipt-risk",130,at3,provider="synthetic-secondary")
                reserve(OTHER,"late",1,at1)
                settle(OTHER,"late","foreign-receipt",1,at2)
                before=snapshot()
                prefix="BEGIN ISOLATION LEVEL SERIALIZABLE READ ONLY; SET LOCAL ROLE usage_reader;"
                assert exec_sql(prefix+" SELECT count(*) FROM nimmee_billing.settlement; COMMIT;")=="0"
                assert exec_sql(prefix+" SET LOCAL nimmee.workspace_id='fixture-owner'; SELECT count(*) FROM nimmee_billing.settlement WHERE workspace_id='fixture-other'; COMMIT;")=="0"
                exec_sql(prefix+" SET LOCAL nimmee.workspace_id='fixture-owner'; SELECT receipt_id FROM nimmee_billing.settlement; COMMIT;","42501")
                exec_sql("BEGIN; SET LOCAL ROLE usage_reader; SET LOCAL nimmee.workspace_id='fixture-owner'; UPDATE nimmee_billing.wallet SET prepaid_balance=0; COMMIT;","42501")
                exec_sql(prefix+" SELECT nimmee_billing.mark_unknown('lost'); COMMIT;","42501")
                def query(w,start,end):
                    return query_report(cli,env,w,start,end,TODAY)
                report=query(OWNER,START,END)
                assert report["realizedTotal"]==dict(count="2",included=str(BIG+50),prepaid="70",risk="10",reported=str(BIG+130)),report
                assert report["heldTotal"]==dict(count="1",included="20",prepaid="0",maximum="20")
                assert report["unknownTotal"]==dict(count="1",included="30",prepaid="0",maximum="30")
                assert report["wallet"]==dict(balance="930",held="0",available="930")
                windows={r["kind"]:r for r in report["allowances"]}
                assert windows["week"]["included_used"]=="50" and windows["week"]["included_held"]=="50"
                assert windows["month"]["prepaid_used"]=="70"
                old=query(OWNER,START,"2027-02-01")
                assert old["realized"]==[] and old["reservations"]==[]
                assert query(OWNER,"2027-02-01","2027-02-02")["realizedTotal"]["reported"]==str(BIG)
                assert query(OTHER,START,END)["realizedTotal"]["reported"]=="1"
                assert exec_sql("SELECT included_used::text FROM nimmee_billing.allowance WHERE workspace_id='fixture-owner' AND id='w1';")==str(BIG)
                assert snapshot()==before
                stop(pg);pg=None;pg=launch()
                assert query(OWNER,START,END)==report and snapshot()==before
                authority=FixtureAuthority(OWNER)
                post_query=[None]
                def guarded_query(w,start,end):
                    value=query(w,start,end)
                    if post_query[0]:post_query[0]()
                    return value
                http,thread=serve(authority,guarded_query)
                base=f"http://127.0.0.1:{http.server_port}"
                cookie="fixture_session="+authority.token
                def get(path,credentials=cookie):
                    try:
                        req=Request(base+path,headers={"Cookie":credentials})
                        with urlopen(req,timeout=12) as response:
                            return response.status,response.read(),response.headers
                    except HTTPError as e:
                        return e.code,e.read(),e.headers
                path=f"/report?start={START}&end={END}"
                status,data,headers=get(path)
                assert status==200 and json.loads(data)==report and headers["Cache-Control"]=="no-store"
                assert b"foreign-receipt" not in data and b"fixture-owner" not in data and b"run-" not in data
                assert get(path,"fixture_session=wrong")[0]==403
                def raw_request(headers,body=b""):
                    request=f"GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{http.server_port}\r\nCookie: {cookie}\r\n".encode()
                    with socket.create_connection(("127.0.0.1",http.server_port),timeout=5) as peer:
                        peer.sendall(request+headers+b"\r\n"+body)
                        answer=b""
                        while True:
                            data=peer.recv(8192)
                            if not data:break
                            answer+=data
                            assert len(answer)<100000
                    return answer
                bad_headers=[
                    (b"Content-Length: 1\r\n",b"x"),
                    (b"Content-Length: 0\r\nContent-Length: 0\r\n",b""),
                    (b"Transfer-Encoding: chunked\r\n",b"0\r\n\r\n"),
                    (b"Malformed bare header\r\nTransfer-Encoding: chunked\r\n",b""),
                    (b"Content-Encoding: gzip\r\n",b""),
                    (b"Trailer: Cookie\r\n",b""),
                    (b"Origin: https://foreign.invalid\r\n",b""),
                    (f"Origin: {base}\r\nOrigin: {base}\r\n".encode(),b""),
                    (b"Sec-Fetch-Site: cross-site\r\n",b""),
                    (b"Sec-Fetch-Site: same-origin\r\nSec-Fetch-Site: same-origin\r\n",b""),
                    (b"X-Test: "+b"x"*2049+b"\r\n",b""),
                    (b"X-Test: x\r\n"*31,b""),
                    (b"Cookie: fixture_session=wrong\r\n",b""),
                    (f"Host: 127.0.0.1:{http.server_port}\r\n".encode(),b""),
                ]
                for headers,body in bad_headers:
                    denied=raw_request(headers,body)
                    assert denied.split(b"\r\n",1)[0].endswith(b"403 Forbidden") and b'"realized"' not in denied
                assert raw_request(f"Origin: {base}\r\nSec-Fetch-Site: same-origin\r\n".encode()).split(b"\r\n",1)[0].endswith(b"200 OK")
                assert get(path+"&workspace=fixture-other")[0]!=200
                assert get("/report?start=2027-01-01&end=2027-12-01")[0]==400
                assert get("/report?start=2027-02-30&end=2027-03-01")[0]==400
                authority.set_enabled(False)
                assert get(path)[0]==403
                authority.set_enabled(True)
                post_query[0]=lambda: (authority.set_enabled(False),authority.set_enabled(True))
                code,body,_=get(path)
                assert code==403 and b"realized" not in body
                post_query[0]=None
                assert json.loads(get(path)[1])==report
                if browser:
                    node=shutil.which("node")
                    if not node:raise RuntimeError("Node required for Chromium")
                    subprocess.run([node,str(HERE/"browser.mjs")],env={**os.environ,"FIXTURE_URL":base,
                        "FIXTURE_COOKIE":authority.token},check=True,timeout=70)
                assert snapshot()==before
                print("PASS: native reserve/settle/unknown/cancel, late reset, exact amounts, scoped read-only role, restart, HTTP authority and no mutations")
            finally:
                if http:
                    http.shutdown();http.server_close();thread.join(timeout=5)
                if pg:stop(pg)

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--browser",action="store_true",help="Require sandboxed Chromium in addition to PostgreSQL and HTTP")
    run(parser.parse_args().browser)
