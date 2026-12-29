# Contextual command palette

D-026: expose an accessible command palette only within the host-provided active scope. The host provides a snapshot of viewer, workspace, authorization revision, and command descriptors that it has already authorized for display. Availability may be disabled by context. Commands not authorized for display must never be supplied to the component.

The component uses bounded plain-text labels and descriptions, deterministic literal filtering, local Mod+K/arrow/Enter/Escape handling, and focus restoration. The host must disable palette shortcuts during remote input. No global browser, OS hotkey, private route, or native action is installed here.

Each activation checks the exact current scope, command ID, and available status again through a synchronous trusted host read. An injected dispatcher receives the immutable scope and command ID plus an abort signal; it must independently verify authority before doing any real action. Revocation, scope change, disconnect, disposal, and replaced command sets invalidate stale work. No queued or automatic retry is allowed. Late replies cannot change the newer UI.

This isolated reusable component and local synthetic preview are independent of the production renderer, service permissions, native command handling and public contract. Codex owns those integrations. No new dependency or shared lockfile.

## Run and mount

Run Node 24 after the standard offline-capable dependency install:

```sh
node packages/ui/command-palette/preview.mjs
node --test packages/ui/command-palette/model.test.ts
node packages/ui/command-palette/bench.ts
```

Use the printed loopback URL. The fixture uses synthetic navigation only, never a real route or execution resource. Existing independently installed Playwright and Chromium may be supplied using absolute PLAYWRIGHT_MODULE and CHROMIUM_PATH to run browser.mjs; optionally SCREENSHOT_DIR identifies an existing private destination for synthetic screenshot evidence.

Call createCommandPalette with a synchronous trusted current() and a dispatcher. The host must call refresh() after establishing authorization and on every scope/availability/shortcut change, and disconnect() before access is uncertain. This immediately purges the open palette, query and rows. Explicit refresh() is required to re-enable it. The host must not retain hidden command descriptors or treat a command ID as a capability. Real effects require a fresh authority decision and idempotent execution at the destination; an AbortSignal cannot undo a committed effect.

Mount inside the conversation or workspace keyboard boundary. The dialog uses native modal focus handling. Filter supports NFC case-insensitive literal terms; disabled visible commands have reasons. Mod+K applies only to this host and only if enabled; arrow keys cycle available matches, Enter activates, Escape closes, composition is respected, and focus returns to a connected opener. A scope change closes the palette rather than reusing its old query. At most 128 commands and 160 query units are accepted. On disposal remove the view and dispose the controller.
