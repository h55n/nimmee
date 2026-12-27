/**
 * D-137/D-141 local presentation support for already-authorized artifact revisions.
 * Does not read artifacts, establish authority, detect edit conflicts, or restore.
 */
export const REVISION_LIMITS = Object.freeze({
  revisions: 128,
  textCharacters: 128_000,
  lines: 4000,
  matrixCells: 250_000,
  displayedLines: 240,
});

export type RevisionLabel = Readonly<{
  id: string;
  ordinal: string;
  createdAt: string;
  authorLabel: string;
  summary: string;
  kind: "text" | "other";
}>;
export type ArtifactRevisionList = Readonly<{
  artifactId: string;
  title: string;
  revisions: readonly RevisionLabel[];
}>;
const validatedLists = new WeakSet<ArtifactRevisionList>();
const identifier = /^[A-Za-z0-9_-]{1,128}$/u;
const ordinalPattern = /^[1-9][0-9]{0,19}$/u;
const utcInstant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const unsafeControl = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]|\p{Bidi_Control}|\p{Surrogate}/u;
const metadataNewline = /[\r\n\t\u2028\u2029]/u;
const unsupportedTextSeparator = /[\u2028\u2029]/u;

function dataRecord(input: unknown, fields: readonly string[]): Record<string, unknown> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) throw new TypeError("Expected plain data record");
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) throw new TypeError("Expected plain data record");
  const keys = Reflect.ownKeys(input);
  if (keys.length !== fields.length || keys.some(key => typeof key !== "string" || !fields.includes(key))) throw new TypeError("Unexpected metadata fields");
  const result: Record<string, unknown> = Object.create(null);
  for (const key of fields) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor || !("value" in descriptor)) throw new TypeError("Expected data property");
    result[key] = descriptor.value;
  }
  return result;
}

function checkedId(input: unknown): string {
  if (typeof input !== "string" || !identifier.test(input)) throw new TypeError("Invalid identifier");
  return input;
}

function label(input: unknown, maximum: number, required = true): string {
  if (typeof input !== "string" || input.length > maximum || unsafeControl.test(input) || metadataNewline.test(input) || (required && !input.trim())) throw new TypeError("Invalid display label");
  return input;
}

function instant(input: unknown): string {
  if (typeof input !== "string" || !utcInstant.test(input)) throw new TypeError("Expected UTC instant with milliseconds");
  const date = new Date(input);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== input) throw new TypeError("Invalid UTC instant");
  return input;
}

/**
 * Lists only the revisions the caller supplies. Count and order never imply the
 * list is complete, current, or an authorization grant.
 */
export function validateArtifactRevisions(input: unknown): ArtifactRevisionList {
  const { artifactId, title, revisions } = dataRecord(input, ["artifactId", "title", "revisions"]);
  const artifact = checkedId(artifactId), artifactTitle = label(title, 256);
  if (!Array.isArray(revisions) || revisions.length > REVISION_LIMITS.revisions) throw new RangeError("Invalid revision list length");
  const ids = new Set<string>(), ordinals = new Set<string>(), parsed: RevisionLabel[] = [];
  for (let i = 0; i < revisions.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(revisions, String(i));
    if (!descriptor || !("value" in descriptor)) throw new TypeError("Expected dense data list");
    const { id, ordinal, createdAt, authorLabel, summary, kind } = dataRecord(descriptor.value, ["id", "ordinal", "createdAt", "authorLabel", "summary", "kind"]);
    const revisionId = checkedId(id);
    if (ids.has(revisionId) || typeof ordinal !== "string" || !ordinalPattern.test(ordinal) || ordinals.has(ordinal)) throw new TypeError("Duplicate or invalid revision metadata");
    if (kind !== "text" && kind !== "other") throw new TypeError("Unknown revision display kind");
    ids.add(revisionId); ordinals.add(ordinal);
    parsed.push(Object.freeze({ id: revisionId, ordinal, createdAt: instant(createdAt), authorLabel: label(authorLabel, 128), summary: label(summary, 1024, false), kind }));
  }
  // Decimal strings retain exact order even beyond IEEE-754 safe integers.
  parsed.sort((a, b) => a.ordinal.length - b.ordinal.length || (a.ordinal < b.ordinal ? -1 : a.ordinal > b.ordinal ? 1 : 0));
  const list = Object.freeze({ artifactId: artifact, title: artifactTitle, revisions: Object.freeze(parsed) });
  validatedLists.add(list);
  return list;
}

function assertList(list: ArtifactRevisionList): void {
  if (!validatedLists.has(list)) throw new TypeError("Validate display revisions first");
}

export type RevisionPresentation = Readonly<{ revision: RevisionLabel; label: string }>;
export function revisionPresentation(list: ArtifactRevisionList): readonly RevisionPresentation[] {
  assertList(list);
  return list.revisions.map(revision => ({ revision, label: "Revision " + revision.ordinal + " · " + revision.createdAt + " · " + revision.authorLabel }));
}

type Ending = "" | "\n" | "\r\n" | "\r";
type Line = Readonly<{ text: string; ending: Ending; key: number }>;
type EndingLabel = "No line ending" | "LF" | "CRLF" | "CR";
type Counts = Readonly<{ inserted: number; deleted: number; unchanged: number }>;
export type ComparisonLine = Readonly<{
  kind: "inserted" | "deleted" | "unchanged";
  leftLine: number | null;
  rightLine: number | null;
  text: string;
  ending: EndingLabel;
  label: string;
}>;
export type ComparisonGap = Readonly<{
  kind: "omitted";
  reason: "comparison-work-limit" | "display-line-limit";
  leftLines: number;
  rightLines: number;
  // Null means the omitted middle was not compared, not that no changes exist.
  counts: Counts | null;
  label: string;
}>;
export type ComparisonRow = ComparisonLine | ComparisonGap;
export type Comparison = Readonly<{
  status: "exact" | "partial";
  relation: "identical" | "different";
  left: RevisionLabel;
  right: RevisionLabel;
  totalLeftLines: number;
  totalRightLines: number;
  /** Null if the middle was not compared. Known counts may still describe exact equal ends. */
  counts: Counts | null;
  knownCounts: Counts;
  rows: readonly ComparisonRow[];
  accessibleSummary: string;
}> | Readonly<{
  status: "blocked";
  reason: "text-character-limit" | "text-line-limit" | "unsafe-text" | "non-text-revision";
}>;

type SourceResult = { revision: RevisionLabel; text: string };
function readSource(list: ArtifactRevisionList, input: unknown): SourceResult {
  const { artifactId, revisionId, text } = dataRecord(input, ["artifactId", "revisionId", "text"]);
  if (checkedId(artifactId) !== list.artifactId) throw new TypeError("Cross-artifact comparison rejected");
  const id = checkedId(revisionId);
  const revision = list.revisions.find(item => item.id === id);
  if (!revision || typeof text !== "string") throw new TypeError("Unknown revision or malformed text");
  return { revision, text };
}

function splitLines(text: string, keys: Map<string, number>): readonly Line[] | null {
  const lines: Line[] = [];
  function push(value: string, ending: Ending): boolean {
    if (lines.length >= REVISION_LIMITS.lines) return false;
    // The text excludes CR/LF. The complete text + terminator is a unique line key.
    const complete = value + ending;
    let key = keys.get(complete);
    if (key === undefined) { key = keys.size + 1; keys.set(complete, key); }
    lines.push({ text: value, ending, key });
    return true;
  }
  let start = 0;
  for (const match of text.matchAll(/\r\n|\r|\n/gu)) {
    const index = match.index!;
    if (!push(text.slice(start, index), match[0] as Ending)) return null;
    start = index + match[0].length;
  }
  if (start < text.length && !push(text.slice(start), "")) return null;
  return lines;
}

function endingLabel(ending: Ending): EndingLabel {
  switch (ending) {
    case "\n": return "LF";
    case "\r\n": return "CRLF";
    case "\r": return "CR";
    default: return "No line ending";
  }
}
function lineRow(kind: ComparisonLine["kind"], token: Line, leftLine: number | null, rightLine: number | null): ComparisonLine {
  const ending = endingLabel(token.ending);
  const position = kind === "unchanged" ? "Unchanged, left " + leftLine + ", right " + rightLine
    : kind === "inserted" ? "Inserted, right " + rightLine : "Deleted, left " + leftLine;
  return { kind, leftLine, rightLine, text: token.text, ending, label: position + ", " + ending };
}
function countRows(rows: readonly ComparisonRow[]): { inserted: number; deleted: number; unchanged: number } {
  const counts = { inserted: 0, deleted: 0, unchanged: 0 };
  for (const row of rows) {
    if (row.kind !== "omitted") counts[row.kind]++;
    else if (row.counts) {
      counts.inserted += row.counts.inserted;
      counts.deleted += row.counts.deleted;
      counts.unchanged += row.counts.unchanged;
    }
  }
  return counts;
}

function gap(reason: ComparisonGap["reason"], leftLines: number, rightLines: number, counts: Counts | null): ComparisonGap {
  return { kind: "omitted", reason, leftLines, rightLines, counts, label: reason === "comparison-work-limit"
    ? "Comparison limit reached. " + leftLines + " left lines and " + rightLines + " right lines not compared."
    : leftLines + " left lines and " + rightLines + " right lines not shown. " + (counts ? "Their comparison counts remain included." : "Some were not compared.") };
}

function limitDisplay(rows: readonly ComparisonRow[]): readonly ComparisonRow[] {
  if (rows.length <= REVISION_LIMITS.displayedLines) return rows;
  // Preserve both ends and report precisely what is omitted from display.
  // If the unknown middle gap is in the omitted block, retain its unknown status.
  const edge = Math.floor(REVISION_LIMITS.displayedLines / 2);
  const hidden = rows.slice(edge, -edge);
  let left = 0, right = 0;
  const unknown = hidden.some(row => row.kind === "omitted" && row.counts === null);
  const exact = countRows(hidden);
  for (const row of hidden) {
    if (row.kind === "omitted") { left += row.leftLines; right += row.rightLines; }
    else { if (row.leftLine !== null) left++; if (row.rightLine !== null) right++; }
  }
  // An explicit synthetic gap is in addition to the displayed line cap.
  return [...rows.slice(0, edge), gap("display-line-limit", left, right, unknown ? null : exact), ...rows.slice(-edge)];
}

/**
 * Compute exact line edits where bounded; otherwise retain only proven equal
 * ends and mark the middle unknown. A CRLF/LF or final-terminator change is a
 * line change; same-looking text with different line endings is not identical.
 * No HTML, clipboard, restore or file I/O.
 */
export function compareArtifactText(list: ArtifactRevisionList, leftInput: unknown, rightInput: unknown): Comparison {
  assertList(list);
  const left = readSource(list, leftInput), right = readSource(list, rightInput);
  if (left.revision.kind !== "text" || right.revision.kind !== "text") return { status: "blocked", reason: "non-text-revision" };
  if (left.text.length > REVISION_LIMITS.textCharacters || right.text.length > REVISION_LIMITS.textCharacters) return { status: "blocked", reason: "text-character-limit" };
  if (unsafeControl.test(left.text) || unsafeControl.test(right.text) || unsupportedTextSeparator.test(left.text) || unsupportedTextSeparator.test(right.text)) return { status: "blocked", reason: "unsafe-text" };
  const relation = left.text === right.text ? "identical" : "different";
  if (left.revision.id === right.revision.id && relation !== "identical") throw new TypeError("Same revision has inconsistent supplied display text");
  const keys = new Map<string, number>();
  const a = splitLines(left.text, keys), b = splitLines(right.text, keys);
  if (!a || !b) return { status: "blocked", reason: "text-line-limit" };
  let prefix = 0;
  while (prefix < Math.min(a.length, b.length) && a[prefix].key === b[prefix].key) prefix++;
  let suffix = 0;
  while (suffix < Math.min(a.length, b.length) - prefix && a[a.length - suffix - 1].key === b[b.length - suffix - 1].key) suffix++;
  const rows: ComparisonRow[] = [];
  for (let i = 0; i < prefix; i++) rows.push(lineRow("unchanged", a[i], i + 1, i + 1));
  const n = a.length - prefix - suffix, m = b.length - prefix - suffix;
  let exact = true;
  if (n === 0 || m === 0) {
    for (let i = 0; i < n; i++) rows.push(lineRow("deleted", a[prefix + i], prefix + i + 1, null));
    for (let j = 0; j < m; j++) rows.push(lineRow("inserted", b[prefix + j], null, prefix + j + 1));
  } else if ((n + 1) * (m + 1) > REVISION_LIMITS.matrixCells) {
    exact = false;
    rows.push(gap("comparison-work-limit", n, m, null));
  } else {
    const stride = m + 1;
    const matrix = new Uint16Array((n + 1) * stride);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      matrix[i * stride + j] = a[prefix + i].key === b[prefix + j].key
        ? 1 + matrix[(i + 1) * stride + j + 1]
        : Math.max(matrix[(i + 1) * stride + j], matrix[i * stride + j + 1]);
    }
    // Ties prefer deleting the left line. Never emit a fabricated "changed" line.
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[prefix + i].key === b[prefix + j].key) {
        rows.push(lineRow("unchanged", a[prefix + i], prefix + i + 1, prefix + j + 1));
        i++; j++;
      } else if (i < n && (j === m || matrix[(i + 1) * stride + j] >= matrix[i * stride + j + 1])) {
        rows.push(lineRow("deleted", a[prefix + i], prefix + i + 1, null)); i++;
      } else {
        rows.push(lineRow("inserted", b[prefix + j], null, prefix + j + 1)); j++;
      }
    }
  }
  for (let i = 0; i < suffix; i++) rows.push(lineRow("unchanged", a[a.length - suffix + i], a.length - suffix + i + 1, b.length - suffix + i + 1));
  const knownCounts = countRows(rows), visible = limitDisplay(rows);
  const heading = list.title + " — Revision " + left.revision.ordinal + " to revision " + right.revision.ordinal + ". ";
  const summary = exact
    ? (relation === "identical" ? "No text change. " : "Text differs. ") + knownCounts.unchanged + " unchanged, " + knownCounts.deleted + " deleted, " + knownCounts.inserted + " inserted lines."
    : "Text differs. Comparison limit reached; change counts are incomplete. " + knownCounts.unchanged + " known unchanged lines. The middle is not compared.";
  const omission = visible.some(row => row.kind === "omitted") ? " Some lines are omitted; inspect omission labels." : "";
  return { status: exact ? "exact" : "partial", relation, left: left.revision, right: right.revision, totalLeftLines: a.length, totalRightLines: b.length,
    counts: exact ? knownCounts : null, knownCounts, rows: visible, accessibleSummary: heading + summary + omission };
}
