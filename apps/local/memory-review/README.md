# Private memory review metadata

Markdown remains the source of truth. This private SQLite service stores note and source identities, the verified generation, exact byte digest and length, immutable review metadata, current private preferences and scoped receipts. It does not persist or return note plaintext. It never opens a note path, edits/deletes a note, or closes a borrowed file handle.

The trusted host checks workspace, owner, agent, policy and note identity and loans an already-open regular file handle. The existing `inspectMemoryFile` helper reads bounded exact bytes and supplies a digest. Its transient decoded text is discarded. A broker must preserve the source-to-file binding; identical bytes do not make another file authorized.

- A candidate is inert. An exact reviewed promotion makes that unchanged note eligible. Correction records the same source's observed changed bytes, without editing the file. Correcting an archived note does not restore it. An explicit reviewed restoration must observe the current corrected source again.
- A review uses a current revision and a separate trusted human attestation for the exact preview digest. The SQLite revision and scoped receipt commit together. The attestation is single-use, and an exact authorized retry returns only the prior status/revision.
- Recall is off by default. A current owner can change per-agent recall, maintenance, tool and logging preferences by exact revision. Maintenance, tool and logging flags are advisory here and do not grant or schedule anything.
- Recall returns a private reference and digest only after verifying current review status, enabled recall, current source binding and file bytes. It rechecks authorization, note version and control revision before returning. An archived, candidate, changed, stale or opted-out note never enters this projection.

This service does not automatically inject context, index or search text, schedule expiry, synchronize external memory, use embeddings, share between rooms, or implement a note writer. The downstream caller must independently revalidate the exact current file and scope before using a reference. Disconnect this module to roll back; preserve the metadata and Markdown.

```sh
node --test apps/local/memory-review/review.test.ts
node apps/local/memory-review/benchmark.mjs
```
