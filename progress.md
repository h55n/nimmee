# Progress through 6d93f41

## Private integration

- #513 bounds startup retry discovery to 25 pages and 500 children. Continue manually if startup reports more. #515 and #519 integrate instruction previews, cached lookups and authority-bound skill receipts.
- #518 and #535 cover mail search, drafts and selected note recovery. #523, #536 and #542 cover sidebar sizing, revision comparison, transcript navigation, retry history reads, mentions and slash edits.
- #543 verifies offline storage before resume. #521 evaluates private browser control without executing it. #526 validates inert workflows. #527 binds memory receipts and uses trusted time for stream denial.
- #544, #545 and #546 add read-only selected plan, missed-run and human-task views. Browser checks use synthetic data. Live host authorization, physical assistive technology and production dispatch remain unverified.

## Earlier progress through aa4f8ff

## Private retry and conversation integration

- #485, #487, #490 and #494 landed the private retry path including scoped discovery and independently verified receipt recovery. No production billing or dispatch.
- #483, #496, #502, #503, #504 and #505 landed synthetic retry, question and result flows. Disposable SQLite receipts survive process restart. Browser examples remain separate from live conversations.
- #497, #507 and #509 added sandboxed Chrome, pagination, draft isolation and competing answer checks. #511 remains separate from the integrated client.

## Earlier progress through 3142e69

## Private execution and browser integration since 6e35023

- #455 and #461 verified worker reauthorization and recovery of unresolved holds across process and database restarts. #479 replayed an existing admission with a fresh signed test login and denied revoked sessions.
- #458, #459, #460 and #469 covered offline usage, history and CSV flows. Changing the date range while a report is in flight discards the old response, including a silent input change. #467 and #472 exercised connector account selection and reconnect in sandboxed Chrome.
- #465 and #466 recorded the routine outcome proposal and a disposable PostgreSQL proof. #473 exercised concurrent retry requests and replay across a second restart. #475 and #478 verified an exact origin outbox row and stable message identity after reconnect. No destination message was sent.
- #482 used a linked child in a rollback-only funding rehearsal. It exercised an exact split, a one-unit shortfall, expired estimates and replay. At this checkpoint the retry remains waiting for admission. No live inference, production sign-in or paid execution is enabled.

The earlier integration ledger was refreshed in #457. Catalog counts measure indexed scenarios and plugins, not launch readiness.

## Integration since 07ba4ca

- #399, #401 and #404 integrated selected artifact review, profile creation, inert skill editing and private inbox acknowledgment. #411 checked the combined native workflow.
- #415, #417, #424, #427, #432, #435, #439 and #448 connected private history, CSV and usage status to native tests. The charts separate reported spend, pending holds and amounts under reconciliation. Reconnect requires an explicit read.
- #414, #419, #421, #425, #429, #433, #437 and #443 cover reduced budgets, split funding, enrollment checks and competing recovery clients. An unresolved hold stays reserved pending receipt verification. A verified charge settles once.
- #442 and #445 added the managed OpenID Connect adapter and lifecycle tests. #449 connected a signed synthetic login to a pre-enrolled device and a separate capped delegation in private PostgreSQL. [Decision 447](docs/decisions/447.md) records the limits. No production identity provider, device registration or live inference is enabled.

## Integration since 568183c

- #367 and #369 added browser coverage for notifications, MCP, pinned skills, workbook and provider review. #371 added discard confirmation. #377 and #382 added scoped occurrence inspection and reviewed profile duplication.
- #375 benchmarked scoped history. #376 and #381 added bounded text codecs. #389 enforced header limits. #393�396 cover Telegram acknowledgment and history, a workbook receipt and a read-only MCP loopback.
- #378, #383 and #402 exercised disposable PostgreSQL recovery, grant changes during admission and hold ownership. Only the prototype enforces the extra cross-path guard. #406 reads scoped usage, current allowances and unresolved holds with exact units.
- #407�409 exercised fixed worker supervision, selected workbook opening and sandboxed browser control. [Run 52714764413](https://github.com/h55n/nimmee/actions/runs/52714764413) passed the four native paths together. No production grants, paid dispatch or shared billing migration.

## Integration since 998873d

- #324 and #350 bind disposable room switches and reject delayed approvals after switching away and back. #326 and #327 cover marker verification and read-only display proof. Automatic read updates remain disabled.
- #334 highlights literal transcript matches and #337 supports catalog deep links. #345, #347 and #356 preserve user choices during routine, mail and notification conflicts. #354 exercises reader and editor journeys in Linux Chrome.
- #114 inspects historical routine revisions. #288 covers synthetic draft teardown. #357 reviews MCP configuration and #358 displays a selected pinned skill without installation or execution.
- #363 exercises signed loopback ingress, SQLite replay and scoped pending readback. #283 normalizes a limited Telegram text subset, #292 prepares approved request bytes and #296 validates inert egress observations. No live dispatch or production authority is enabled.
- #365 adds API Node tests to shared discovery. The combined tree passed 70 API and 58 root tests. The [integration ledger](changes/372.md) records the remaining gates.

## Verified integration

- #314 introduced single-room navigation. #313 verifies reply and catalog rendering. #316 and #318 added localized history with exact disclosure and keyboard focus checks.
- #320 d03d6d9 connected granted rooms to durable accepted member text. Browsing another room cannot select its write destination. #321 tracks explicit switching separately.
- #235 998873d verified private read markers with synthetic display proof in [Chrome](https://github.com/h55n/nimmee/actions/runs/52577839763). Directory messages have no canonical conversation ordinal. Keep automatic marker updates disabled.

- Browser CI #308 dfa490b requires the approval and history suites. Chat preview #310 e26039e supports literal lists, quotations and fenced code with explicit copy. Catalog #311 f67b0b8 keeps all 269 entries readable if scripting fails. [Chrome run](https://github.com/h55n/nimmee/actions/runs/52529006635) used an instrumented clipboard and verified blocked script fallback. Live connector access is separate.

- Cloud scheduling and reservation #295 c814a73 includes #267, #271, #273 and #275. History #302 bf361da adds scoped keyset reads. Disposable PostgreSQL [run 52524553411](https://github.com/h55n/nimmee/actions/runs/52524553411) verified continuation after insert and immediate shutdown, foreign routine denial and authority change. No production grants.
- Transcript selection #303 b329b8e downloads reviewed text locally. The journal fixture now has durable Needs You approvals #304 19774b0 and agent history #309 7c45677, the exact #306 patch. [Chrome evidence](https://github.com/h55n/nimmee/actions/runs/52526379523) covers explicit decisions, restart, offline focus, expiry and 23 runs across pages. The main chat shell still needs host integration.
- Browser CI #307 uses test-only Playwright Core and installed Chrome. Keep both browser suites mandatory when changing this surface. No live account, inference or payment was used.

## Managed cloud priority

The target is an agent that can continue work when the laptop is off. The next proof is a metered cloud task with a scoped reservation, durable outbox, cancellation, reconnect and receipt reconciliation. Ollama is deferred. No account access, deployed worker, provider call or payment collection is implied.

The [integration ledger](changes/268.md) covers 49 first-parent commits since 9d05bb8. It records 19 newly reviewed DOTS merges and the independent review queue. Local and synthetic paths now cover journal recovery, reviewed approvals, role-scoped profile history, stored connector selection, notifications, schedule edits, mail drafts, backup inspection and model-route explanation. These are separate surfaces. The managed service still needs authenticated integration and runtime proof.

Keep all 379 acceptance scenarios and 269 plugin entries separate from PR throughput. This update awards no production acceptance. See [issue #4](https://github.com/h55n/nimmee/issues/4) for newer heads and [handoff](handoff.md) for current boundaries.

## Archived review through batch 8

40 implementation and support PRs merged through 9d05bb8. See the [review ledger](changes/105.md) for exact head and merge commits, quality flags, holds and verification. The offline wire boundary, SQLite journal, fixture workspace, connector and policy helpers are integrated. The PostgreSQL ledger remains disposable. No live deployment, payment authority, native enablement or production model integration.

Verified production acceptance remains 0/379. The 269 plugin identifiers are indexed, with no end-to-end verification claimed. Unit and fixture tests track a different measure.

## Archived kickoff snapshot

|Area|State|Evidence|
|---|---|---|
|System and experience design|Drafted|README links architecture, contracts, tokens, prompts and cost model|
|Acceptance inventory|Indexed|218 desktop, 84 agent and 77 integration scenarios. Overlap is intentional. These are requirements, not passes.|
|Policy kernel|Offline tests pass|Plan constants, token estimates, calendar month and Monday UTC resets, spend admission and context ranking|
|Local runner|Simulation only|npm run demo, no durable reservations or live model calls|
|Release engineering|Bootstrap|Lockfile, CI workflow, PR template, ownership rules|
|Clients, cloud, native, providers and payments|Planned|See delivery gates and GitHub issues|

Local Windows Node 24 verification: strict typecheck and 9 unit tests passed. Catalog structure passed. No installer, audited live connections, provider eligibility, production load results or full visual parity claims. Log future results by commit, platform and test command. Reconcile inventory at every release.

## Completion snapshot

0 of 379 product scenarios independently verified. Desktop 0/218, agents 0/84, integrations 0/77. Separately 269 catalog entries indexed, 0 verified end to end. Six initial work packages queued, unassigned at kickoff. See the [live queue](https://github.com/h55n/nimmee/issues) and [work map](docs/work-map.md). Kernel unit tests are separate from product acceptance.

At 6fb3419 the TypeScript baseline contained 119 lines of core policy code, 20 demo lines and 86 test lines. Initial CI passed Windows, Linux and macOS. Changes after that revision require new CI evidence.
