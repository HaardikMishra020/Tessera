import ExcelJS from 'exceljs';
import Papa from 'papaparse';

export type TabularKind = 'csv' | 'xlsx';

export interface TabularOptions {
  kind: TabularKind;
  /** Rows above the header row to ignore. */
  skipRows?: number;
  /** XLSX only: sheet name or 1-based index; defaults to the first sheet. */
  sheet?: string | number;
}

export interface TabularRow {
  /** 1-based position in the file after skipped rows, for messages. */
  line: number;
  cells: Record<string, string>;
}

export interface TabularResult {
  columns: string[];
  rows: TabularRow[];
}

export function tabularKindOf(filename: string, contentType?: string): TabularKind | null {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) return 'csv';
  if (lower.endsWith('.xlsx') || lower.endsWith('.xlsm')) return 'xlsx';
  if (contentType?.includes('csv') || contentType === 'text/plain') return 'csv';
  if (contentType?.includes('spreadsheetml')) return 'xlsx';
  return null;
}

/** Header cells are trimmed; duplicates and blanks get positional names so no column is lost. */
function headerNames(raw: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return raw.map((h, i) => {
    let name = h.trim() || `column_${i + 1}`;
    const n = seen.get(name) ?? 0;
    seen.set(name, n + 1);
    if (n > 0) name = `${name}_${n + 1}`;
    return name;
  });
}

function toRows(matrix: string[][], skipRows: number): TabularResult {
  const body = matrix.slice(skipRows);
  const header = body[0];
  if (!header) return { columns: [], rows: [] };
  const columns = headerNames(header);
  const rows: TabularRow[] = [];
  body.slice(1).forEach((cells, i) => {
    if (cells.every((c) => c.trim() === '')) return;
    const record: Record<string, string> = {};
    columns.forEach((c, j) => {
      record[c] = cells[j] ?? '';
    });
    rows.push({ line: skipRows + i + 2, cells: record });
  });
  return { columns, rows };
}

/** The delimiter is whichever candidate appears most on the header line; papaparse guesses from line one, which may be a title. */
function sniffDelimiter(text: string, skipRows: number): string {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  const header = lines[skipRows] ?? lines[0] ?? '';
  let best = ',';
  let bestCount = -1;
  for (const c of [',', ';', '\t', '|']) {
    const count = header.split(c).length - 1;
    if (count > bestCount) {
      best = c;
      bestCount = count;
    }
  }
  return best;
}

function parseCsv(bytes: Uint8Array, skipRows: number): string[][] {
  const text = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
  const result = Papa.parse<string[]>(text, {
    skipEmptyLines: 'greedy',
    delimiter: sniffDelimiter(text, skipRows),
  });
  const fatal = (e: Papa.ParseError): boolean =>
    e.type !== 'FieldMismatch' && e.type !== 'Delimiter';
  if (result.errors.some(fatal)) {
    const first = result.errors.find(fatal);
    throw new Error(`CSV parse error at row ${first?.row ?? '?'}: ${first?.message ?? 'unknown'}`);
  }
  return result.data.map((r) => r.map((c) => (c ?? '').toString()));
}

function cellToString(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    if ('richText' in value) return value.richText.map((r) => r.text).join('');
    if ('result' in value) return cellToString(value.result as ExcelJS.CellValue);
    if ('text' in value) return String(value.text);
    if ('error' in value) return '';
    return JSON.stringify(value);
  }
  return String(value);
}

async function parseXlsx(
  bytes: Uint8Array,
  sheet: string | number | undefined,
): Promise<string[][]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  );
  const worksheet =
    sheet === undefined
      ? workbook.worksheets[0]
      : typeof sheet === 'number'
        ? workbook.getWorksheet(sheet)
        : workbook.getWorksheet(sheet);
  if (!worksheet) throw new Error(`worksheet ${String(sheet ?? 1)} not found`);
  const matrix: string[][] = [];
  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const cells: string[] = [];
    const values = row.values as ExcelJS.CellValue[];
    for (let i = 1; i < Math.max(values.length, worksheet.columnCount + 1); i += 1)
      cells.push(cellToString(values[i]));
    matrix[rowNumber - 1] = cells;
  });
  return matrix.map((r) => r ?? []);
}

/** Parse a CSV or XLSX file into header names and string cells; type conversion is the parser's job. */
export async function parseTabular(
  bytes: Uint8Array,
  options: TabularOptions,
): Promise<TabularResult> {
  const matrix =
    options.kind === 'csv'
      ? parseCsv(bytes, options.skipRows ?? 0)
      : await parseXlsx(bytes, options.sheet);
  return toRows(matrix, options.skipRows ?? 0);
}
