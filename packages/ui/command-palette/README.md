# Contextual command palette

D-026: expose an accessible command palette only within the host-provided active scope. The host provides a snapshot of viewer, workspace, authorization revision, and command descriptors that it has already authorized for display. Availability may be disabled by context. Commands not authorized for display must never be supplied to the component.

The component uses bounded plain-text labels and descriptions, deterministic literal filtering, local Mod+K/arrow/Enter/Escape handling, and focus restoration. The host must disable palette shortcuts during remote input. No global browser, OS hotkey, private route, or native action is installed here.

Each activation checks the exact current scope, command ID, and available status again through a synchronous trusted host read. An injected dispatcher receives the immutable scope and command ID plus an abort signal; it must independently verify authority before doing any real action. Revocation, scope change, disconnect, disposal, and replaced command sets invalidate stale work. No queued or automatic retry is allowed. Late replies cannot change the newer UI.

This isolated reusable component and local synthetic preview are independent of the production renderer, service permissions, native command handling and public contract. Codex owns those integrations. No new dependency or shared lockfile.
