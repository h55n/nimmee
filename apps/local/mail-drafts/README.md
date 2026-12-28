# Private local mail draft workspace

Partial I-035 and D-171. This private Linux Node 24 service stores the user's own draft edits before any external mail action. It does not read, send, forward, sync, publish, log in or operate a real mailbox. It does not read attachments; references are only descriptions of proposed artifacts, not grants or verified uploads. No app/IPC route or model tool is added.

## Trusted host boundary

`openMailDraftStore(path, 'create-new')` exclusively creates a new database in the host's private, owner-only directory. `'open-existing'` accepts only exact marked version-1 application schema and regular owner-only single-link files. Existing unmarked files, databases with extra objects, wrong schema version, unsafe paths and symlinked or unsafe sidecars are rejected. The path is supplied by trusted local host code, never a client or agent. The Linux private directory and host filesystem ownership must already be established. No adversarial local writer immunity is implied by the application marker.

A read-only header and immutable schema preflight precede a current read-only SQLite snapshot (including WAL), then a writable handle with current schema check. Creation commits the schema/marker before WAL. The service uses WAL/FULL. SQLite can maintain its private WAL/SHM bookkeeping for an owned database; no unsupported store is adopted, migrated or deleted. Linux-only owner/mode checks and private plaintext storage are not an encryption or production retention claim. See decision 53.

The trusted host control plane supplies and mirrors an already verified local grant/account fence through `control.syncFence`. This is not a grant issuer or public API. Subject fields are workspaceId, hostId, actorId, provider, accountId, authorityRevision and accountRevision. Revisions must increase monotonically, and a revoked fence cannot be restored by a stale update. Every read/mutation/retry checks the current fence in the same database transaction. Revoked or replaced generations preserve but hide old drafts. A later reviewed recovery flow is required before reusing old content. The host must not expose the control plane or trusted subject to client/model input. A client receives a scoped draft command interface only after host authorization.

## Drafts

- `drafts.create(verifiedSubject, {id,key,content})`
- `drafts.edit(verifiedSubject, {id,key,expectedRevision,content})`
- `drafts.read(verifiedSubject, id)`

Content has separate to, cc and bcc bare mailbox address arrays, plain text subject and body, and attachment reference array `{artifactId,digest}`. Empty recipient lists and incomplete drafts are valid; this is not send validation. Addresses are intentionally conservative ASCII dot-atom mailboxes at dotted domains. Domain case is normalized; local part spelling is preserved; duplicate case variants across any recipient list are rejected. Display names, comments, internationalized addresses and quoted local parts are unsupported, not guessed. Relevant standards: [RFC 5321](https://www.rfc-editor.org/rfc/rfc5321), [RFC 5322](https://www.rfc-editor.org/rfc/rfc5322) and [RFC 6531](https://www.rfc-editor.org/rfc/rfc6531).

Bound 64 total unique recipients, 512 UTF-8 subject bytes, 65,536 UTF-8 body bytes and 16 distinct artifact IDs with SHA-256 hex digest. Subject refuses line breaks and controls; body refuses NUL and disallowed controls. Unknown fields and malformed list shapes fail closed. The owner-only read returns Bcc as editable private content. Missing or unauthorized scopes return the same missing result. A mutation returns only ID and revision, not content or Bcc. Idempotency key records belong to the exact scoped draft and operation; exact normalized retry returns the original receipt, changed payload rejects key reuse, stale expected revision returns current revision only to the current scoped subject. No background job or sending action occurs.

Limit 64 drafts and 2,048 receipts per base scope (including retained previous generations), 512 drafts, 32,768 receipts and 4,096 mirrored fences per local store. Limits fail closed and never silently evict. Existing successful retries remain replayable at capacity. Limits are first private-slice bounds, not product quotas; retention, encryption, repair and reviewed recovery need later architecture.

## Tests

```sh
node --test apps/local/mail-drafts/test/drafts.test.ts
node apps/local/mail-drafts/test/bench.ts
```

Only disposable local Linux database fixtures. Actual concurrent Node processes, abrupt rollback and committed response loss, current revocation, tenant/actor/account isolation, Bcc privacy, malformed inputs and foreign store preservation. No full I-035/D-171 acceptance, real mailbox or cross-device synchronization claim. Code references [SQLite application ID](https://www.sqlite.org/pragma.html#pragma_application_id), [WAL](https://www.sqlite.org/wal.html), [read-only URI and immutable mode](https://sqlite.org/uri.html), [Node SQLite](https://nodejs.org/api/sqlite.html).

Roll back the isolated module and documents without deleting or migrating the private store. Preserve quarantined draft data for separate reviewed recovery.
