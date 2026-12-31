# Private routine origin-outbox evidence

Run from a checkout as an unprivileged POSIX user with Python 3 and verified native PostgreSQL 16 server tools and psql:

```sh
PG_BINDIR=/path/to/postgresql/bin python apps/api/cloud-result-delivery-fixture/verify.py
```

The harness initializes a private, temporary database and directory-scoped AF_UNIX socket. TCP is disabled and it cannot accept an existing database endpoint. The optional `PG_SHAREDIR` accommodates a relocatable PostgreSQL distribution. `--single-user` is an explicit offline SQL witness for machines where the sandbox denies AF_UNIX binding: it runs independent native PostgreSQL engine invocations against the same temporary durable files, but does not prove socket reconnect or multi-client concurrency.

The test installs the existing cloud queue and private trusted-outcome SQL without modifications. It uses public-within-fixture enqueue, claim and accept operations, binds synthetic exact origins, and calls the existing terminal outcome function. Read-only, trusted test-administrator observations compare original rows and the stable outbox message ID after independent reads, rollback and restart. It verifies success suppressed by silent mode stays in the outcome log, a failure in that same mode creates one visible-result envelope, full success creates an envelope, exact logical replay does not mint a message ID, and changed replay is rejected. Different workspace, owner and sibling conversation selectors do not observe the envelope. Untrusted SQL roles cannot directly read origin, outcome or outbox.

The read projection is a test oracle, not destination authorization or a delivery consumer. The private outbox has no conversation-membership reader, durable claim/ack contract or authorized assistant-result append surface. The existing foreground journal create starts a user-originated run and cannot serve as a result sink. No chat message, external send, UI handoff, foreground concurrency, production acceptance, grant, ledger change or schema migration is implemented here. A-073/A-074 still need the reviewed destination authority, atomically deduplicated append transaction, disconnect/reconnect replay and ordered foreground/history witnesses.
