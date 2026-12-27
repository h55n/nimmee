# Private authorized transcript export

This is the bounded private artifact generation boundary supporting D-084/D-085. It does not read any actual history by itself, grant export access, write a file, share a link or mutate a transcript.

Call `exportTranscript(request, broker, options)` with an explicit chosen format (JSON, plain text, Markdown), exact selected stable IDs or explicitly chosen all visible snapshot, and attachment policy (omit or metadata). The authenticated existing broker must separately verify current export permission, not just message read permission, for the exact workspace/member/device/thread/epoch/authority revision and consistent named snapshot revision. It returns only already-authorized, visible, canonical finalized member/assistant text messages. No hidden/system/provider/tool payload, secret requests or partial stream text. Strict unexpected-field rejection catches projection mistakes; the actual trusted producer still owns visibility.

The exporter freezes the normalized query and digest, verifies exact echoed scope/query/cursor/total for each page, accepts canonical ascending decimal ordinals with gaps and advancing empty pages, rejects duplicate IDs or ordinals, missing selected IDs and extra members, and rechecks current authority before/finally after generation. A selected export never broadens its query. Cursor values and raw broker errors stay private.

Output JSON preserves exact Unicode text and stable IDs/ordinals/revisions/authors/UTC timestamps. Plain text and Markdown normalize presentation line endings and indent all message content and user-controlled labels. In Markdown only trusted headings are outside literal indented code blocks: no generated active links, HTML, images or remote tracking. This is not a general-purpose Markdown sanitizer or promise about custom nonstandard renderers. Supplied attachment metadata consists only of validated base names, media types and sizes (no paths, URLs, IDs or bytes); omit means the source must not return it. No attachment content fetch. The result has generic filename, media type, exact bytes, SHA-256 and counts. The trusted host must verify these bytes and separately authorize actual file delivery.

Bounds: 5,000 messages and explicit selected IDs (512 KiB aggregate ID bytes), 64 records/page, 128 pages, 65,536 UTF-8 text bytes/message, 16 attachment metadata records/message and 8,192 total, 8 MiB encoded artifact, 30-second overall deadline (or smaller supplied 10–30,000 ms). No artifact returns before complete verified pagination. Malformed/changed authority, count, scope, duplicate, capacity, timeout or cancellation fails closed and discards staged output; late results are ignored, no auto-retry. Broker must honor its abort signal. No hidden file read or external upload/production environment.

## Verify

```sh
npm ci --ignore-scripts
npm test
npm run demo
node --test apps/local/transcript-export/export.test.ts
node apps/local/transcript-export/benchmark.ts
```

Tests use a disposable synthetic broker and one disposable exact output-file proof. No real history, attachment, file sharing or other person. See proposed ADR and changes/94.md. Full product requires authorized consistent history/snapshot source, selection/permission UI, actual private file delivery and approved attachment handling on real supported clients.
