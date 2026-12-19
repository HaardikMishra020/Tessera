# Spec 08: Tabular reader that finds the table

Status: Approved
Owner: Product owner
Approved on: 2026-12-19
Architecture sections: ingestion (connectors, raw records, runs), file uploads, admin console

## 1. Goal

Today an uploaded spreadsheet must already be tidy. The table has to be on the first sheet, its headers on row 1, and nothing may follow it. A title block, a cover sheet, a totals block, a header repeated on every page, a file saved in Windows-1252, or an old `.xls` export either fails the upload or turns into junk raw records. Two genuinely identical rows are merged into one without a word.

When this spec is done, the reader opens the file by what it is and picks the sheet that holds the table. It finds the header row and the end of the table by itself, and tells the administrator, row by row, what it left out and why. The administrator sees a preview before anything is stored, can correct the sheet, the header row and the end row, and the platform remembers that choice for the next upload of the same layout. Every row of the table becomes a raw record, identical rows included.

The reader stays generic. It knows the shapes of tables, not the meaning of any column. Meaning stays in the tenant's mapping (Spec 01, R1.22).

The design borrows proven ideas from a single-domain bank statement importer (tally-web, reviewed 2026-12-19): sniffing the format, searching for the header, detecting where the table ends, listing left-out rows with reasons, and reading date cells by their parts. It leaves that importer's domain rules (columns named by banking words, balance checks) out of core.

## 2. Gate

On a fresh demo seed, a tenant administrator:

1. Opens Uploads for an entity type and chooses `messy-workbook.xlsx` (section 7). The workbook has:
   - a cover sheet with only notes;
   - a data sheet with four title rows above a header row;
   - a header cell merged across two columns;
   - a header repeated halfway down;
   - single blank rows inside the table;
   - two identical rows;
   - a totals block after two blank rows;
   - a note at the bottom.
2. Without uploading, sees a preview that:
   - chose the data sheet and header row 5 and named the columns, the merged header filling both;
   - shows the first rows of the table;
   - lists the left-out rows: the title rows "above the header", the repeated header "the column headings again", and the totals block and the note "after the end of the table".
3. Changes the end row to cut the last data row, then puts it back, and sees the preview follow.
4. Uploads. The run reports every table row as a raw record, the two identical rows as two, and no raw record from the title rows, the repeated header, the totals block or the note.
5. Uploads the same file again. The run stores 0 new raw records and shows the reading options it reused.
6. Uploads `messy-workbook-1252.csv` (the same table saved as Windows-1252 CSV with `Café` in a cell). The preview says it was read as Windows-1252, and the record shows `Café`.

Evidence: `pnpm gate:08` passes and writes screenshots of steps 2, 4 and 6 to `docs/specs/evidence/08/`.

## 3. Scope

In scope:

- Opening CSV, TSV, text and XLSX files (and XLS, subject to open question 1) by their content, with a fallback text encoding and plain-language errors.
- Choosing the sheet, finding the header row (one to three rows deep), and finding where the table ends, for file uploads.
- A list of left-out rows with reasons, kept in the run's metadata.
- Cell text rules for Excel dates, merged cells, formulas, errors and cells outside the table.
- Keeping identical rows as separate raw records without breaking re-upload deduplication.
- An inspect route that reads a file without storing it, reading options on the upload route, and reading options remembered per upload source.
- A preview step in the console upload screen.

Out of scope (and where it is covered instead):

- A deterministic table reader for text PDFs (lines by position, columns from heading positions, wrapped cells rejoined). Proposed as its own spec; see open question 5. PDFs keep the AI extraction path (Spec 03).
- Applying the detection to the Google Sheets connector, which keeps its configured `headerRow` (open question 4).
- Domain checks such as running balances or a statement's own totals. These belong in a customer module, through a parser or an event handler, never in the core reader.
- Several tables from one sheet into several entity types. One upload reads one table.
- Scanned spreadsheets or images.

## 4. Requirements

### 4.1 Opening files

- R8.1 The reader shall decide a file's kind from its first bytes:
  - a ZIP signature means XLSX;
  - an OLE compound signature means XLS, or an encrypted workbook (R8.5);
  - `%PDF` means PDF, which the upload route refuses with a message pointing to the PDF source type;
  - anything else is delimited text.

  The file name and content type are used only when the bytes are ambiguous.

- R8.2 When a text file is not valid UTF-8, the reader shall decode it as Windows-1252 and say so in the result (`encoding`). A UTF-8 byte-order mark shall be removed.
- R8.3 For delimited text, the delimiter shall be chosen from `,` `;` tab `|` by how consistently it splits the rows near the header, not only line one.
- R8.4 The reader shall open `.xls` workbooks, including HTML and XML spreadsheets that some systems save with an `.xls` name (subject to open question 1).
- R8.5 If a workbook is password-protected, then the upload shall be refused with "This file is protected by a password. Save a copy without the password and upload that." The reader shall not ask for or handle the password.
- R8.6 If a file has more than 100,000 data rows or more than 256 columns in the chosen table, then the upload shall be refused with a message giving the limit and the file's size. The 25 MB byte limit stays.
- R8.7 Every reading failure shall reach the administrator as one plain sentence that says what to do. A library's error text shall never be shown on its own.

### 4.2 Cell text

- R8.8 Cells shall be read as text, as now. Type conversion stays with the mapping and the field types.
- R8.9 An Excel date cell shall be read from its date parts: `YYYY-MM-DD` when it has no time, and `YYYY-MM-DDTHH:mm:ss` when it does, with no time-zone suffix. Its display format, which may put the month first, shall not be used.
- R8.10 A number cell shall be read as the shortest text that gives back the stored value. Display formats such as percent or thousands separators shall not be applied.
- R8.11 A formula cell shall be read as its saved result. A cell holding an error (`#DIV/0!`, `#REF!` …) shall be read as empty and counted in the result's warnings with its row and column.
- R8.12 A merged cell in the header rows shall give its text to every column it covers. A merged cell in the table body shall keep its value in its first cell only, as Excel's own CSV export does.
- R8.13 Rich text shall be read as its plain text, and a hyperlink as its display text.

### 4.3 Finding the table

- R8.14 When no sheet is given, the reader shall score every sheet by R8.15 and choose the one with the best header score. A tie goes to the earlier sheet.
- R8.15 When no header row is given, the reader shall choose the header row from the first 50 non-blank rows of the sheet, using shape signals only. It shall prefer a row that:
  - has at least two filled cells;
  - is mostly text rather than numbers or dates;
  - has distinct values;
  - is followed by rows that fill the same columns.

  A tie goes to the earlier row. The choice shall carry a confidence between 0 and 1 and `detected: true`. No word lists shall be used.

- R8.16 The header may be one to three rows deep. A deeper header's column names shall be its rows' texts joined with a space per column, empty parts skipped.
- R8.17 Header names shall be trimmed. A blank one shall become `column_<n>` and a repeated one `<name>_<k>`, as now.
- R8.18 The table shall start on the row after the header and end at the first of these:
  - the given end row;
  - the last filled row of the sheet;
  - the first row after a gap of two or more blank rows whose shape does not fit the table. A row fits when it fills at least half of the header's columns and is not a header row with other text.

  Single blank rows inside the table shall be skipped, as now.

- R8.19 A row inside the table whose cells repeat the header (at least 80 % of filled header cells equal, case and spacing ignored) shall be left out and the table shall go on.
- R8.20 Each left-out row shall be reported with its row number, its first 120 characters of text and a reason code:
  - `above_header`
  - `repeated_header`
  - `after_table`
  - `after_end_row`
  - `outside_header_rows`

  At most 200 rows shall be listed, and the total shall always be counted. Blank rows shall not be listed.

- R8.21 Cells to the right of the last header column shall not be read. Their count shall be reported once as a warning, not dropped silently.
- R8.22 While the detection confidence is below 0.5, the result shall say `detected: false`. The console shall then ask the administrator to confirm the layout before uploading (R8.31).

### 4.4 Identical rows

- R8.23 Each table row shall become one raw record, identical rows included.
- R8.24 The content hash of a raw record from an upload shall be:
  - for the first occurrence of a payload within the file, the hash of the payload, unchanged from today;
  - for the n-th occurrence (n ≥ 2), the hash of the payload together with n.

  Re-uploading the same file, or an earlier file with the same rows, therefore stores nothing new. A later file that repeats a row once matches the first occurrence.

- R8.25 The run's metadata shall count identical rows within the file separately from rows already stored by earlier uploads.

### 4.5 Routes and remembered options

- R8.26 `POST /entity-types/:key/uploads/inspect` (multipart `file`, optional reading options) shall read the file and return without storing anything:
  - its kind and encoding;
  - each sheet with its name, row count and header score;
  - the chosen layout;
  - the column names;
  - the first 20 table rows;
  - the left-out rows and warnings.

  It shall require `records.upload`, the permission uploading already checks.

- R8.27 `POST /entity-types/:key/uploads` shall accept optional reading options `sheet` (name or 1-based index), `headerRow`, `headerRows` and `endRow`. Invalid values shall be refused with field-level validation errors.
- R8.28 When an upload gives no reading options, the reader shall use the upload source's remembered options, but only if the file's header text at the remembered place equals the remembered header. Otherwise it shall detect the layout.
- R8.29 When an upload with reading options the administrator chose succeeds, the options and the header text shall be stored on the upload source in the same transaction, with an audit row.
- R8.30 The run's metadata shall record:
  - the sheet name;
  - the reading options used and whether they were given, remembered or detected;
  - the detection confidence;
  - the encoding;
  - the left-out rows (R8.20);
  - the warnings.

  The upload response and the run view shall show their counts.

### 4.6 Console

- R8.31 The upload screen shall read the chosen file through the inspect route and show a preview before uploading. The preview shall have:
  - a sheet picker;
  - the header row and depth;
  - the end row;
  - a grid of the first rows with the header marked;
  - the left-out rows with their reasons in words.

  Changing an option shall refresh the preview. While `detected` is false, the upload button shall ask the administrator to confirm the layout first.

- R8.32 The file picker shall accept `.csv`, `.tsv`, `.txt`, `.xlsx` and `.xls` (the last subject to open question 1).
- R8.33 The run view shall show the reading options, the encoding, the identical-row count and the left-out rows of an upload run.

## 5. Design

### 5.1 Packages and files

- `packages/connector-sdk/src/tabular/` replaces `tabular.ts`. `index.ts` re-exports the same public names, so the Google Sheets connector and the demo seed keep compiling unchanged.
  - `open.ts`: R8.1 to R8.7 and the cell rules (R8.8 to R8.13). It produces an `OpenedWorkbook`.
  - `detect.ts`: pure functions for R8.14 to R8.22, with no I/O.
  - `read.ts`: `readTable`, plus the old `parseTabular` kept for callers that pass `skipRows`.
- `packages/connector-sdk/src/raw.ts`: `occurrenceHashes(payloads)` for R8.24.
- `apps/api/src/uploads/`:
  - `uploads.controller.ts` gains the inspect route and the reading options;
  - `uploads.service.ts` uses `openTabular`, `detectTable` and `readTable`, the remembered options and `occurrenceHashes`;
  - a Zod schema for the reading options goes in `packages/schemas` (`uploadReadingOptionsSchema`).
- `packages/db/src/repositories/ingestion.ts`: read and write the upload source's `config.reading`. There's no migration: `data_sources.config` is already JSONB and tenant-scoped.
- `apps/web/components/admin/upload-form.tsx` becomes a two-step form (choose a file, preview, upload) with the helpers in `apps/web/lib/admin/upload-reading.ts`. The run view lives in `apps/web/app/admin/uploads/[key]/page.tsx`.

### 5.2 Key interfaces

```ts
export type TabularKind = 'csv' | 'xlsx' | 'xls';

export interface SheetGrid {
  name: string;
  /** 1-based. */
  index: number;
  /** Row-major text cells; rows[i] is sheet row i + 1. */
  rows: string[][];
}

export interface OpenedWorkbook {
  kind: TabularKind;
  /** Set for text files: how the bytes were decoded. */
  encoding: 'utf-8' | 'windows-1252' | null;
  sheets: SheetGrid[];
  warnings: ReadingWarning[];
}

export interface ReadingOptions {
  sheet?: string | number;
  /** 1-based sheet row of the first header row. */
  headerRow?: number;
  headerRows?: 1 | 2 | 3;
  /** 1-based sheet row of the last table row. */
  endRow?: number;
}

export interface TableLayout {
  sheet: { name: string; index: number };
  headerRow: number;
  headerRows: 1 | 2 | 3;
  firstRow: number;
  lastRow: number;
  columns: string[];
  confidence: number;
  detected: boolean;
}

export type LeftOutReason =
  'above_header' | 'repeated_header' | 'after_table' | 'after_end_row' | 'outside_header_rows';

export interface LeftOutRow {
  row: number;
  text: string;
  why: LeftOutReason;
}

export type ReadingWarning =
  | { code: 'cell_error'; row: number; column: number }
  | { code: 'cells_outside_columns'; count: number }
  | { code: 'decoded_as_windows_1252' };

export interface TableRead {
  layout: TableLayout;
  /** `line` is the sheet row number the person sees in Excel. */
  rows: TabularRow[];
  leftOut: LeftOutRow[];
  leftOutCount: number;
  warnings: ReadingWarning[];
}

export async function openTabular(
  bytes: Uint8Array,
  hint?: { filename?: string; contentType?: string },
): Promise<OpenedWorkbook>;
export function detectTable(book: OpenedWorkbook, options?: ReadingOptions): TableLayout;
export function readTable(book: OpenedWorkbook, layout: TableLayout): TableRead;
export function occurrenceHashes(payloads: readonly Record<string, string>[]): string[];
```

Header score (agent-added design note). For a candidate row `r` with `f` filled cells, look at the next ten non-blank rows and compute:

- `text = share of r's filled cells that are not numbers or dates`;
- `distinct = distinct filled values / f`;
- `fit = share of those rows filling at least half of r's filled columns`;
- `typed = share of r's columns that hold a number or date in at least one of those rows`, floored at 0.3.

Then `score = text × distinct × fit × typed`. A row with `f < 2` scores 0. The confidence is the best score. A deeper header (R8.16) is tried when the row under the best candidate also scores well on `text` and `distinct` and the row after it fits the table. All thresholds live in one exported `DETECTION` constant, so tests and later tuning have one place to change.

### 5.3 Routes

| Method and path                                  | Permission       | Body                      | Response                                                                               |
| ------------------------------------------------ | ---------------- | ------------------------- | -------------------------------------------------------------------------------------- |
| `POST /api/v1/entity-types/:key/uploads/inspect` | `records.upload` | multipart `file`, options | `{ kind, encoding, sheets, layout, columns, sample, leftOut, leftOutCount, warnings }` |
| `POST /api/v1/entity-types/:key/uploads`         | `records.upload` | multipart `file`, options | as now, plus `reading`, `identicalRows`, `leftOutCount`                                |

Reading options travel as multipart text fields and are validated by `uploadReadingOptionsSchema`. A valid example: `{ "sheet": "Data", "headerRow": 5, "headerRows": 2, "endRow": 240 }`.

### 5.4 Compatibility

- Raw records already stored are untouched. Following R8.24, a file uploaded before this spec deduplicates against them, except rows holding Excel date cells: their text changes from `2026-03-04T00:00:00.000Z` to `2026-03-04` (R8.9). Re-uploading such a file stores those rows again, and their typed records merge by natural key, so no typed record is duplicated. The run says how many rows were new.
- T8.1 checks that `parse_date` reads both `YYYY-MM-DD` and `YYYY-MM-DDTHH:mm:ss`, and that the demo seed and the civil engineering example (`docs/examples/civil-engineering/`) still produce the same typed records.
- `parseTabular(bytes, { kind, skipRows })` keeps its behaviour for the Google Sheets connector and the demo seed.

## 6. Tasks

- [ ] T8.1 Opening files and cell text (R8.1 to R8.3, R8.5 to R8.13). Split `tabular.ts` into `open.ts`, `detect.ts` and `read.ts`; content sniffing; Windows-1252 fallback; consistent delimiter choice; password and limit messages; date, number, error, merge and rich-text rules; `parse_date` compatibility. Tests: unit tests with workbooks built in the test by ExcelJS (dates with and without time, a month-first display format, a percent cell, a formula, an error cell, merged header and body cells), a Windows-1252 CSV, a semicolon CSV with a title line, an encrypted-workbook fixture (a small committed file), a PDF and an over-limit file; the existing `tabular.test.ts` still passes.
- [ ] T8.2 Finding the table (R8.14 to R8.22). `detectTable` and `readTable` with the `DETECTION` constants. Tests: pure tests on grids covering
  - title rows above the header;
  - a cover sheet before the data sheet;
  - a two-row header;
  - a repeated header mid-table;
  - single blank rows;
  - a totals block after two blank rows;
  - a trailing note;
  - two tables on one sheet;
  - cells right of the header;
  - an `endRow`;
  - a sheet with no clear header (`detected: false`);
  - a 100,001-row grid refused.
- [ ] T8.3 Identical rows (R8.23 to R8.25). `occurrenceHashes`; the upload service uses it; run metadata counts. Tests:
  - unit tests for the hash rule;
  - API integration: two identical rows give two raw records, re-upload stores 0, a file uploaded with the old hashing deduplicates, and a later file repeating one row stores nothing new;
  - a cross-tenant isolation test that the same file in two tenants stores rows in both.
- [ ] T8.4 Routes and remembered options (R8.26 to R8.30). `PermissionRegistry.require(ctx, 'records.upload')` on the inspect route; reading options on upload; `uploadReadingOptionsSchema`; remembered options on the upload source with an audit row; run metadata. Tests: API integration for inspect (nothing stored, 403 without `records.upload`, other tenant's key 404), options validation errors, remembered options reused only when the header matches, and an audit row written in the upload's transaction.
- [ ] T8.5 Console preview (R8.31 to R8.33). Two-step upload form, preview grid, pickers, left-out list in words, confirm step when not detected; run view additions. Tests: web helper unit tests for option handling and reason wording; `e2e/upload-reading.spec.ts`.
- [ ] T8.6 `.xls` and HTML or XML spreadsheets (R8.4, R8.32 for `.xls`). Blocked on open question 1. Tests: an `.xls` fixture and an HTML-as-`.xls` fixture give the same table as their `.xlsx` twin.
- [ ] T8.7 Documents. Update `docs/examples/civil-engineering/README.md`: the upload step shows the preview, two identical rows are two raw records and merge into one typed record, the title rows can stay in the data sheet, and the counts change. Update `docs/ARCHITECTURE.md` (ingestion, file uploads) and `docs/GLOSSARY.md` (reading options, left-out row).
- [ ] T8.8 Gate. `e2e/gate-08.spec.ts` with its runner `e2e/gate-08.run.ts` and the script `pnpm gate:08`, the fixtures of section 7, and the evidence screenshots.

T8.1 and T8.3 can run in parallel. T8.2 follows T8.1, T8.4 follows T8.2 and T8.3, T8.5 follows T8.4, and T8.6 can follow T8.1 once unblocked.

## 7. Test plan

Gate scenario: section 2, run by `pnpm gate:08` on a fresh demo seed against an entity type the gate creates through the API. It has a text natural key, a date, a decimal and a category.

Fixtures, written by the gate's global setup with ExcelJS so no binary is committed except the encrypted workbook of T8.1:

- `messy-workbook.xlsx`:
  - sheet "Cover": three note rows;
  - sheet "Data": four title rows; a two-row header with one cell merged across two columns; 40 data rows with two single blank rows; a repeated header after row 20; two identical rows; two blank rows; a three-row totals block; a blank row; a one-cell note.
- `messy-workbook-1252.csv`: the "Data" table, header on row 1, encoded as Windows-1252, with `Café` in one cell and `;` as delimiter.

Expected results:

| Check          | Expected                                                      |
| -------------- | ------------------------------------------------------------- |
| Preview layout | sheet "Data", header row 5, two header rows, confidence ≥ 0.5 |
| Left-out rows  | 4 `above_header`, 1 `repeated_header`, 4 `after_table`        |
| First upload   | 40 raw records                                                |
| Second upload  | 0 new raw records, reading options "remembered"               |
| CSV upload     | encoding `windows-1252`, `Café` in the record                 |

Unit and integration fixtures: section 6, per task.

## 8. Open questions

- [x] 1. `.xls` support needs a reader. SheetJS reads `.xls` and the HTML or XML variants, but its current releases are published only on its own CDN, not npm, so the tarball would be vendored (`vendor/xlsx-<version>.tgz`, Apache-2.0) and checked by hash. Proposed: an ADR 0012 accepting the vendored tarball for `.xls` only, with ExcelJS staying for `.xlsx`. The alternative is to drop R8.4 and ask for `.xlsx`. (Product owner, before T8.6) Answered 2026-12-19: approved as proposed; ADR 0012 is written before T8.6 starts.
- [x] 2. When detection is unsure (`detected: false`), should the API refuse an upload without explicit reading options, or upload with its best guess and record `detected: false`? Proposed: the API uploads with the best guess, and the console asks for confirmation (R8.22, R8.31). (Product owner, before T8.4) Answered 2026-12-19: approved as proposed.
- [x] 3. Left-out rows are kept only in the run's metadata (first 200) and in the stored original file, not as raw records. Proposed: yes, because raw records feed the parser, and the file stays available through lineage. (Product owner, before T8.2) Answered 2026-12-19: approved as proposed.
- [x] 4. Should the Google Sheets connector gain `headerRow: "auto"` with the same detection and end-of-table rules? Proposed: a follow-up after this spec, so existing sources don't change behaviour. (Product owner) Answered 2026-12-19: approved as proposed; not part of this spec.
- [x] 5. A deterministic table reader for text PDFs, tried before AI extraction: lines grouped by position, columns from heading positions, wrapped cells rejoined, rotated pages, locked and scanned PDFs recognised. Proposed as its own spec after this one (Spec 09 went to configuration forms and import on 2026-12-19), reusing `detectTable` on the rows it produces. (Product owner) Answered 2026-12-19: approved as proposed; not part of this spec.

## 9. Change log

| Date       | Change                                                                                     | By            |
| ---------- | ------------------------------------------------------------------------------------------ | ------------- |
| 2026-12-19 | Created from the review of the upload reader against a bank statement importer (tally-web) | Agent         |
| 2026-12-19 | Approved by the product owner with the proposed answers to open questions 1 to 5           | Product owner |
