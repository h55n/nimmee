# Local executor lease authority

This is an isolated, private, zero-cost local step authority. It implements actual SQLite transactions, not an external executor, scheduler, billing adapter, or HTTP endpoint. The authenticated host must grant and recheck authority before calling these methods. Do not let any client or model construct the trusted executor registration. Do not use it alongside a separate writable run authority.

The host opens a dedicated private database using its approved storage broker and passes that connection and authority clock to `LeaseAuthority`. It owns database lifecycle and must confirm the storage location, file permissions and application identity. This module refuses a foreign or unsupported schema. It does not grant filesystem access. WAL and immediate transactions serialize the single local authority. The schema is proposed, not a migration for an existing user database.

- Register the workspace epoch and enrolled executor identity, host and current capability revision from the trusted authority; revoke through the same authority.
- Queue a locally authorized zero-charge step. A duplicate initial wake has one original receipt. An executor claim must match that wake, current epoch, host, enrolled identity, and deadline; each run has at most one running or unreconciled step. The fixed 30-second lease uses authority time, capped at the tracked deadline.
- Heartbeat every ten seconds in the eventual transport. Renew only the current generation, while the registered executor remains valid and the prior lease is unexpired. Regressed authority time fails closed; the host must handle clock recovery.
- Atomically commit a checkpoint reference and one checkpoint outbox item. Repeated identical checkpoints return the original result after checking current executor authority. Other checkpoint values or stale generations fail. A trusted consumer reads and acknowledges that item; duplicate acknowledgement is harmless.
- On a lost connection or revocation recover only after expiry or loss of current registration. For a known-safe step issue a fresh dispatch identity and the next claim generation. Expired work stops. An unresolved indicator fences the run in reconciliation, even after restart; this module provides no way to clear an unknown external outcome or dispatch that operation. Never use lease expiry to infer that an external tool did not act.

This is not a complete conversation FIFO, identity broker, cloud authority, or provider worker. No external effects are admitted. A future service must check current membership, policy, money, approvals, effect receipts and claim/checkpoint in the designated common authority's transaction; it must not treat a positive lease as external-action consent. An executor process must serialize its own consumption and use the actual logical effect record; a lease is not exactly-once execution or a bearer grant.

## Reproduce

Use Node 24 (no runtime dependency) in the repository root:

```sh
node --test apps/local/executor-leases/authority.test.ts
npm ci --ignore-scripts
npm test
npm run demo
```

Fixtures use real private temporary SQLite databases and competing OS processes. Tests cover deliberate process exit after commit and before returning the result. No user data, models, network listener or OS enrollment. Rollback disconnects the adapter and leaves its data untouched.
