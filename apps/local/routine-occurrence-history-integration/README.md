# Selected routine history fixture

Run `node --test apps/local/routine-occurrence-history-integration/integration.test.ts`.
With independently installed sandbox-capable Chromium and Playwright Core, set
absolute CHROMIUM_PATH and file URL PLAYWRIGHT_MODULE; run
`node apps/local/routine-occurrence-history-integration/browser.mjs`.

The test parent seeds disposable SQLite using actual RoutineScheduler, then
reopens it with a clock that throws if sampled. The HTTP server only calls
history and inspectOccurrence for the parent-selected routine and owner. It
admits a private fixture session and exact loopback Host; opaque per-page/detail
handles are single use, 30-second bounded in memory, never raw routine IDs or
SQLite cursor values. Page refresh retires old handles, and server close/restart
or parent revoke retires the fixture. Read failures clear browser details;
a completed already visible classification cannot be remotely erased without
a subsequent rejected read or UI refresh. No user storage, execution, provider,
production permission or calendar effects. The page lists creation order of
recorded occurrences, not an execution status or claim. The read-only fixture
does not claim an independently anchored mutable pagination snapshot.

Rollback removes these isolated files. A real authenticated host, production
retention and full product acceptance remain separate Codex review.
