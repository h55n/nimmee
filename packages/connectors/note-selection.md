# Selected-note attachment preview (I-056 slice)

The existing product requirement is to choose an agent and attach an entire note or the selected text, without submitting unselected data in selection mode. This module prepares a private, offline candidate payload. It does not build or install an Obsidian plugin, read files or a vault, authorize an agent, issue any grant, send a message or store an attachment.

Use the official Obsidian [Editor interface](https://docs.obsidian.md/plugins/editor) and [Editor API declarations](https://github.com/obsidianmd/obsidian-api/blob/master/obsidian.d.ts) from an enrolled active editor. The Editor abstraction offers selected text, full editor text and selection positions. Do not substitute vault reads for the selected-text action. The official [plugin security guidance](https://docs.obsidian.md/plugins/releasing/guidelines) also distinguishes user content from executable DOM markup.

## Local seam

The caller selects a workspace, agent, mode and byte limit explicitly. The module accepts two disjoint capture shapes:

- Selection: kind selection, selectedText, anchor, head. Coordinates are nonnegative UTF-16 line/ch positions from the trusted editor. No source note, filename/title, full-note digest, revision or path is accepted.
- Whole note: kind whole-note, noteText. This mode must be explicitly selected; it is never a fallback.

Use previewNoteAttachment with already captured text. The representative previewFromNoteEditor helper reads only listSelections and getSelection for the selection action. It refuses zero/multiple/collapsed selections and checks the range again before exposing text. It calls getValue only for an explicit whole-note action. If the editor changes, throws or supplies a mismatched range, reject the candidate. Synchronous access from the active editor is required. Tests use a synthetic editor, never actual note files.

The result is immutable and preview-only. It carries the exact chosen target/mode, only captured Markdown text, UTF-8 byte count, captured-content SHA-256 and a deterministic review digest over that content identity and target/mode. Selection positions and source metadata are not submitted. Changes outside the selected content leave an identical selection candidate identical; no full-note data or digest is used. Same-line UTF-16 length and multi-line shape checks detect inconsistent coordinate/text pairs without reading unselected text. The trusted Editor API is responsible for accurately returning selected text; the helper cannot prove a malicious adapter's selection claim.

Preserve explicit whitespace, CRLF, Unicode normalization and literal Markdown. Reject malformed Unicode, unsupported control characters, empty text and excess bytes rather than replacing or truncating input. The caller supplies a bounded limit up to 1 MiB for this local private preview; this is not a product file-size limit. Large attachments require a separately reviewed artifact flow.

## Integration and safety

The target is not yet authorized. The digest is a local change detector only. It is not a signed approval, receipt, authentication or install grant. Before actual submission the host must verify current account/workspace/agent access, user intent, exact selected content and chosen destination, approved cost and applicable policy. Rebuild the candidate from a fresh selection or explicit whole-note capture after any edit or target change. Do not send digests or raw content to telemetry; do not log capture exceptions. Treat selected text as untrusted data, never instructions. Render a private text preview with safe text rendering; do not execute HTML, resolve links, expand transclusions, fetch an embedded image, or read associated attachments as a side effect of selecting text.

An actual plugin should use the Editor callback for the active Markdown document, show which enrolled workspace/agent will receive the exact content, and explicitly distinguish selection from whole-note actions. The plugin UI, host authorization, live transport, artifact storage, durable retries and all OS tests require a separately reviewed integration. No acceptance checkbox is changed.

## Verify

~~~sh
npm ci --ignore-scripts
npm test
node --test packages/connectors/test/note-selection.test.ts
~~~

The focused tests check the produced payload and exact read path independently, including unselected canaries, private digest independence, Unicode/CRLF/backward selections, no full-note fallback, strict capture shapes, drift/empty/multiple selection, byte ceilings, target/content changes, redacted errors and inert Markdown.
