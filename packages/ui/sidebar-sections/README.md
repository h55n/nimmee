# Scoped sidebar section organization

D-019/D-020: named groups of authorized rooms and contacts, visible local collapse controls, exact hidden unread sums, keyboard reorder controls and pointer drag/drop with an equivalent non-drag move action. Stable item and section IDs. Collapse state is ephemeral for one viewer/workspace and never persists or exposes an unauthorized item.

The trusted host supplies the current authorized ordered sections and exact viewer/workspace/revision. Only visible, bounded IDs may be moved. Each move identifies an exact source and destination/before target; section reorder and item move are separate tagged requests. Before dispatch re-read the current snapshot and verify the exact revision and proposed move. The host's injected compare-and-set callback must independently authorize and atomically update its state. No optimistic reordering or automatic retry. Allow only one pending mutation, invalidate/abort on scope loss or changed snapshot, and disregard late replies. Accepted reply must bind the request scope and authoritative new revision/order. Refused means no write. Ambiguity blocks the old revision until host reconciliation. The component never opens a private conversation, commits data itself or grants permissions.

Use native buttons and labels, accessible keyboard alternatives for all drag operations, focus restoration after render, scoped local drag tokens and no data from external drag. Do not automatically write on collapse, focus, filtering, loading or mounting. Synthetic loopback only. No real account, message/history, persistence, notification, shared preference/ACL, framework/transport or deployment. Codex owns integration and merge.

## Run and mount

Use Node 24 after the repo's standard dependency install:

- node packages/ui/sidebar-sections/preview.mjs prints the synthetic localhost URL.
- node --test packages/ui/sidebar-sections/model.test.ts runs the focused controls/state checks.

Mount createSidebarSections with a trusted current() reader and injected move() CAS dispatcher. Call refresh() on any authorized snapshot or availability change, disconnect() immediately when access is uncertain, and dispose() when unmounting. The host must perform its own authorization and exact atomic revision comparison. Returned accepted receipt must identify the same original scope and independently readable new revision whose ordering equals the planned move; an already-authorized host snapshot remains the only display authority. Explicit refusal means no write; ambiguous or superseded move is never automatically retried. The bounded 64-target revision ledger contains only scope IDs and revision keys, no history, and refuses further mutation instead of evicting unresolved/replayed keys. A production host must reconcile before creating a new authorized session.

Collapse is local, not a write, and hidden items are absent from the view while their exact authorized unread counts are aggregated. Cross-workspace change/disconnect clears collapse memory. Native move buttons, destination selection and Alt+Up/Down on a row provide accessible alternatives to pointer drag. Pointer tokens exist only inside the mounted organizer; no IDs are transferred outside the component, no external drag is accepted. Actual browser.mjs verification requires separately approved browser resources, an absolute PLAYWRIGHT_MODULE/CHROMIUM_PATH and optional SCREENSHOT_DIR for synthetic evidence.
