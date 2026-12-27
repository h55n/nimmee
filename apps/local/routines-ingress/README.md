# Private routine event admission

A trusted local host supplies a dedicated private on-disk SQLite database to `createRoutineIngress`. Use a newly allocated database or an exact compatible database previously initialized by this adapter. The adapter verifies a single main schema, its application marker and format version, and the full owned SQLite object inventory before persistent writes. It rejects attached, temporary, foreign, unmarked and drifted schemas without attempting adoption or recovery. The marker identifies a storage format, not a workspace or user's identity. The trusted host still selects the private database for the authorized workspace. The host owns authorization for `replaceBinding` and `listPending`. No network listener, credential storage, provider authorization or run dispatch is included. Keep it separate from the shared run journal until Codex approves integration.

- `replaceBinding(binding, expectedRevision)`: set the exact authorized route scope. Use `null` only when creating a route. Use the latest revision for changes or revocation. The host must supply the current, authorized member scope. Associate a new secret revision with an independently replaced key in the host vault. Key bytes come from a synchronous key resolver, not request metadata.
- `admit(event)`: the trusted transport supplies the route ID from its binding. The request supplies the timestamp in Unix milliseconds, the secret revision, a lowercase HMAC-SHA-256 tag, and canonical UTF-8 bytes for `{"externalEventId":"event-1","senderRef":"sender-a","topic":"arrived"}`. Order and bytes are exact. Identifiers are 1–96 ASCII letters, digits or `._:-`, starting alphanumeric. Sign the concatenation of the ASCII lines `nimmee-routine-event-v1`, route ID, decimal secret revision and decimal timestamp, each terminated by LF, followed by the raw body bytes. Use a randomly generated 32–64-byte key. Accept at most five minutes behind or thirty seconds ahead of the trusted clock. Authenticate before checking for a duplicate.
- `listPending(workspaceId, limit)`: get at most 100 committed metadata records within the exact authorized workspace. This operation does not claim or dispatch them. The future consumer must revalidate authority and binding revision before any effect. A cap of 60 accepted events per installation per trailing minute and 4,096 pending events per installation refuses new work without discarding replay evidence.

Run from the repository root with Node 24:

```sh
node --test "apps/local/routines-ingress/test/*.test.ts"
```

The focused suite exercises the actual Node SQLite entry point, a disposable on-disk restart, simultaneous processes and interrupted transactions. Linux is the verified runtime in this slice. The standard CI type checks app sources but does not run this focused suite. The module recognizes its own envelope only; it does not verify provider-specific webhook proof or enable a live routine.
