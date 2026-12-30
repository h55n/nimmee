"""Actual loopback/browser check with an independent synthetic query peer, not PostgreSQL."""
from pathlib import Path
import os
import subprocess
from server import FixtureAuthority, serve

HERE=Path(__file__).resolve().parent
authority=FixtureAuthority("fixture-owner")
reads=0
def query(workspace,start,end):
    global reads
    assert workspace=="fixture-owner"
    reads+=1
    realized=[] if end<="2027-02-01" else [
        dict(provider="Synthetic",count="1",included="9007199254740993",prepaid="0",risk="0",reported="9007199254740993"),
        dict(provider="Synthetic secondary",count="1",included="50",prepaid="70",risk="10",reported="130")]
    reservations=[] if end<="2027-02-01" else [
        dict(provider="Synthetic",state="held",count="1",included="20",prepaid="0",maximum="20"),
        dict(provider="Synthetic",state="unknown",count="1",included="30",prepaid="0",maximum="30")]
    def total(rows,keys):
        return {k:str(sum(int(r[k]) for r in rows)) for k in keys}
    return dict(start=start,end=end,asOf="2027-02-02",realized=realized,reservations=reservations,wallet=dict(balance="930",held="0",available="930"),
        allowances=[
          dict(kind="week",starts="2027-02-01 00:00:00+00",ends="2027-02-08 00:00:00+00",included_limit="100",included_used="50",included_held="50",prepaid_limit="0",prepaid_used="0",prepaid_held="0"),
          dict(kind="month",starts="2027-02-01 00:00:00+00",ends="2027-03-01 00:00:00+00",included_limit="1000",included_used="50",included_held="50",prepaid_limit="1000",prepaid_used="70",prepaid_held="0")],
        realizedTotal=total(realized,("count","included","prepaid","risk","reported")),
        heldTotal=total([x for x in reservations if x["state"]=="held"],("count","included","prepaid","maximum")),
        unknownTotal=total([x for x in reservations if x["state"]=="unknown"],("count","included","prepaid","maximum")))
server,thread=serve(authority,query)
try:
    subprocess.run(["node",str(HERE/"browser.mjs")],env={**os.environ,"FIXTURE_URL":f"http://127.0.0.1:{server.server_port}/","FIXTURE_COOKIE":authority.token},check=True,timeout=180)
    print("Actual sandbox browser against scoped loopback with independent synthetic query peer:",reads,"reads")
finally:
    server.shutdown();server.server_close();thread.join(timeout=5)
