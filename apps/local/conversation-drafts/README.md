# Private encrypted conversation draft cache

D-055/A-039 supporting local service. This is a text draft cache, not a send queue or identity authority.

The trusted host opens a dedicated private SQLite database, authenticates the viewer and provides exact current workspace, member, device, thread, epoch and authority revision. It supplies an application-private 256-bit key as a Node secret key object and opaque key version only after authorizing the operation. No actual keychain/credential access in this module. It checks current scope before key lookup and again before returning or committing, and verifies the key did not change. A caller-provided identifier is not a credential.

- `read(scope)` returns the exact current scoped revision and text, or null if none. An explicit clear returns a revision with null text; empty text is different from cleared.
- `save(scope, expectedRevision, text, receiptKey)` and `clear(scope, expectedRevision, receiptKey)` use exact compare-and-set and one idempotency receipt. Initial revision expectation is null. A stale edit fails without overwriting. Caller retains its proposed text and may read the current authorized draft to present a conflict. Exact replay returns its original metadata receipt without creating another revision. No send/attachment/automatic replay.
- HKDF-SHA256 derives separate AES-256-GCM and receipt HMAC keys for the exact scope and key version. Each encrypted record uses a fresh random 96-bit nonce, full 128-bit authentication tag and exact canonical scope/revision AAD. Receipts store HMACs of receipt identity, exact command and result; do not store plaintext text, key or unkeyed text digest. Unique committed nonce/revision and verified latest receipt guard isolated record or metadata corruption and mismatched older envelope. Store errors are bounded and generic.
- Every scope revision/epoch has separate encrypted records. Changed or revoked scope cannot access prior ciphertext unless the future trusted migration authority explicitly reauthorizes it. Key mismatch or authenticated corruption fails closed rather than replacing the existing record. Clearing is not forensic deletion. Full coherent database rollback or compromised running broker is not addressed by this cache; real production device-key lifecycle, revocation transaction, encrypted deletion, offline expiry and migration remain architecture decisions.

Bounds: 65,536 UTF-8 text bytes, 1,024 current exact-scope records, 32 MiB logical ciphertext, 256 receipts per scope and 8,192 overall with no eviction. Explicit capacity failure rather than silently discard replay evidence. These initial limits and broker-owned retention must be reviewed before UI autosave activation. The supplied DB connection must be dedicated, protected by host OS permissions, and not attached. Exact application ID/version/schema preflight before own persistent settings. No real profile, no device keys from OS, no network, account/provider calls, sync, remote deletion or permissions.

## Verify

```sh
npm ci --ignore-scripts
npm test
npm run demo
node --test apps/local/conversation-drafts/cache.test.ts
node apps/local/conversation-drafts/benchmark.ts
```

The fixture uses fresh synthetic ephemeral key objects only, disposable databases and independent processes with private stdin. Tests inspect exact main/WAL bytes for synthetic data and check authenticated record/receipt integrity, scope and key loss, concurrent edits, response-loss restart. See proposed ADR and change record. No entire D-055/A-039 acceptance until actual desktop/mobile composer, key broker and conflict lifecycle are integrated.
