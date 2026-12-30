# Private notification inbox actions

Isolated local synthetic A-083/A-084 (D-016 supporting) integration of an
authorized member's actual private SQLite inbox. Trusted test parent fixes
existing member scope, broker, path and clock. Ephemeral loopback listener
starts only on explicit test invocation. Parent-admitted no-store HTML
contains synthetic session meta, sent by page in same-origin header.
No query token, account credentials, production authentication, live source
or delivery. Static assets cannot provide admission.

Display only current authorized category, occurrence time, pinned/urgent
and read/ack markers. Raw identities remain private. Today uses existing
authorized generic/category labels and quiet status. Filters never write.
Each new server snapshot has ephemeral row tokens for exact source and observed
markers. Explicit action consumes snapshot; current source/member and exact
selected visible item checked before existing service mutation. Native service
independently checks read/action and persists monotonic markers. Stale rows
refused, never rebound; detached UI controls refused. Acknowledgment remains
in history and removes item from eligible Today. Concurrent idempotent marker
not proof of exclusive actor; bounded read consistency not atomic cross-process
authority guarantee. Deliberately omitted committed response body conceals old
state and requires manual reload; no automatic retry or network-loss claim.

Run node --test --test-concurrency=1 apps/local/notification-inbox-integration/integration.test.ts,
npm test and full applicable gates. Browser uses authorized absolute
PLAYWRIGHT_MODULE and CHROMIUM_PATH, sandboxed; optional private SCREENSHOT_DIR.
New disposable synthetic data and actual SQLite handle/listener reopening
(not PID restart). Maximum 512 rows. No actual event generation route, external
notification, audio, source navigation, snooze, preferences editing, new wire,
schema, dependency or real identity. Codex owns production host and delivery.
Rollback isolated files only, no migration/deletion.
