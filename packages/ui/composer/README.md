# Scoped multiline composer

D-056: a reusable plain-text composer using an accessible textarea, a visible send mode control and nested list controls. Enter sends in the default mode. Mod+Enter sends in either mode. Shift+Enter inserts a line; with Mod+Enter preference, Enter inserts a line. Never submit during input-method composition or auto-repeat. Provide explicit indent/outdent on selected list lines without trapping Tab. Limit input to 32,000 UTF-16 units and preserve text and selections.

The host supplies exact current viewer, workspace, thread and authorization revision plus current submit availability. Before activation compare a fresh host snapshot, reject stale or unknown scope, and pass immutable scope/text plus AbortSignal to an injected submitter. The trusted submitter must authenticate, independently recheck authority and ensure idempotency before a real effect. Pending state fences duplicate submissions; context loss clears old text, invalidates work and aborts, without claiming committed effects can be undone. On uncertain completion keep text but disable further submissions until host reconciliation. No automatic retry.

Draft is ephemeral only. D-055 durable persistence, real transport, actual message delivery, attachments, provider access, global settings sync and production architecture remain separate. The localhost fixture uses synthetic confirmation only. No shared dependency, schema or lockfile changes.

## Local entry and host contract

Use Node 24 with the repository's standard dependencies. Run node packages/ui/composer/preview.mjs to print the synthetic loopback URL. Run node --test packages/ui/composer/model.test.ts for the focused checks.

Call createComposer with a trusted synchronous current() reader and independently authorized asynchronous submit(). Explicit refresh() after session authorization and after availability or scope changes. Call disconnect() immediately on uncertain access, and dispose both component and controller when unmounting. The component validates exact context and revision before dispatch, but the host must separately enforce permission and idempotency.

An accepted result is the host's explicit acknowledgment; refused must mean it did not accept the message. Exceptions or other ambiguous results are marked uncertain and keep the draft read-only. Do not advance revision merely to permit resubmission; the host must reconcile actual outcomes. Scope changes purge draft text. There is no durable per-room draft store. Mode preference is ephemeral here and remains a host/device setting in production. Selection offsets are UTF-16. Lists are plain-text ordered/unordered lines edited by two-space indentation; native textarea editing and Tab focus are retained.
