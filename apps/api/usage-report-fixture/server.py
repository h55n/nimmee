"""Private harness loopback server. Not a deployable app or reusable login."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import RLock, Thread
from urllib.parse import urlsplit, parse_qs
from secrets import token_hex, compare_digest
import json
from report import parse_range, Unavailable

HERE=Path(__file__).resolve().parent
CSP="default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"

class FixtureAuthority:
    """Trust anchor supplied only by the private harness, not the HTTP request."""
    def __init__(self, workspace):
        self.workspace=workspace
        self.token=token_hex(32)
        self.revision=0
        self.enabled=True
        self.lock=RLock()
    def snapshot(self, cookie):
        with self.lock:
            if not self.enabled or not compare_digest(cookie or "", "fixture_session="+self.token):
                raise Unavailable("Unavailable")
            return (self.workspace,self.revision)
    def set_enabled(self, enabled):
        with self.lock:
            self.enabled=enabled
            self.revision+=1

def serve(authority, query):
    # Exact fixed routes, no user-supplied workspace/member, no mutations.
    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            self.request.settimeout(3)
            super().setup()
        def log_message(self,*args):
            pass
        def reply(self, status, body, mime="application/json; charset=utf-8"):
            if not isinstance(body,bytes):
                body=json.dumps(body,separators=(",",":")).encode()
            self.send_response(status)
            self.send_header("Content-Type",mime)
            self.send_header("Content-Length",str(len(body)))
            self.send_header("Cache-Control","no-store")
            self.send_header("Connection","close")
            self.close_connection=True
            self.send_header("X-Content-Type-Options","nosniff")
            self.send_header("Referrer-Policy","no-referrer")
            self.send_header("Content-Security-Policy",CSP)
            self.end_headers()
            self.wfile.write(body)
        def do_GET(self):
            try:
                raw=list(self.headers.raw_items())
                if self.headers.defects or len(raw)>32 or sum(len(k)+len(v)+4 for k,v in raw)>8192 or any(len(k)>100 or len(v)>2048 or "\r" in v or "\n" in v for k,v in raw):
                    self.reply(403,{"error":"Unavailable"});return
                host=f"127.0.0.1:{self.server.server_port}"
                if self.headers.get_all("Host") != [host]:
                    self.reply(403,{"error":"Unavailable"});return
                if (self.headers.get_all("Transfer-Encoding") or self.headers.get_all("Content-Encoding") or self.headers.get_all("Trailer") or self.headers.get_all("Content-Length") not in (None,["0"])):
                    self.reply(403,{"error":"Unavailable"});return
                if self.headers.get_all("Origin") not in (None,["http://"+host]) or self.headers.get_all("Sec-Fetch-Site") not in (None,["same-origin"],["none"]):
                    self.reply(403,{"error":"Unavailable"});return
                cookies=self.headers.get_all("Cookie") or []
                if len(cookies)!=1:
                    self.reply(403,{"error":"Unavailable"});return
                cookie=cookies[0]
                before=authority.snapshot(cookie)
                u=urlsplit(self.path)
                if u.scheme or u.netloc or u.fragment or len(self.path)>300:
                    raise Unavailable("Unavailable")
                if u.path=="/report":
                    args=parse_qs(u.query,strict_parsing=True,keep_blank_values=True,max_num_fields=2)
                    if set(args)!={"start","end"} or any(len(v)!=1 for v in args.values()):
                        self.reply(400,{"error":"Invalid report range"});return
                    try: start,end=parse_range(args["start"][0],args["end"][0])
                    except Unavailable:
                        self.reply(400,{"error":"Invalid report range"});return
                    report=query(before[0],start,end)
                    with authority.lock:
                        if authority.snapshot(cookie)!=before:
                            raise Unavailable("Unavailable")
                        self.reply(200,report)
                    return
                assets={"/":("index.html","text/html; charset=utf-8"),
                        "/report.js":("report.js","text/javascript; charset=utf-8"),
                        "/report.css":("report.css","text/css; charset=utf-8")}
                if u.path in assets and not u.query:
                    file,mime=assets[u.path]
                    with authority.lock:
                        if authority.snapshot(cookie)!=before:
                            raise Unavailable("Unavailable")
                        self.reply(200,(HERE/file).read_bytes(),mime)
                    return
                self.reply(404,{"error":"Unavailable"})
            except (BrokenPipeError,ConnectionResetError,TimeoutError):
                pass
            except Exception:
                self.reply(403,{"error":"Unavailable"})
        def do_POST(self):
            self.reply(405,{"error":"Unavailable"})
    server=ThreadingHTTPServer(("127.0.0.1",0),Handler)
    server.daemon_threads=True
    thread=Thread(target=server.serve_forever,daemon=True)
    thread.start()
    return server,thread
