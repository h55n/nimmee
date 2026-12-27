import assert from "node:assert/strict";
import test from "node:test";
import {
  TABLE_LIMITS, accessibleTable, adjacentSheet, formatA1, initialSelection, moveSelection, parseA1,
  parseRangeA1, prepareTsv, selectedRange, selectionSummary, validateDisplayWorkbook,
  type DisplayCell,
} from "./presentation.ts";

const rawSheet = (rows: DisplayCell[][] = [[1, "दृश्य", null], [-2.5, "العربية", false], [0, "😀", true]], columns = ["Count", "Label", ""]) =>
  ({ id: "overview", title: "Review table", columns, rows });
const sheet = (rows?: DisplayCell[][], columns?: string[]) => validateDisplayWorkbook({ sheets: [rawSheet(rows, columns)] }).sheets[0];

test("data-only workbook: copies and freezes input; no hidden sheets or implicit empty cells", () => {
  const raw = rawSheet();
  const result = validateDisplayWorkbook({ sheets: [raw] });
  raw.rows[0][0] = 999;
  raw.columns[0] = "Changed";
  assert.equal(result.sheets[0].rows[0][0], 1);
  assert.equal(result.sheets[0].columns[0], "Count");
  assert.ok(Object.isFrozen(result.sheets[0].rows[0]));
  const malformed: unknown[] = [
    null, [], {}, { sheets: [], other: "extra" }, { sheets: [] }, { sheets: [rawSheet(), rawSheet()] },
    { sheets: [{ ...rawSheet(), id: "bad id" }] }, { sheets: [{ ...rawSheet(), title: "" }] },
    { sheets: [{ ...rawSheet(), columns: [] }] }, { sheets: [{ ...rawSheet(), rows: [[1]] }] },
    { sheets: [{ ...rawSheet(), rows: [[1, "x", undefined]] }] }, { sheets: [{ ...rawSheet(), rows: [[1, , 3]] }] },
    { sheets: [{ ...rawSheet(), rows: [[{ formula: "SUM(A1)" }, 2, 3]] }] },
    { sheets: [{ ...rawSheet(), rows: [[Infinity, 2, 3]] }] }, { sheets: [{ ...rawSheet(), rows: [[NaN, 2, 3]] }] },
    { sheets: [{ ...rawSheet(), rows: [[1, "x\u0000", 3]] }] }, { sheets: [{ ...rawSheet(), rows: [[1, "\ud800", 3]] }] },
    { sheets: [{ ...rawSheet(), rows: [[1, "x".repeat(TABLE_LIMITS.cellCharacters + 1), 3]] }] },
  ];
  for (const value of malformed) assert.throws(() => validateDisplayWorkbook(value));
  let getterRead = false;
  const unsafe = { get sheets() { getterRead = true; return [rawSheet()]; } };
  assert.throws(() => validateDisplayWorkbook(unsafe));
  assert.equal(getterRead, false);
});
test("all helpers reject an unvalidated sheet/workbook instead of accepting a forged rectangle", () => {
  const raw = rawSheet();
  assert.throws(() => parseA1(raw, "A1"));
  assert.throws(() => initialSelection(raw));
  assert.throws(() => accessibleTable(raw, null));
  assert.throws(() => adjacentSheet({ sheets: [raw] }, raw.id, "next"));
});
test("bounds apply to total sheet count, row/column count, workbook cells and characters", () => {
  const manySheets = Array.from({ length: TABLE_LIMITS.sheets + 1 }, (_, i) => ({ ...rawSheet(), id: "s" + i }));
  const manyRows = Array.from({ length: TABLE_LIMITS.rowsPerSheet + 1 }, () => [null]);
  const manyColumns = Array.from({ length: TABLE_LIMITS.columnsPerSheet + 1 }, () => "X");
  const manyCells = Array.from({ length: 1001 }, () => Array.from({ length: 100 }, () => null));
  const tooMuchText = Array.from({ length: 300 }, () => ["x".repeat(4096)]);
  for (const value of [
    { sheets: manySheets },
    { sheets: [rawSheet(manyRows, ["X"])] },
    { sheets: [rawSheet([], manyColumns)] },
    { sheets: [rawSheet(manyCells, Array.from({ length: 100 }, () => ""))] },
    { sheets: [rawSheet(tooMuchText, ["X"])] },
  ]) assert.throws(() => validateDisplayWorkbook(value), RangeError);
});
test("sheet navigation clamps at ends; missing ID and empty sheet are explicit", () => {
  const workbook = validateDisplayWorkbook({ sheets: [rawSheet(), { id: "empty", title: "No observations", columns: ["", "Value"], rows: [] }] });
  assert.equal(adjacentSheet(workbook, "overview", "previous").id, "overview");
  assert.equal(adjacentSheet(workbook, "overview", "next").id, "empty");
  assert.equal(adjacentSheet(workbook, "empty", "next").id, "empty");
  assert.equal(adjacentSheet(workbook, "empty", "previous").id, "overview");
  assert.throws(() => adjacentSheet(workbook, "hidden", "next"), RangeError);
  const empty = workbook.sheets[1];
  assert.equal(initialSelection(empty), null);
  assert.throws(() => parseA1(empty, "A1"), RangeError);
  assert.deepEqual(accessibleTable(empty, null), { caption: "No observations — No rows", headers: [{ column: 0, text: "Column A" }, { column: 1, text: "Value" }], rows: [] });
});
test("A1 address round trips all 128 supported columns and rejects formula and cross-sheet syntax", () => {
  const wide = sheet([Array.from({ length: 128 }, () => null)], Array.from({ length: 128 }, () => ""));
  for (let column = 0; column < 128; column++) {
    const point = { row: 0, column };
    assert.deepEqual(parseA1(wide, formatA1(point).toLowerCase()), point);
  }
  assert.equal(formatA1({ row: 0, column: 25 }), "Z1");
  assert.equal(formatA1({ row: 0, column: 26 }), "AA1");
  assert.equal(formatA1({ row: 4999, column: 127 }), "DX5000");
  for (const invalid of ["", "A0", "A01", "A-1", "A 1", "A1 ", "A1.2", "$A$1", "Sheet!A1", "=A1", "A1:B2", "Ａ１", "DY1", "A2", "ZZZZ999999999"]) assert.throws(() => parseA1(wide, invalid));
  assert.throws(() => formatA1({ row: 0.25, column: 0 }));
  assert.throws(() => formatA1({ row: 0, column: 128 }));
});
test("selection retains direction, normalizes only the range, and moves/clamps with and without extension", () => {
  const s = sheet(), reverse = parseRangeA1(s, "C3:A1");
  assert.deepEqual(reverse, { anchor: { row: 2, column: 2 }, focus: { row: 0, column: 0 } });
  assert.deepEqual(selectedRange(s, reverse), { first: { row: 0, column: 0 }, last: { row: 2, column: 2 }, rows: 3, columns: 3, cells: 9 });
  assert.equal(selectionSummary(s, reverse), "Selected A1 to C3, 3 rows by 3 columns (9 cells)");
  assert.equal(selectionSummary(s, parseRangeA1(s, "B2")), "Selected B2");
  const initial = initialSelection(s)!;
  assert.deepEqual(moveSelection(s, initial, "left", false), initial);
  assert.deepEqual(moveSelection(s, initial, "up", false), initial);
  assert.deepEqual(moveSelection(s, initial, "last", true), parseRangeA1(s, "A1:C3"));
  assert.deepEqual(moveSelection(s, reverse, "down", true), parseRangeA1(s, "C3:A2"));
  assert.deepEqual(moveSelection(s, reverse, "end", false), parseRangeA1(s, "C1"));
  assert.deepEqual(moveSelection(s, reverse, "home", false), parseRangeA1(s, "A1"));
  assert.deepEqual(moveSelection(s, reverse, "first", true), reverse);
  assert.deepEqual(moveSelection(s, reverse, "right", false), parseRangeA1(s, "B1"));
  assert.throws(() => parseRangeA1(s, "A1:B2:C3"));
  assert.throws(() => selectedRange(s, { anchor: { row: -1, column: 0 }, focus: { row: 0, column: 0 } }));
});
test("accessible rows preserve original display values, addresses, column headers and empty cells", () => {
  const s = sheet();
  const result = accessibleTable(s, parseRangeA1(s, "B2:C3"));
  assert.equal(result.caption, "Review table — Selected B2 to C3, 2 rows by 2 columns (4 cells)");
  assert.deepEqual(result.headers, [{ column: 1, text: "Label" }, { column: 2, text: "Column C" }]);
  assert.deepEqual(result.rows[0], { index: 1, cells: [
    { address: "B2", header: "Label", text: "العربية", empty: false },
    { address: "C2", header: "Column C", text: "false", empty: false },
  ] });
  assert.equal(result.rows[1].cells[0].text, "😀");
  const all = accessibleTable(s, parseRangeA1(s, "A1:C3"));
  assert.equal(all.rows[0].cells[2].empty, true);
  assert.equal(all.rows[2].cells[0].empty, false);
  assert.throws(() => accessibleTable(s, null));
});
test("safe TSV preserves numbers, booleans, blank cells and visible Unicode, returns escaped count", () => {
  const s = sheet();
  assert.deepEqual(prepareTsv(s, parseRangeA1(s, "C3:A1")), {
    status: "ready", mediaType: "text/tab-separated-values", cells: 9, escapedCells: 0, text: "1\tदृश्य\t\n-2.5\tالعربية\tfalse\n0\t😀\ttrue",
  });
  const delimited = sheet([['Line\t1\r\nLine 2', '\\t"quoted"\u2028end', -0]], ["A", "B", "C"]);
  assert.deepEqual(prepareTsv(delimited, parseRangeA1(delimited, "A1:C1")), {
    status: "ready", mediaType: "text/tab-separated-values", cells: 3, escapedCells: 2,
    text: "Line\\t1\\r\\nLine 2\t\\\\t\\u0022quoted\\u0022\\u2028end\t-0",
  });
});
test("untrusted formula-looking strings and nonprinting controls are refused with no partial payload", () => {
  const cases = ["=SUM(A1)", "+1", "-2", "@m", " \t=SUM(A1)", "\n'@cmd", '"=1"', "＝1", "\ufeff=1", "\u2066@1", "－2", "  ＋7"];
  for (const value of cases) {
    const s = sheet([["safe", value]], ["A", "B"]);
    assert.deepEqual(prepareTsv(s, parseRangeA1(s, "A1:B1")), { status: "blocked", reason: "formula-like-text", address: "B1" }, value);
  }
  for (const value of ["a\u202eb", "a\u0085b", "a\u200db"]) {
    const s = sheet([[value]], ["A"]);
    assert.deepEqual(prepareTsv(s, parseRangeA1(s, "A1")), { status: "blocked", reason: "unsafe-control", address: "A1" });
  }
  // The same untrusted text may be presented as literal accessible cell data.
  const literal = sheet([["=SUM(A1)"]], ["Data"]);
  assert.equal(accessibleTable(literal, parseRangeA1(literal, "A1")).rows[0].cells[0].text, "=SUM(A1)");
});
test("copy size and text expansion caps block without returning a partial preview", () => {
  const broad = sheet(Array.from({ length: 501 }, () => Array.from({ length: 100 }, () => null)), Array.from({ length: 100 }, () => ""));
  const range = { anchor: { row: 0, column: 0 }, focus: { row: 500, column: 99 } };
  assert.deepEqual(prepareTsv(broad, range), { status: "blocked", reason: "selection-too-large" });
  assert.throws(() => accessibleTable(broad, range), RangeError);
  const text = sheet(Array.from({ length: 200 }, () => ["\\".repeat(3000)]), ["Text"]);
  assert.deepEqual(prepareTsv(text, parseRangeA1(text, "A1:A200")), { status: "blocked", reason: "output-too-large" });
});
