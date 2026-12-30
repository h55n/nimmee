# Disposable hold identity experiment

Run from repository root as an unprivileged POSIX user with verified PostgreSQL 16 binaries and Node 24:
```sh
PG_BINDIR=/usr/lib/postgresql/16/bin python3 -B apps/api/hold-identity-fixture/check.py
```
The harness creates its own ephemeral private Unix sockets, rejects TCP, uses only synthetic data and existing merged SQL, and never reads a database URL or existing credentials. It deliberately verifies the old negative case before trying the prototype. SQLSTATE 40001 is retried at whole transaction boundary. No shared migration, provider, real money or production role changes. Runtime evidence is pending hosted verification.
