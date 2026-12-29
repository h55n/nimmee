# Bounded artifact revision presentation

Issue #22 supports D-137 and D-141. Strict TypeScript helpers for **already-authorized** artifact revision display records and already-decoded plain-text views. The helpers neither load an artifact nor decide who may read one. There is no restore, undo, edit, permission, clipboard, file import, renderer, network, public wire contract or provider action.

Run the complete synthetic fixture from the repository root using Node 24:

```sh
node packages/ui/revisions/demo.ts
node --test packages/ui/revisions/presentation.test.ts
```

The demo validates two synthetic revisions, produces their display labels and renders a text comparison. It reports 2 unchanged, 1 deleted and 2 inserted lines. No real data, external files, credentials or services are needed.

## Interface and presentation

Call `validateArtifactRevisions` with an artifact ID, title and a bounded list of already-visible revision metadata. Revision ordinals are positive canonical decimal strings so that values above the safe integer range remain exact. Duplicate IDs or ordinals, malformed UTC instants and unexpected fields are rejected. The list is sorted by supplied ordinal only; it does not say it contains all revisions, the active revision or the latest revision on the authority. Revalidate deserialized records.

Use `revisionPresentation` to derive an accessible revision label. `compareArtifactText` takes the validated list and two supplied source records with that artifact's ID, a visible revision ID and plain text. Unknown/cross-artifact revisions fail closed. For non-text revisions, oversized source, invalid controls and unsupported line separators the result is `blocked`. Never substitute an empty document for an unavailable revision.

- `exact`: the comparison found exact inserted, deleted and unchanged line counts. A change of CRLF/LF/CR or missing final line ending is a change even if the visible line text is the same. Ties between equally minimal edit sequences prefer deletion of the left line.
- `partial`: the deterministic comparison bound prevented a complete result. Equal prefix and suffix lines are still known. `counts` is null, and the omitted middle has unknown counts and explicit left/right line totals. Do not treat partial counts as exact.
- Both results include explicit text labels and line numbers for each row, including ending type. `omitted` is a data row, not a clickable placeholder or a fabricated edit. If only the display is truncated, the exact full counts remain available and the omitted row contains its counts. If a display gap also contains an unknown comparison region, its counts remain null.

Render all supplied titles, text, labels and summaries as text, never markup. Use semantic headings and lists/table roles, keep inserted and deleted labels independent of color, and respect the content direction. Escape any executable markup in the future renderer. The helper accepts ordinary Unicode including RTL scripts; it refuses unpaired surrogates, control characters other than tab/CR/LF, bidi formatting controls, or Unicode line/paragraph separators to avoid ambiguous line numbering. It does not normalize or reinterpret valid content.

## Limits

128 visible revision entries; 128,000 UTF-16 code units and 4,000 CR/LF-delimited lines per source. The comparison first strips matching ends, then computes a bounded longest common subsequence of the remaining line tokens (up to 250,000 matrix cells, 16-bit storage). A larger middle is explicitly unknown; no expensive unbounded comparison fallback. Output includes at most 240 line rows and one extra display gap; exact counts still include hidden rows. The limit is a local presentation resource bound, not a storage or application-wide authority policy.

## Next

Connect these helpers to the approved React/Vite artifact view after contracts and access controls are reviewed. Keep independent preview/source scroll positions, actual revision selection, history loading, permission checks, explicit restore actions and screen-reader/keyboard/platform tests in the real feature scope. Do not mark D-137 or D-141 verified from the synthetic fixture.
