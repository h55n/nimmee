# Private conversation viewing state

This Node 24 SQLite store holds a viewer's own presentation flags and read position. It neither stores messages nor changes their conversation. Pin, mute, hide and archive are per-viewer preferences. Archive does not archive or terminate the underlying conversation.

- A trusted synchronous host broker verifies the current workspace, viewer, conversation and operation. It returns the current epoch, visibility revision and highest visible position, and confirms any new read-through proof. A caller cannot supply authority by sending a conversation ID or numeric position.
- `get` returns a view's preference revision, exact read-through ordinal, manual-unread revision and a boolean unread indication. It does not count sequence gaps as unread messages.
- `execute` accepts an exact epoch and visibility revision, explicit operation, and one stable retry key. Preference and manual-unread edits require their own current revision. A read-through only advances within the authorized epoch and visibility generation. It never clears an explicit manual-unread flag. Clear that flag with a separately authorized edit.
- Changed authority, wrong viewer, stale epoch, inconsistent high-water or unverified position fails closed. An exact replay returns its original narrow outcome only after current authorization. It cannot apply the write twice. New epochs and visibility generations start with no read marker; per-viewer presentation preferences remain local.

The command boundary and SQLite file are private. Public navigation, clients, notification inbox/delivery, archive transitions, transcript ACLs and authentication are not implemented. A future host must connect current authorization to durable conversation versions rather than trusting a client field. Use only a host-owned database path. Disconnect the module and retain the database to roll back.

Tests use disposable synthetic files and independent processes:

```sh
node --test apps/local/conversation-view-state/state.test.ts
node apps/local/conversation-view-state/benchmark.mjs
```
