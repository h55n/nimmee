# Disposable authenticated routine ingress service fixture

The trusted test parent prepares a dedicated compatible SQLite database and its actual route and workspace binding using `createRoutineIngress`. It passes the actual parent-selected enrolled route/workspace attestation, the immutable route/workspace/grant generation, a fresh synchronous grant lookup, test clock and key resolver into `startRoutineIngressFixture`. Grant generation must change when the authority changes. The returned random session is test-parent-only; no browser or live user authorization is supported. Every endpoint checks exact loopback Host, Origin, admission and current scope, capability and expiry; HTTP input cannot select a binding, key, database, workspace or member.

POST `/fixture/ingress` uses `application/json; charset=utf-8`, the fixture admission header (`x-nimmee-fixture-session`), and exactly one `x-nimmee-event-timestamp`, `x-nimmee-secret-revision`, `x-nimmee-event-tag`. The body is at most 4096 bytes and passed unchanged to the native admission service. See the [native protocol](../../local/routines-ingress/README.md). A 202 result is committed acceptance; a 200 duplicate after a verified replay preserves the exact first event record. Rejection, conflict, rate and capacity statuses are distinct. A parent-only one-shot loss simulation destroys a response after a successful native commit. This is not exactly-once network delivery or task execution.

GET `/fixture/pending` uses the same parent session and fixed current grant, with no body, event proof or workspace parameter. It scans at most 100 native committed workspace records, then returns only exact matching route metadata in that order with `boundedSample: true`. The result is always a sample, not a complete backlog; a busy sibling route may consume the scan window and leave this sample empty. The fixed sample flag does not disclose sibling counts. It never returns the raw signed envelope, tag, secret reference or key. It cannot dispatch or claim a pending record. The fixture compares the separately supplied enrolled route/workspace with its fixed scope before opening SQLite. The parent must attest the actual enrolled binding and select its trusted private database; this is not an independent database-to-workspace identity proof. Independent production authentication, durable grant authority and storage selection remain out of scope.

Node 24.24.0, synthetic data only:

```sh
node --test apps/api/routine-ingress-service-fixture/integration.test.ts
node --test 'apps/local/routines-ingress/test/*.test.ts'
```

Close the fixture before reopening its SQLite database and remove the disposable test directory after verification. No external calls, deployment, permissions, paid effects or native dispatch.
