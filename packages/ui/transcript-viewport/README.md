# Transcript viewport

D-070/D-071 local display proposal. Mount with `mountTranscriptViewport(container)` and load `viewport.css`. On each actual conversation activation, including returning to a previous conversation, call `activate()` and give the returned callback only to that host scope. Call `clear()` whenever the host revokes current visibility and `dispose()` when unmounting. Older callbacks cannot update the view. This is a view fence, not a source of authority.

Supply ordered, complete snapshots of the host's currently visible window, with unique stable message IDs and literal text. Append, text revision, prepending history, and removal can all be reflected by replacing that snapshot. While away, only trailing IDs beyond a surviving prior row contribute to the unseen count. A completely disjoint window is not assumed to be an append. Existing row text edits do not create a new message or mark it read.

Run the fictional local fixture with `node packages/ui/transcript-viewport/preview.mjs`. Test with `node --test packages/ui/transcript-viewport/model.test.ts` and `node packages/ui/transcript-viewport/browser.mjs` (Playwright on the module path or set `PLAYWRIGHT_MODULE`, with sandbox-capable Chromium via `CHROMIUM_PATH`). Set `TRANSCRIPT_SCREENSHOT_PATH` to retain a synthetic reading-away view.
