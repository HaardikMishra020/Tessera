import {
  DEFAULT_STREAM,
  fetchedRecord,
  parseTabular,
  type ConnectorDefinition,
  type ConnectorStream,
  type ConnectorTestResult,
  type FetchPage,
  type TabularResult,
} from '@tessera/connector-sdk';
import { z } from 'zod';
import { DEFAULT_GID, exportUrl, isSpreadsheetLink, parseSpreadsheetLink } from './link';

/** Configuration of one Google Sheets source: a link shared with anyone who has it (R2.12). */
export const googleSheetsConfigSchema = z.object({
  url: z
    .string()
    .refine(isSpreadsheetLink, {
      message: 'must be a https://docs.google.com/spreadsheets/d/<id>/... link',
    })
    .describe('Link to the spreadsheet, shared with anyone who has the link'),
  gid: z
    .string()
    .regex(/^\d+$/, 'must be a numeric tab id')
    .optional()
    .describe('Tab id; defaults to the #gid= in the link, then to the first tab'),
  headerRow: z
    .number()
    .int()
    .min(1)
    .default(1)
    .describe('1-based row holding the column names; rows above it are ignored'),
  idColumn: z
    .string()
    .min(1)
    .optional()
    .describe('Column whose value identifies a row across refreshes'),
});

export type GoogleSheetsConfig = z.output<typeof googleSheetsConfigSchema>;
export type GoogleSheetsConfigInput = z.input<typeof googleSheetsConfigSchema>;

export type FetchImpl = typeof globalThis.fetch;

export interface GoogleSheetsConnectorOptions {
  /** Injected in tests; defaults to the global fetch. */
  fetchImpl?: FetchImpl;
  /** Rows per yielded page. */
  pageSize?: number;
  /** Milliseconds before a request is abandoned. */
  timeoutMs?: number;
}

export const GOOGLE_SHEETS_CONNECTOR_KEY = 'google_sheets';
export const GOOGLE_SHEETS_PAGE_SIZE = 1000;
const DEFAULT_TIMEOUT_MS = 15_000;

/** Why a sheet could not be read; the test message and the fetch error are built from it. */
export type SheetDownloadFailure =
  | { kind: 'not_shared'; status: number }
  | { kind: 'not_found'; status: number }
  | { kind: 'http_error'; status: number }
  | { kind: 'network'; message: string };

export type SheetDownload =
  { ok: true; bytes: Uint8Array } | ({ ok: false } & SheetDownloadFailure);

export class GoogleSheetsConnectorError extends Error {
  constructor(
    readonly failure: SheetDownloadFailure,
    message: string,
  ) {
    super(message);
    this.name = 'GoogleSheetsConnectorError';
  }
}

/** The tab a configuration points at: the explicit gid, else the one in the link, else the first tab. */
export function resolveGid(config: Pick<GoogleSheetsConfig, 'url' | 'gid'>): string {
  return config.gid ?? parseSpreadsheetLink(config.url)?.gid ?? DEFAULT_GID;
}

export function resolveExportUrl(config: Pick<GoogleSheetsConfig, 'url' | 'gid'>): string {
  const link = parseSpreadsheetLink(config.url);
  if (!link) throw new Error('not a Google Sheets link');
  return exportUrl(link.spreadsheetId, resolveGid(config));
}

function looksLikeHtml(bytes: Uint8Array): boolean {
  const head = new TextDecoder('utf-8')
    .decode(bytes.subarray(0, 512))
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();
  return head.startsWith('<!doctype html') || head.startsWith('<html');
}

function failureMessage(failure: SheetDownloadFailure): string {
  switch (failure.kind) {
    case 'not_shared':
      return `The sheet is not shared with anyone who has the link (HTTP ${failure.status}); in Google Sheets choose Share, then "Anyone with the link" as Viewer.`;
    case 'not_found':
      return `No spreadsheet or tab was found at that link (HTTP ${failure.status}); check the link and the tab id.`;
    case 'http_error':
      return `Google Sheets answered HTTP ${failure.status}; try again later or check the link.`;
    case 'network':
      return `Could not reach docs.google.com: ${failure.message}.`;
  }
}

/**
 * Downloads one tab as CSV. Google redirects a not-shared sheet to a sign-in page (HTTP 200 with
 * an HTML body) or answers 401/403, depending on the client; both read as "not shared".
 */
export async function downloadSheetCsv(
  config: Pick<GoogleSheetsConfig, 'url' | 'gid'>,
  fetchImpl: FetchImpl,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<SheetDownload> {
  let response: Response;
  try {
    response = await fetchImpl(resolveExportUrl(config), {
      method: 'GET',
      headers: { accept: 'text/csv' },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    return { ok: false, kind: 'network', message: e instanceof Error ? e.message : String(e) };
  }
  const { status } = response;
  if (status === 401 || status === 403 || (status >= 300 && status < 400))
    return { ok: false, kind: 'not_shared', status };
  if (status === 404 || status === 400) return { ok: false, kind: 'not_found', status };
  if (!response.ok) return { ok: false, kind: 'http_error', status };
  const bytes = new Uint8Array(await response.arrayBuffer());
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('text/html') || looksLikeHtml(bytes))
    return { ok: false, kind: 'not_shared', status };
  return { ok: true, bytes };
}

async function parseSheet(bytes: Uint8Array, headerRow: number): Promise<TabularResult> {
  return parseTabular(bytes, { kind: 'csv', skipRows: headerRow - 1 });
}

async function loadSheet(
  config: GoogleSheetsConfig,
  fetchImpl: FetchImpl,
  timeoutMs: number,
): Promise<TabularResult> {
  const download = await downloadSheetCsv(config, fetchImpl, timeoutMs);
  if (!download.ok) throw new GoogleSheetsConnectorError(download, failureMessage(download));
  return parseSheet(download.bytes, config.headerRow);
}

function summarise(sheet: TabularResult, gid: string): string {
  const shown = sheet.columns.slice(0, 5).join(', ');
  const more = sheet.columns.length > 5 ? ` and ${sheet.columns.length - 5} more` : '';
  return `Tab ${gid} is readable: ${sheet.rows.length} rows with columns ${shown}${more}.`;
}

/** Splits rows into pages; always yields at least one page so the caller sees `done`. */
export function* pageRows(
  sheet: TabularResult,
  idColumn: string | undefined,
  pageSize: number,
): Generator<FetchPage> {
  const records = sheet.rows.map((row) => {
    const id = idColumn === undefined ? '' : (row.cells[idColumn] ?? '').trim();
    return fetchedRecord(row.cells, id === '' ? null : id);
  });
  if (records.length === 0) {
    yield { records: [], checkpoint: null, done: true };
    return;
  }
  for (let start = 0; start < records.length; start += pageSize) {
    const slice = records.slice(start, start + pageSize);
    yield { records: slice, checkpoint: null, done: start + pageSize >= records.length };
  }
}

export function createGoogleSheetsConnector(
  options: GoogleSheetsConnectorOptions = {},
): ConnectorDefinition<GoogleSheetsConfig> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const pageSize = options.pageSize ?? GOOGLE_SHEETS_PAGE_SIZE;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    key: GOOGLE_SHEETS_CONNECTOR_KEY,
    name: 'Google Sheets',
    description:
      'Reads one tab of a Google Sheet shared with anyone who has the link; every run refreshes the whole tab.',
    configSchema: googleSheetsConfigSchema,
    secretFields: [],

    async test(config): Promise<ConnectorTestResult> {
      const download = await downloadSheetCsv(config, fetchImpl, timeoutMs);
      if (!download.ok) return { ok: false, message: failureMessage(download) };
      try {
        const sheet = await parseSheet(download.bytes, config.headerRow);
        if (sheet.columns.length === 0)
          return {
            ok: false,
            message: `Tab ${resolveGid(config)} has no header on row ${config.headerRow}; check headerRow.`,
          };
        return { ok: true, message: summarise(sheet, resolveGid(config)) };
      } catch (e) {
        return {
          ok: false,
          message: `The tab could not be read as CSV: ${e instanceof Error ? e.message : String(e)}.`,
        };
      }
    },

    async discoverStreams(config): Promise<ConnectorStream[]> {
      const gid = resolveGid(config);
      return [{ key: DEFAULT_STREAM, name: `Sheet gid ${gid}`, description: `Tab ${gid} as CSV` }];
    },

    async describeSchema(config) {
      const sheet = await loadSheet(config, fetchImpl, timeoutMs);
      return { columns: sheet.columns };
    },

    async *fetch(config) {
      const sheet = await loadSheet(config, fetchImpl, timeoutMs);
      yield* pageRows(sheet, config.idColumn, pageSize);
    },
  };
}
