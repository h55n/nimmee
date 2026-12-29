# Authorized transcript search

D-083: open Find in thread on the active conversation. Search literal text, see the selected hit and count, and move with Previous, Next, Enter or Shift+Enter. Mod+F works inside the conversation; Escape restores focus. Selected text is highlighted with text nodes and a named selected result, not rendered as HTML.

Run the local synthetic preview with Node 24 after `npm ci --ignore-scripts`:

```sh
node packages/ui/transcript-search/preview.mjs
node --test packages/ui/transcript-search/model.test.ts
node packages/ui/transcript-search/bench.ts
```

The preview binds to an ephemeral loopback port and prints its URL. It makes no outbound requests and uses no account, personal transcript or provider. To run the browser verification against a separately available Playwright and Chromium, set absolute `PLAYWRIGHT_MODULE` and `CHROMIUM_PATH` and run:

```sh
node packages/ui/transcript-search/browser.mjs
```

Optionally give `SCREENSHOT_DIR` an existing private directory for synthetic evidence.

## Host integration

The host mounts `mountTranscriptSearch` on its conversation container and feeds `createTranscriptSearch` an already authorized page loader. Pass exact viewer, workspace, thread and authorization revision from the trusted session. The loader accepts only the scope, older-page cursor and abort signal. It must check access itself. It returns the same scope, chronologically ordered plain text messages and an older-page cursor or null. A match is only a local message ID and a UTF-16 range; it is never an authorization grant. A consumer rechecks visibility before navigating to its selected message.

Call `connect` when the active scope or its authorization revision changes. Call `disconnect` immediately when access is uncertain; loaded content and hits clear. Reconnect with a freshly authorized scope. Closing a workspace must call `connect(null)` and dispose the control. Query memory stays in process, bounded to 24 rooms of the same viewer, workspace and authorization revision. Queries never go to the page loader or storage. Late replies cannot repopulate a newer view.

Search uses case-insensitive NFC grapheme mapping and non-overlapping literal ranges. Older pages load on request. Counts are labeled as loaded history until scanning reaches the end, and the 2,000-hit cap is explicit. Page, cursor, message and character bounds fail closed. Production renderer integration, actual access, global search, cross-client history completeness and device accessibility remain separate.
