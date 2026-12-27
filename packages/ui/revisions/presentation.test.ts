import assert from "node:assert/strict";
import test from "node:test";
import {
  REVISION_LIMITS, compareArtifactText, revisionPresentation, validateArtifactRevisions,
  type Comparison, type ComparisonLine, type ArtifactRevisionList,
} from "./presentation.ts";

const old = { id: "r1", ordinal: "1", createdAt: "2026-12-27T10:00:00.000Z", authorLabel: "Example", summary: "Original", kind: "text" };
const next = { ...old, id: "r2", ordinal: "9007199254740993", createdAt: "2026-12-27T10:30:00.000Z", authorLabel: "Asha", summary: "Revised" };
const raw = () => ({ artifactId: "plan", title: "Review plan", revisions: [{ ...next }, { ...old }] });
const list = () => validateArtifactRevisions(raw());
const src = (revisionId: string, text: string) => ({ artifactId: "plan", revisionId, text });
const diff = (a: string, b: string) => compareArtifactText(list(), src("r1", a), src("r2", b));
function exact(result: Comparison) {
  assert.equal(result.status, "exact");
  if (result.status !== "exact") throw new Error("comparison must be exact");
  return result;
}
function lines(result: Comparison): readonly ComparisonLine[] {
  const { rows } = exact(result);
  assert.ok(rows.every(row => row.kind !== "omitted"));
  return rows;
}

test("validated revision list copies, sorts exact decimal ordinals and freezes supplied data", () => {
  const input = raw(), model = validateArtifactRevisions(input);
  input.revisions[1].authorLabel = "Changed";
  assert.equal(model.revisions[0].authorLabel, "Example");
  assert.equal(model.revisions[1].ordinal, "9007199254740993");
  assert.ok(Object.isFrozen(model.revisions));
  assert.ok(Object.isFrozen(model.revisions[0]));
  assert.deepEqual(revisionPresentation(model).map(r => r.label), [
    "Revision 1 · 2026-12-27T10:00:00.000Z · Example",
    "Revision 9007199254740993 · 2026-12-27T10:30:00.000Z · Asha",
  ]);
  assert.deepEqual(revisionPresentation(validateArtifactRevisions({ ...raw(), revisions: [] })), []);
});
test("strict records reject invalid, duplicate, sparse, suspicious and oversize metadata", () => {
  const bad = [
    null, [], {}, { ...raw(), extra: true }, { ...raw(), artifactId: "a/b" }, { ...raw(), title: " " },
    { ...raw(), title: "x".repeat(257) }, { ...raw(), title: "a\u202eb" }, { ...raw(), title: "a\nb" },
    { ...raw(), revisions: [old, old] }, { ...raw(), revisions: [old, { ...next, ordinal: old.ordinal }] },
    { ...raw(), revisions: [old, , next] }, { ...raw(), revisions: [{ ...old, ordinal: "01" }] },
    { ...raw(), revisions: [{ ...old, ordinal: "0" }] }, { ...raw(), revisions: [{ ...old, ordinal: 1 }] },
    { ...raw(), revisions: [{ ...old, createdAt: "2026-02-30T10:00:00.000Z" }] },
    { ...raw(), revisions: [{ ...old, createdAt: "2026-12-27T10:00:00+00:00" }] },
    { ...raw(), revisions: [{ ...old, kind: "script" }] }, { ...raw(), revisions: [{ ...old, authorLabel: "x\u0000y" }] },
    { ...raw(), revisions: Array.from({ length: REVISION_LIMITS.revisions + 1 }, (_, i) => ({ ...old, id: "r" + i, ordinal: String(i + 1) })) },
  ];
  for (const value of bad) assert.throws(() => validateArtifactRevisions(value));
  let accessed = false;
  assert.throws(() => validateArtifactRevisions({ artifactId: "plan", title: "x", get revisions() { accessed = true; return []; } }));
  assert.equal(accessed, false);
  assert.throws(() => revisionPresentation(raw() as ArtifactRevisionList));
});
test("unknown/cross-artifact revision or fake source shape fails closed; same revision text cannot disagree", () => {
  const model = list();
  assert.throws(() => compareArtifactText(model, { ...src("r1", "a"), artifactId: "other" }, src("r2", "b")));
  assert.throws(() => compareArtifactText(model, src("hidden", "a"), src("r2", "b")));
  assert.throws(() => compareArtifactText(model, { ...src("r1", "a"), extra: "value" }, src("r2", "b")));
  assert.throws(() => compareArtifactText(model, src("r1", "a"), src("r1", "b")));
  assert.equal(exact(compareArtifactText(model, src("r1", "a"), src("r1", "a"))).relation, "identical");
  const binary = validateArtifactRevisions({ ...raw(), revisions: [old, { ...next, kind: "other" }] });
  assert.deepEqual(compareArtifactText(binary, src("r1", "x"), src("r2", "y")), { status: "blocked", reason: "non-text-revision" });
});
test("literal diff lines have deterministic original positions, line endings and accessible labels", () => {
  const result = diff("A\nB\nD\n", "A\nC\nD\nE");
  const rows = lines(result);
  assert.deepEqual(exact(result).counts, { unchanged: 2, deleted: 1, inserted: 2 });
  assert.deepEqual(rows.map(row => [row.kind, row.leftLine, row.rightLine, row.text, row.ending]), [
    ["unchanged", 1, 1, "A", "LF"],
    ["deleted", 2, null, "B", "LF"],
    ["inserted", null, 2, "C", "LF"],
    ["unchanged", 3, 3, "D", "LF"],
    ["inserted", null, 4, "E", "No line ending"],
  ]);
  assert.equal(rows[1].label, "Deleted, left 2, LF");
  assert.match(exact(result).accessibleSummary, /2 unchanged, 1 deleted, 2 inserted lines/);
  const unicode = diff("भारत\nالعربية\n<em>text</em>", "भारत\nالعربية\n😀");
  assert.equal(lines(unicode)[1].text, "العربية");
  assert.equal(lines(unicode)[2].text, "<em>text</em>");
  assert.equal(lines(unicode)[3].text, "😀");
});
test("empty, same text and terminating newline changes are not confused", () => {
  const empty = exact(diff("", ""));
  assert.equal(empty.relation, "identical");
  assert.equal(empty.totalLeftLines, 0);
  assert.match(empty.accessibleSummary, /No text change/);
  assert.equal(lines(diff("", "\n"))[0].text, "");
  assert.equal(lines(diff("", "\n"))[0].ending, "LF");
  assert.deepEqual(exact(diff("a", "a\n")).counts, { unchanged: 0, inserted: 1, deleted: 1 });
  assert.deepEqual(lines(diff("a\r\n", "a\n")).map(x => [x.kind, x.ending]), [["deleted", "CRLF"], ["inserted", "LF"]]);
  assert.equal(lines(diff("a\r", "a\r"))[0].ending, "CR");
  assert.equal(lines(diff("a\n\n", "a\n"))[1].text, "");
});
test("deterministic exact reconstructions and optimal edit counts across all short binary line sequences", () => {
  const sequences = ["", ...Array.from({ length: 4 }, (_, i) => Array.from({ length: 2 ** (i + 1) }, (_, n) => Array.from({ length: i + 1 }, (_, bit) => ((n >> bit) & 1) ? "B\n" : "A\n").join(""))).flat()];
  function editDistance(a: string[], b: string[]): number {
    // Separate insertion/deletion oracle; replacements cost one deletion and one insertion.
    const previous = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const current = [i];
      for (let j = 1; j <= b.length; j++) current.push(a[i - 1] === b[j - 1] ? previous[j - 1] : Math.min(previous[j], current[j - 1]) + 1);
      previous.splice(0, previous.length, ...current);
    }
    return previous[b.length];
  }
  for (const a of sequences) for (const b of sequences) {
    const result = exact(diff(a, b)), rows = lines(result);
    assert.equal(rows.filter(row => row.kind !== "inserted").map(row => row.text + "\n").join(""), a);
    assert.equal(rows.filter(row => row.kind !== "deleted").map(row => row.text + "\n").join(""), b);
    const split = (s: string) => s ? s.trimEnd().split("\n") : [];
    assert.equal(result.knownCounts.inserted + result.knownCounts.deleted, editDistance(split(a), split(b)));
    assert.deepEqual(diff(a, b), result);
  }
});
test("comparison work bound reports unknown middle rather than invented counts", () => {
  const a = "Same\n" + "A\n".repeat(600) + "Tail\n", b = "Same\n" + "B\n".repeat(600) + "Tail\n";
  const result = diff(a, b);
  assert.equal(result.status, "partial");
  if (result.status !== "partial") throw new Error("Expected bounded partial diff");
  assert.equal(result.relation, "different");
  assert.equal(result.counts, null);
  assert.deepEqual(result.knownCounts, { inserted: 0, deleted: 0, unchanged: 2 });
  assert.equal(result.rows[1].kind, "omitted");
  assert.deepEqual(result.rows[1], { kind: "omitted", reason: "comparison-work-limit", leftLines: 600, rightLines: 600, counts: null, label: "Comparison limit reached. 600 left lines and 600 right lines not compared." });
  assert.match(result.accessibleSummary, /change counts are incomplete/);
});
test("display truncation preserves exact counts, explicit omitted rows, and both ends", () => {
  const a = "Same\n".repeat(400), b = "Same\n".repeat(400) + "Inserted\n";
  const result = exact(diff(a, b));
  assert.deepEqual(result.counts, { unchanged: 400, inserted: 1, deleted: 0 });
  assert.equal(result.rows.length, REVISION_LIMITS.displayedLines + 1);
  const omitted = result.rows.find(row => row.kind === "omitted");
  assert.deepEqual(omitted, { kind: "omitted", reason: "display-line-limit", leftLines: 161, rightLines: 161, counts: { unchanged: 161, inserted: 0, deleted: 0 }, label: "161 left lines and 161 right lines not shown. Their comparison counts remain included." });
  assert.equal(result.rows.at(-1)?.kind, "inserted");
  assert.match(result.accessibleSummary, /Some lines are omitted/);
  const partial = diff("Beginning\n".repeat(200) + "A\n".repeat(600) + "Ending\n".repeat(200),
    "Beginning\n".repeat(200) + "B\n".repeat(600) + "Ending\n".repeat(200));
  assert.equal(partial.status, "partial");
  if (partial.status !== "partial") throw new Error("Expected partial diff");
  assert.equal(partial.rows.find(row => row.kind === "omitted")?.counts, null);
  assert.equal(partial.knownCounts.unchanged, 400);
});
test("unsafe, malformed and oversized text blocks without any partial payload", () => {
  assert.deepEqual(diff("x".repeat(REVISION_LIMITS.textCharacters + 1), ""), { status: "blocked", reason: "text-character-limit" });
  assert.deepEqual(diff("A\n".repeat(REVISION_LIMITS.lines + 1), ""), { status: "blocked", reason: "text-line-limit" });
  for (const invalid of ["x\u0000", "x\ud800", "x\u202e", "x\u0085", "x\u2028", "x\u2029"]) assert.deepEqual(diff(invalid, ""), { status: "blocked", reason: "unsafe-text" });
  assert.equal(lines(diff("a\t1", "a\t1"))[0].text, "a\t1");
});
