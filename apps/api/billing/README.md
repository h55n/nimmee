# Disposable usage authority

This is an internal PostgreSQL persistence adapter. It does not collect payment, call a provider, run a worker, or expose an API.

## Check it locally

Use Python 3 and a supported PostgreSQL server, client, and initdb on a POSIX system. Run as an unprivileged OS user. Set `PG_BINDIR` to the verified installation's binary directory. A relocated installation may also need `PG_SHAREDIR`.

```sh
python3 -B apps/api/billing/test_postgres.py
```

The suite makes and removes its own database. It does not accept a connection URL, DSN, production wallet, or provider credential. The database has no TCP listener. Only the owner's private socket directory allows connections. Tests use synthetic integer amounts. The test role has no login or RLS bypass. Its direct table privileges support fault injection; they are **not** a production grant template.

## Commands and trust boundary

The authenticated backend must first validate workspace membership and spending permissions. It calculates the maximum cost from a current trusted price, provisions entitlements, and supplies the clock. A client cannot set these inputs. Begin a SERIALIZABLE transaction, set `nimmee.workspace_id` transaction-locally from that validated authority, then invoke one command. A session setting alone is not authentication.

- `reserve`: use a stable logical (workspace, run, step, attempt) and hold ID. Lock wallet, UTC week, then billing month. Reserve included units against both original windows; use prepaid only with consent, available balance and monthly headroom. Persist one hold and one outbox item or commit neither.
- `mark_unknown`: preserve the reservation when the outcome of the external operation is unknown. Neither a retry nor this function triggers another external operation.
- `settle`: verify provider/account/receipt ownership. Apply actual usage to the original windows. Return unused capacity, debit prepaid once, and store the immutable receipt. Under this **proposed** policy, provider overbilling above the reserved maximum is operator risk. Quarantine that route rather than charging the user more.

All amounts use exact nonnegative integer units. JSON results express them as decimal strings; they are not floats or a new public wire schema. Week windows start Monday at UTC midnight. Month windows are supplied by a trusted entitlement source and may reflect a subscription's billing period.

On SQLSTATE 40001 retry the **entire database transaction**, bounded, with the same command and logical IDs. Never re-execute an external provider effect because a transaction must retry or a receipt is missing. The outbox is only an atomic signal, not a provider dispatcher. No consumer, entitlement importer, price calculator, pricing activation, plan migration, or public API is included. Do not apply this draft to an existing database. Migration, production privileges, operational controls, performance, and contracts are separate review gates.
