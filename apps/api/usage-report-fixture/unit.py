"""Pure projection/range and boundary tests; independent of PostgreSQL availability."""
import unittest
import socket
from server import serve, FixtureAuthority
from report import parse_range, project, report_sql, Unavailable

def raw():
    return {
        "realized":[dict(provider_id="synthetic",count="1",included="9007199254740993",prepaid="2",risk="1",reported="9007199254740996")],
        "reservations":[dict(provider_id="synthetic",state="unknown",count="1",maximum="9",included="8",prepaid="1")],
        "wallet":dict(balance="100",held="9",available="91"),
        "allowances":[dict(kind=k,starts="2027-02-01 00:00:00+00",ends="2027-02-08 00:00:00+00",
            included_limit="10",included_used="0",included_held="9",prepaid_limit="0",prepaid_used="0",prepaid_held="0") for k in ("week","month")]
    }
def check(r):return project(r,"2027-02-01","2027-02-08","2027-02-02")

class ReportTests(unittest.TestCase):
    def test_range_strict_boundaries(self):
        self.assertEqual(parse_range("2027-02-01","2027-02-02"),("2027-02-01","2027-02-02"))
        for args in [("2027-02-30","2027-03-01"),("2027-02-01","2027-02-01"),("2027-2-01","2027-02-02"),
                     ("2027-02-01","2028-02-01"),("2027-02-02","2027-02-01"),(None,"2027-02-02")]:
            with self.assertRaises(Unavailable):parse_range(*args)
    def test_exact_money_and_categories(self):
        p=check(raw())
        self.assertEqual(p["realizedTotal"]["reported"],"9007199254740996")
        self.assertEqual(p["heldTotal"]["maximum"],"0")
        self.assertEqual(p["unknownTotal"]["maximum"],"9")
        self.assertEqual(p["realized"][0]["provider"],"Synthetic")
        self.assertNotIn("provider_id",p["realized"][0])
    def test_fail_closed(self):
        for mutate in (
            lambda x:x["realized"][0].update(reported="0"),
            lambda x:x["realized"][0].update(count="0"),
            lambda x:x["realized"][0].update(included=9007199254740993),
            lambda x:x["realized"][0].update(receipt_id="private"),
            lambda x:x["realized"][0].update(provider_id="unrecognized"),
            lambda x:x["reservations"][0].update(state="settled"),
            lambda x:x["allowances"].pop(),
            lambda x:x["allowances"][0].update(starts="2027-02-02 00:00:00+00"),
            lambda x:x["allowances"][0].update(ends="2027-02-09 00:00:00+00"),
            lambda x:x["allowances"][1].update(starts="not a timestamp"),
            lambda x:x["wallet"].update(held="101"),
            lambda x:x["realized"].extend(x["realized"]*101),
        ):
            r=raw();mutate(r)
            with self.assertRaises(Unavailable):check(r)
    def test_sql_scope(self):
        q=report_sql("fixture-owner","2027-02-01","2027-02-03","2027-02-02")
        self.assertIn("SERIALIZABLE READ ONLY",q)
        self.assertIn("SET LOCAL ROLE usage_reader",q)
        self.assertIn("AND at <",q)
        self.assertIn("AND created_at <",q)
        self.assertNotIn("charge_binding",q)
        with self.assertRaises(Unavailable):report_sql("' OR true --","2027-02-01","2027-02-03","2027-02-02")

class FramingTests(unittest.TestCase):
    def test_malformed_or_encoded_get_never_queries(self):
        authority=FixtureAuthority("fixture-owner")
        calls=[]
        server,thread=serve(authority,lambda *args:(calls.append(args),check(raw()))[1])
        def req(headers):
            request=(f"GET /report?start=2027-02-01&end=2027-02-08 HTTP/1.1\r\nHost: 127.0.0.1:{server.server_port}\r\nCookie: fixture_session={authority.token}\r\n").encode()
            with socket.create_connection(("127.0.0.1",server.server_port),timeout=4) as peer:
                peer.sendall(request+headers+b"\r\n")
                answer=b""
                while True:
                    part=peer.recv(8192)
                    if not part:break
                    answer+=part
                    self.assertLess(len(answer),100000)
            return answer.split(b"\r\n",1)[0]
        try:
            for h in (b"Malformed bare header\r\nTransfer-Encoding: chunked\r\n",
                      b"Content-Encoding: gzip\r\n",b"Trailer: Cookie\r\n"):
                self.assertTrue(req(h).endswith(b"403 Forbidden"))
            self.assertEqual(calls,[])
            self.assertTrue(req(b"Content-Length: 0\r\n").endswith(b"200 OK"))
            self.assertEqual(len(calls),1)
        finally:
            server.shutdown();server.server_close();thread.join(timeout=4)

if __name__=="__main__":unittest.main()
