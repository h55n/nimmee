# Bounded table presentation helpers

Issue #15 supports D-130. These are strict TypeScript, data-only helpers. They do not render a table, parse a spreadsheet, access an artifact, compute formulas, read files, move focus, or write the clipboard.

After the authority grants a view of a table, the caller supplies an already-decoded JSON-style display workbook. Keep the original authorization and resource checks outside these helpers. Do not pass workbook parsers, formula objects, objects with code or providers directly.

```ts
import { accessibleTable, parseRangeA1, prepareTsv, validateDisplayWorkbook } from "./presentation.ts";

const workbook = validateDisplayWorkbook({
  sheets: [{
    id: "overview",
    title: "Review data",
    columns: ["Month", "Count"],
    rows: [["June", 20], ["July", 24]],
  }],
});
const sheet = workbook.sheets[0];
const selection = parseRangeA1(sheet, "A1:B2");
const table = accessibleTable(sheet, selection);
const copy = prepareTsv(sheet, selection);
```

The sheet model, selection, A1 address, and TSV result are **local UI values**, not the public wire schema. A1 coordinates start at the first data row; column titles are separate. No external references, absolute references, named ranges, formulas, or unions. Unknown IDs, invalid positions, malformed values, sparse rows and oversize workbooks are rejected. Navigation clamps at sheet boundaries and preserves the anchor when extending a selection. Empty sheets have no selection. Render the returned caption, headers, addresses and data using semantic HTML/native table elements, with text direction appropriate to the user's content.

## Copy safety

Use the returned discriminated result. On `blocked`, do not perform a clipboard effect; show a clear message and the cell address if supplied. On `ready`, show the text preview, selected range and count of escaped cells. Only a separately authorized UI integration may perform the copy after confirming the data scope and current selection.

Cells containing text that resembles a formula, including normalized full-width prefixes and leading whitespace or quotes, are **refused**, not silently altered or evaluated. Nonprinting controls (except tab/newline/carriage-return escape handling) are refused. Typed finite negative numbers are allowed; text "-2" is conservatively refused. A future exact workbook export is separate from this copy helper.

The TSV contains only cell separators between cells and row separators between rows. Embedded tab, newline, carriage return, backslash, double quote, and Unicode line/paragraph separators are represented using visible escape sequences. The UI must disclose transformed cells. Spreadsheet tools differ in import behavior; this preview is not a guarantee of byte-for-byte import parity or universal consumer interpretation. Do not unescape the text before passing it to a spreadsheet consumer. Formula-like display text remains available as literal accessible data, never as executable content.

Limits: 16 sheets, 5,000 rows and 128 columns per sheet, 100,000 cells across the workbook, 4,096 UTF-16 code units per text cell and 1,000,000 across workbook text. The accessible preview and TSV allow up to 50,000 selected cells. TSV output is bounded to 1,000,000 UTF-16 code units and never returns partial data on failure. Validation copies and freezes the source records. Revalidate any persisted or deserialized data; unvalidated/forged objects are not accepted by the helpers.

## Verify

```sh
npm ci --ignore-scripts
npm test
npm run demo
node --test packages/ui/table/presentation.test.ts
```

No runtime dependency, lockfile change or framework decision. Integration into the reviewed UI, actual clipboard behavior, permission checks, chart/table renderer, real sheet viewers and assistive technology verification remain later work.
