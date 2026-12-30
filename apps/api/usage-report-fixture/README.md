# Disposable scoped usage report

This fixture supports D-213/A-030 narrowly with realized provider amounts, current unresolved reservation amounts and current funding windows. No production API, login, billing change, live provider, token/member/agent accounting, or deployment. Report authority remains supplied by the trusted harness separately from database workspace context.

Requirements: POSIX non-root, Python 3, an installed verified PostgreSQL server/client/initdb (16 compatible), Node 24 and Playwright with sandboxed Chromium for the complete browser gate.

```sh
python3 -B apps/api/usage-report-fixture/unit.py
PG_BINDIR=/usr/lib/postgresql/16/bin python3 -B apps/api/usage-report-fixture/integration.py
PG_BINDIR=/usr/lib/postgresql/16/bin python3 -B apps/api/usage-report-fixture/integration.py --browser
```

If Playwright is not in normal module resolution, use the repository's existing trusted PLAYWRIGHT_MODULE and CHROMIUM_PATH environment convention. The native gate creates and destroys its own temporary PostgreSQL cluster with a private 0700 Unix socket, no TCP, no external DB URL or provider credentials. The HTTP listener is only bound to ephemeral loopback and accepts a random fixture cookie injected by the trusted test harness. All queries are bounded, parameter-free to the browser (only dates), and use the unchanged native SQL file plus separate temporary least-privilege report role. Do not run against an existing database. Test role and authentication are not production models.

Realized cost is grouped by settlement timestamp. Current held/unknown reservations are grouped by creation timestamp, explicitly not historical as-of unresolved balances and not spend. Current wallet and current included/prepaid allowance windows are reported separately as of the fixed trusted fixture clock at 00:00:00 UTC. All money is integer microUSD in storage and decimal strings in transit, rendered as six-digit USD fractions using BigInt. No live chart or historical trend beyond range and provider table is claimed. Operator risk is separate from user included/prepaid spend. Unknown execution is not deduced from a receipt or rate and has no retry action. Overlapping or missing active windows fail closed. The fixed provider allowlist is synthetic only.

Explicit read-only usage report; no automatic first/reconnect read. Offline and page lifecycle invalidate visible and pending results; focus recovers only when a report control is removed or the active read is disabled. Current allowance remainder is exact BigInt limit minus used minus reserved. UTC reset boundary and weekly prepaid not applicable, canonical bounded JSON and exact microsecond weekly validation. Browser peer uses real scoped Python loopback with independent synthetic inputs; native PostgreSQL integration is separate. Browser tests use actual sandboxed Chromium network offline/reconnect and held response; synthetic pagehide/pageshow events do not prove real BFCache lifecycle. No automatic query, production claim or database authority change.
Run `python3 -B apps/api/usage-report-fixture/browser_peer.py` with existing locked browser environment for independent synthetic-peer browser evidence. It is not PG16 evidence.
