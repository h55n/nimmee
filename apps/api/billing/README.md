# Disposable usage authority

This is an internal PostgreSQL persistence adapter. It does not collect payment, call a provider, run a worker, or expose an API.

## Check it locally

Use Python 3 and a supported PostgreSQL server, client, and initdb on a POSIX system. Run as an unprivileged OS user. Set `PG_BINDIR` to the verified installation's binary directory. A relocated installation may also need `PG_SHAREDIR`.

```sh
python3 -B apps/api/billing/test_postgres.py
```

To also observe the two defects on the pinned prior review head before the repaired suite, run
`python3 -B apps/api/billing/test_postgres.py --verify-reviewed-base` from a clone with that commit fetched.

The suite makes and removes its own database. It does not accept a connection URL, DSN, production wallet, or provider credential. The database has no TCP listener. Only the owner's private socket directory allows connections. Tests use synthetic integer amounts. The test role has no login or RLS bypass. Its direct table privileges support fault injection; they are **not** a production grant template.

## Commands and trust boundary

The authenticated backend must first validate workspace membership and spending permissions. It calculates the maximum cost from a current trusted price, provisions entitlements, and supplies the clock. A client cannot set these inputs. Begin a SERIALIZABLE transaction, set `nimmee.workspace_id` transaction-locally from that validated authority, then invoke one command. A session setting alone is not authentication.

- `reserve`: use a stable logical (workspace, run, step, attempt) and hold ID. Lock wallet, UTC week, then billing month. Reserve included units against both original windows; use prepaid only with consent, available balance and monthly headroom. Persist one hold and one outbox item or commit neither.
- `mark_unknown`: preserve the reservation when the outcome of the external operation is unknown. Neither a retry nor this function triggers another external operation.
- `bind_charge`: a separate trusted receipt verifier records the exact provider/account/receipt and verified amount for a hold. It authenticates the provider evidence and derives the original workspace and hold from trusted dispatch or reconciliation records. Client fields cannot establish this linkage. Keep ambiguous charges on hold. Within one provider/account the receipt ID identifies a physical charge across workspaces. Do not grant this function to the settlement worker.
- `settle`: require that prior immutable binding within the same workspace and hold. Verify the exact provider/account/receipt and amount. Apply usage to the original windows, return unused capacity, debit prepaid once and preserve the receipt. Excess is operator risk under this **proposed** policy. Quarantine the route rather than charging the user more.

IDs use bytewise equality and accept 1–256 UTF-8 Unicode code points excluding C0 and DEL, without normalization. The SQL requires a UTF-8 database; full tuples are retained and checked even when a compact index key is used. All amounts use exact nonnegative integer units. JSON results express them as decimal strings; they are not floats or a new public wire schema. Week windows start Monday at UTC midnight. Month windows are supplied by a trusted entitlement source and may reflect a subscription's billing period.

On SQLSTATE 40001 retry the **entire database transaction**, bounded, with the same command and logical IDs. Never re-execute an external provider effect because a transaction must retry or a receipt is missing. The outbox is only an atomic signal, not a provider dispatcher. No consumer, entitlement importer, price calculator, pricing activation, plan migration, or public API is included. Do not apply this draft to an existing database. Migration, production privileges, operational controls, performance, and contracts are separate review gates.

## Disposable synthetic execution

The test combines reserve with outbox polling, take_synthetic, a fixed child-process
workload and reconcile_bound. Only act after a successful commit. Never reissue a
job after a connection error. Unknown holds wait for the separate receipt verifier.
cancel_pending applies only to synthetic held jobs, never to unknown outcomes.
The receipt file models independent evidence in the disposable harness only.
No live scheduler, service credentials, real provider or production grants are configured.
Use reconcile_next in a fresh serializable transaction per item after restart. It skips unresolved holds without verified evidence. Retry a serialization failure only as a new database transaction. Never perform an external effect during reconciliation.

## Scheduled integration

Node 24 is required alongside PostgreSQL for the full suite. The scheduler accepts
a trusted command and injected backend ports. Lookup and recovery require authenticated
workspace context even when current spending authority has expired. Refresh must
revalidate the grant and due occurrence. Commit must recheck trusted plan, capacity,
funding and binding and return a ticket only after confirmed transaction success.
The psql adapter is restricted to a synthetic free workspace and disposable test data.
It does not grant execution to local routines. No deployment or production adapter.
