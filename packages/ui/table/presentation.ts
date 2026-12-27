/**
 * Data-only presentation helpers for already-authorized display cells (D-130).
 * No workbook parser, formula evaluation, clipboard I/O, or access decisions.
 */
export const TABLE_LIMITS = Object.freeze({
  sheets: 16,
  rowsPerSheet: 5000,
  columnsPerSheet: 128,
  workbookCells: 100_000,
  cellCharacters: 4096,
  workbookCharacters: 1_000_000,
  copyCells: 50_000,
  copyCharacters: 1_000_000,
});

export type DisplayCell = string | number | boolean | null;
export type DisplaySheet = Readonly<{
  id: string;
  title: string;
  columns: readonly string[];
  rows: readonly (readonly DisplayCell[])[];
}>;
export type DisplayWorkbook = Readonly<{ sheets: readonly DisplaySheet[] }>;
export type Position = Readonly<{ row: number; column: number }>;
export type Selection = Readonly<{ anchor: Position; focus: Position }>;
export type Range = Readonly<{ first: Position; last: Position; rows: number; columns: number; cells: number }>;

const validatedSheets = new WeakSet<DisplaySheet>();
const validatedWorkbooks = new WeakSet<DisplayWorkbook>();
const loneSurrogate = /\p{Surrogate}/u;
const idPattern = /^[A-Za-z0-9_-]{1,128}$/u;
// Text may include tab and line breaks; other ASCII controls are not display cells.
const otherAsciiControl = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u;

function record(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) throw new TypeError("Expected a data record");
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) throw new TypeError("Expected a plain data record");
  const actual = Reflect.ownKeys(input);
  if (actual.length !== keys.length || actual.some(k => typeof k !== "string" || !keys.includes(k))) throw new TypeError("Unexpected record fields");
  const result: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    const property = Object.getOwnPropertyDescriptor(input, key);
    if (!property || !("value" in property)) throw new TypeError("Expected data property");
    result[key] = property.value;
  }
  return result;
}

function array(input: unknown, max: number, minimum = 0): readonly unknown[] {
  if (!Array.isArray(input) || input.length < minimum || input.length > max) throw new RangeError("Invalid array dimensions");
  // A sparse row must never turn into an implied empty cell.
  const result: unknown[] = [];
  for (let i = 0; i < input.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(input, String(i));
    if (!descriptor || !("value" in descriptor)) throw new TypeError("Expected dense data array");
    result.push(descriptor.value);
  }
  return result;
}

function checkedText(value: unknown, max: number): string {
  if (typeof value !== "string" || value.length > max || otherAsciiControl.test(value) || loneSurrogate.test(value)) throw new TypeError("Invalid display text");
  return value;
}

function checkedCell(value: unknown): DisplayCell {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return checkedText(value, TABLE_LIMITS.cellCharacters);
}

/** Copy and freeze plain data after validating dimensions and total text size. */
export function validateDisplayWorkbook(input: unknown): DisplayWorkbook {
  const { sheets } = record(input, ["sheets"]);
  let cells = 0, characters = 0;
  const ids = new Set<string>();
  function count(value: string): string {
    characters += value.length;
    if (characters > TABLE_LIMITS.workbookCharacters) throw new RangeError("Workbook text limit exceeded");
    return value;
  }
  const parsed = array(sheets, TABLE_LIMITS.sheets, 1).map(item => {
    const { id, title, columns, rows } = record(item, ["id", "title", "columns", "rows"]);
    if (typeof id !== "string" || !idPattern.test(id) || ids.has(id)) throw new TypeError("Invalid or duplicate sheet ID");
    ids.add(id);
    count(id);
    const name = count(checkedText(title, 256));
    if (!name.trim()) throw new TypeError("Sheet title required");
    const headers = Object.freeze(array(columns, TABLE_LIMITS.columnsPerSheet, 1).map(column => count(checkedText(column, 256))));
    const rawRows = array(rows, TABLE_LIMITS.rowsPerSheet);
    // Check dimensions before traversing potentially oversized data.
    cells += rawRows.length * headers.length;
    if (cells > TABLE_LIMITS.workbookCells) throw new RangeError("Workbook cell limit exceeded");
    const parsedRows = Object.freeze(rawRows.map(row => Object.freeze(array(row, headers.length, headers.length).map(cell => {
      const validated = checkedCell(cell);
      if (typeof validated === "string") count(validated);
      return validated;
    }))));
    const sheet = Object.freeze({ id, title: name, columns: headers, rows: parsedRows });
    validatedSheets.add(sheet);
    return sheet;
  });
  const workbook = Object.freeze({ sheets: Object.freeze(parsed) });
  validatedWorkbooks.add(workbook);
  return workbook;
}

/** A sheet list is local presentation state. Unknown IDs do not silently select another sheet. */
export function adjacentSheet(workbook: DisplayWorkbook, activeId: string, direction: "previous" | "next"): DisplaySheet {
  if (!validatedWorkbooks.has(workbook)) throw new TypeError("Validate display workbook first");
  if (direction !== "previous" && direction !== "next") throw new TypeError("Unsupported direction");
  const index = workbook.sheets.findIndex(sheet => sheet.id === activeId);
  if (index < 0) throw new RangeError("Unknown sheet");
  return workbook.sheets[Math.max(0, Math.min(workbook.sheets.length - 1, index + (direction === "next" ? 1 : -1)))];
}

function boundedInteger(value: unknown, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value >= max) throw new RangeError("Cell position outside sheet");
  return value;
}

function assertSheet(sheet: DisplaySheet): void {
  if (!validatedSheets.has(sheet)) throw new TypeError("Validate display workbook first");
}
function position(sheet: DisplaySheet, point: unknown): Position {
  assertSheet(sheet);
  const { row, column } = record(point, ["row", "column"]);
  return { row: boundedInteger(row, sheet.rows.length), column: boundedInteger(column, sheet.columns.length) };
}

function columnLabel(index: unknown): string {
  let n = boundedInteger(index, TABLE_LIMITS.columnsPerSheet) + 1;
  let result = "";
  while (n > 0) {
    n--;
    result = String.fromCharCode(65 + n % 26) + result;
    n = Math.floor(n / 26);
  }
  return result;
}

export function formatA1(point: Position): string {
  const { row, column } = record(point, ["row", "column"]);
  return columnLabel(column) + String(boundedInteger(row, TABLE_LIMITS.rowsPerSheet) + 1);
}

/** Row numbers in A1 start at 1 and column labels are ASCII letters. No sheet references or formulas. */
export function parseA1(sheet: DisplaySheet, text: string): Position {
  if (typeof text !== "string" || text.length > 12) throw new TypeError("Invalid A1 cell");
  const match = /^([A-Za-z]{1,3})([1-9][0-9]{0,4})$/u.exec(text);
  if (!match) throw new TypeError("Invalid A1 cell");
  const column = [...match[1].toUpperCase()].reduce((sum, ch) => sum * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  return position(sheet, { row: Number(match[2]) - 1, column });
}

export function parseRangeA1(sheet: DisplaySheet, text: string): Selection {
  if (typeof text !== "string" || text.length > 25) throw new TypeError("Invalid range");
  const parts = text.split(":");
  if (parts.length < 1 || parts.length > 2) throw new TypeError("Invalid range");
  return { anchor: parseA1(sheet, parts[0]), focus: parseA1(sheet, parts[1] ?? parts[0]) };
}

export function initialSelection(sheet: DisplaySheet): Selection | null {
  assertSheet(sheet);
  if (sheet.rows.length === 0) return null;
  return { anchor: { row: 0, column: 0 }, focus: { row: 0, column: 0 } };
}

export function selectedRange(sheet: DisplaySheet, selection: Selection): Range {
  const { anchor, focus } = record(selection, ["anchor", "focus"]);
  const a = position(sheet, anchor), b = position(sheet, focus);
  const first = { row: Math.min(a.row, b.row), column: Math.min(a.column, b.column) };
  const last = { row: Math.max(a.row, b.row), column: Math.max(a.column, b.column) };
  const rows = last.row - first.row + 1, columns = last.column - first.column + 1;
  return { first, last, rows, columns, cells: rows * columns };
}

export type Move = "up" | "down" | "left" | "right" | "home" | "end" | "first" | "last";

/** Translate a movement action without binding keyboard or performing I/O. */
export function moveSelection(sheet: DisplaySheet, selection: Selection, direction: Move, extend: boolean): Selection {
  if (typeof extend !== "boolean") throw new TypeError("Expected extend flag");
  const points = record(selection, ["anchor", "focus"]);
  const anchor = position(sheet, points.anchor), focus = position(sheet, points.focus);
  let { row, column } = focus;
  switch (direction) {
    case "up": row--; break;
    case "down": row++; break;
    case "left": column--; break;
    case "right": column++; break;
    case "home": column = 0; break;
    case "end": column = sheet.columns.length - 1; break;
    case "first": row = 0; column = 0; break;
    case "last": row = sheet.rows.length - 1; column = sheet.columns.length - 1; break;
    default: throw new TypeError("Unsupported movement");
  }
  const next = { row: Math.max(0, Math.min(sheet.rows.length - 1, row)), column: Math.max(0, Math.min(sheet.columns.length - 1, column)) };
  return { anchor: extend ? anchor : { ...next }, focus: next };
}

export function selectionSummary(sheet: DisplaySheet, selection: Selection): string {
  const r = selectedRange(sheet, selection);
  const first = formatA1(r.first), last = formatA1(r.last);
  return r.cells === 1 ? "Selected " + first : "Selected " + first + " to " + last + ", " + r.rows + " rows by " + r.columns + " columns (" + r.cells + " cells)";
}

function displayText(value: DisplayCell): string {
  if (value === null) return "";
  return Object.is(value, -0) ? "-0" : String(value);
}

export type AccessibleTable = Readonly<{
  caption: string;
  headers: readonly Readonly<{ column: number; text: string }>[];
  rows: readonly Readonly<{
    index: number;
    cells: readonly Readonly<{ address: string; header: string; text: string; empty: boolean }>[];
  }>[];
}>;

/** Chart data or sheet selection becomes semantics for a renderer; never HTML. */
export function accessibleTable(sheet: DisplaySheet, selection: Selection | null): AccessibleTable {
  assertSheet(sheet);
  if (selection === null && sheet.rows.length !== 0) throw new TypeError("A nonempty sheet requires a selection");
  const range = selection === null ? null : selectedRange(sheet, selection);
  // The renderer controls visible range. Bound construction independently of workbook size.
  if (range && range.cells > TABLE_LIMITS.copyCells) throw new RangeError("Accessible table range too large");
  const firstColumn = range?.first.column ?? 0, lastColumn = range?.last.column ?? (sheet.columns.length - 1);
  const headers = sheet.columns.slice(firstColumn, lastColumn + 1).map((text, index) => {
    const column = firstColumn + index;
    return { column, text: text.trim() ? text : "Column " + columnLabel(column) };
  });
  const rows = range === null ? [] : sheet.rows.slice(range.first.row, range.last.row + 1).map((cells, index) => {
    const row = range.first.row + index;
    return { index: row, cells: headers.map(header => {
      const value = cells[header.column];
      return { address: formatA1({ row, column: header.column }), header: header.text, text: displayText(value), empty: value === null || value === "" };
    }) };
  });
  return { caption: range ? sheet.title + " — " + selectionSummary(sheet, selection!) : sheet.title + " — No rows", headers, rows };
}

export type CopyPreview = Readonly<{
  status: "ready";
  text: string;
  mediaType: "text/tab-separated-values";
  cells: number;
  escapedCells: number;
}> | Readonly<{
  status: "blocked";
  reason: "formula-like-text" | "unsafe-control" | "selection-too-large" | "output-too-large";
  address?: string;
}>;

// Inspect both literal and normalized prefixes. A text cell may look like a formula
// even after whitespace, control/format characters or quotes are stripped by a consumer.
// Reject rather than trusting a consumer-specific apostrophe/CSV quoting rule.
const formulaPrefix = /^[\p{White_Space}\p{Cf}"']*[=+\-@]/u;
const copyControl = /[\p{Cc}\p{Cf}]/u;
const allowedCellDelimiters = /[\t\n\r]/gu;

/** Generate a bounded copy preview only. Never copies to any clipboard or runs a formula. */
export function prepareTsv(sheet: DisplaySheet, selection: Selection): CopyPreview {
  const range = selectedRange(sheet, selection);
  if (range.cells > TABLE_LIMITS.copyCells) return { status: "blocked", reason: "selection-too-large" };
  const output: string[] = [];
  let length = 0, escapedCells = 0;
  for (let row = range.first.row; row <= range.last.row; row++) {
    const fields: string[] = [];
    for (let column = range.first.column; column <= range.last.column; column++) {
      const value = sheet.rows[row][column];
      let text = displayText(value);
      const address = formatA1({ row, column });
      if (typeof value === "string") {
        if (formulaPrefix.test(value) || formulaPrefix.test(value.normalize("NFKC"))) return { status: "blocked", reason: "formula-like-text", address };
        // Format controls and ambiguous control characters are not suitable for a clipboard export.
        // Preserve visible Unicode/RTL text, but block embedded nonprinting controls.
        if (copyControl.test(value.replace(allowedCellDelimiters, ""))) return { status: "blocked", reason: "unsafe-control", address };
        // Represent embedded cell/row delimiters visibly; no parser can split them into extra cells.
        // Escape backslashes, quote delimiters and Unicode line/paragraph separators too.
        // The UI must disclose escapedCells; this is a text preview, not a byte-for-byte workbook export.
        text = value.replaceAll("\\", "\\\\").replaceAll("\t", "\\t").replaceAll("\r", "\\r").replaceAll("\n", "\\n").replaceAll('"', "\\u0022").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
        if (text !== value) escapedCells++;
      }
      length += text.length + (column === range.first.column ? 0 : 1);
      if (length > TABLE_LIMITS.copyCharacters) return { status: "blocked", reason: "output-too-large" };
      fields.push(text);
    }
    output.push(fields.join("\t"));
    if (row !== range.last.row) length++;
    if (length > TABLE_LIMITS.copyCharacters) return { status: "blocked", reason: "output-too-large" };
  }
  return { status: "ready", mediaType: "text/tab-separated-values", text: output.join("\n"), cells: range.cells, escapedCells };
}
