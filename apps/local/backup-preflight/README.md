# Private staged backup preflight

Read-only local validation for a backup the trusted host already isolated and authenticated. This module does not decrypt an archive, manage credentials, extract files, import data or restore a workspace.

## Trusted ports

- `authorize`: independently verify current permission to read the exact stage and to inspect target inventory. A renderer or archive is never the authority.
- `openVerifiedStage` and `currentStage`: return the selected staged generation, authenticated decryption status, exact manifest SHA-256, decrypted adapter manifest, and bounded async object streams. Resolve the source by an opaque object ID. Do not use an imported label as a filesystem path. The staging host must enforce immutability and close native streams on return, failure or cancellation. Never accept real keys in this module.
- `targetInventory`: use an authorized target snapshot. Return only current metadata matching requested source IDs or portable names and file/ancestor path conflicts. Return a new revision when that snapshot changes. Do not send actual record content.

The canonical private manifest is a UTF-8 JSON object with `version`, `sourceWorkspaceId` and `objects`. Each version-one object provides an opaque ID, a recognized category, a relative portable name, version, byte length and SHA-256. Unsupported control categories, collisions and unknown fields fail closed. This adapter record is not the public encrypted archive format.

The service bounds the manifest at 64 KiB, the archive projection at 128 objects, the declared payload at 64 MiB aggregate or 16 MiB per object, and intake at 256 KiB per chunk with fragmentation limits. It reads at most one stream chunk at a time and never keeps object bodies in the result. Verify each object against exact declared size and digest. Success is metadata and byte-integrity evidence, not proof that the content has no sensitive or executable text.

`inspect` returns metadata-only add/identical/conflict rows and a digest bound to the observed authorized scope, selected stage, verified bytes and target inventory. `recheck` recomputes that preview and rejects changed evidence. The host must perform a future destructive apply in an independently reviewed, quarantined, step-up-authenticated authority. It must revalidate again at the apply boundary, including semantic object validation; this service never writes a destination.

Run only synthetic fixture tests:

```sh
node --test apps/local/backup-preflight/preflight.test.ts
node apps/local/backup-preflight/benchmark.mjs
```
