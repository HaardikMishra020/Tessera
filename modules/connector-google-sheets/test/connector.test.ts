import { DEFAULT_STREAM, contentHash, type FetchPage } from '@tessera/connector-sdk';
import { createConnectorRegistry } from '@tessera/connector-sdk';
import { validateModuleManifest } from '@tessera/core';
import { describe, expect, it } from 'vitest';
import {
  GoogleSheetsConnectorError,
  createGoogleSheetsConnector,
  googleSheetsConfigSchema,
} from '../src/connector';
import { manifest } from '../src/index';
import {
  EDIT_LINK,
  SHEET_ID,
  csvResponse,
  fakeFetch,
  fixture,
  generatedCsv,
  htmlResponse,
} from './support';

const config = (overrides: Record<string, unknown> = {}) =>
  googleSheetsConfigSchema.parse({ url: EDIT_LINK, ...overrides });

async function collect(pages: AsyncIterable<FetchPage>): Promise<FetchPage[]> {
  const out: FetchPage[] = [];
  for await (const page of pages) out.push(page);
  return out;
}

describe('google sheets connector: fetch', () => {
  it('requests the CSV export of the tab with a timeout and parses rows keyed by header', async () => {
    const fake = fakeFetch(() => csvResponse(fixture('sheet.csv')));
    const connector = createGoogleSheetsConnector({ fetchImpl: fake.fetchImpl });
    const pages = await collect(connector.fetch(config({ idColumn: 'Ref' }), DEFAULT_STREAM, null));

    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.url).toBe(
      `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=0`,
    );
    expect(fake.calls[0]?.init?.signal).toBeInstanceOf(AbortSignal);

    expect(pages).toHaveLength(1);
    expect(pages[0]?.done).toBe(true);
    expect(pages[0]?.checkpoint).toBeNull();
    expect(pages[0]?.records.map((r) => r.externalId)).toEqual(['A-1', 'A-2', 'A-3']);
    expect(pages[0]?.records[0]?.payload).toEqual({
      Ref: 'A-1',
      Party: 'Northwind Traders',
      Category: 'fees',
      Amount: '1,250.00',
      Region: 'north',
    });
    expect(pages[0]?.records[2]?.payload).toMatchObject({ Party: 'Fabrikam, Inc.' });
  });

  it('yields null external ids without an id column and hashes the row content', async () => {
    const fake = fakeFetch(() => csvResponse(fixture('sheet.csv')));
    const connector = createGoogleSheetsConnector({ fetchImpl: fake.fetchImpl });
    const [page] = await collect(connector.fetch(config(), DEFAULT_STREAM, null));
    expect(page?.records.every((r) => r.externalId === null)).toBe(true);
    expect(page?.records[1]?.contentHash).toBe(
      contentHash({
        Ref: 'A-2',
        Party: 'Contoso',
        Category: 'travel',
        Amount: '310.50',
        Region: 'south',
      }),
    );
  });

  it('refetching identical content produces identical hashes (full refresh dedup)', async () => {
    const fake = fakeFetch(() => csvResponse(fixture('sheet.csv')));
    const connector = createGoogleSheetsConnector({ fetchImpl: fake.fetchImpl });
    const first = await collect(connector.fetch(config(), DEFAULT_STREAM, null));
    const second = await collect(connector.fetch(config(), DEFAULT_STREAM, null));
    expect(second[0]?.records.map((r) => r.contentHash)).toEqual(
      first[0]?.records.map((r) => r.contentHash),
    );
  });

  it('skips rows above the configured header row and sniffs the delimiter there', async () => {
    const fake = fakeFetch(() => csvResponse(fixture('sheet-title-row.csv')));
    const connector = createGoogleSheetsConnector({ fetchImpl: fake.fetchImpl });
    const cfg = config({ headerRow: 3, gid: '15' });
    expect(fake.calls).toHaveLength(0);
    const [page] = await collect(connector.fetch(cfg, DEFAULT_STREAM, null));
    expect(fake.calls[0]?.url).toContain('gid=15');
    expect(page?.records.map((r) => r.payload)).toEqual([
      { Ref: 'B-1', Party: 'Alpha', Amount: '3,5' },
      { Ref: 'B-2', Party: 'Beta', Amount: '7' },
    ]);
  });

  it('pages 1000 rows at a time and marks only the last page done', async () => {
    const fake = fakeFetch(() => csvResponse(generatedCsv(2350)));
    const connector = createGoogleSheetsConnector({ fetchImpl: fake.fetchImpl });
    const pages = await collect(connector.fetch(config({ idColumn: 'Ref' }), DEFAULT_STREAM, null));
    expect(pages.map((p) => p.records.length)).toEqual([1000, 1000, 350]);
    expect(pages.map((p) => p.done)).toEqual([false, false, true]);
    expect(pages.every((p) => p.checkpoint === null)).toBe(true);
    expect(pages[2]?.records[349]?.externalId).toBe('R-2350');
    expect(fake.calls).toHaveLength(1);
  });

  it('yields one empty done page for a tab with only a header', async () => {
    const fake = fakeFetch(() => csvResponse(generatedCsv(0)));
    const connector = createGoogleSheetsConnector({ fetchImpl: fake.fetchImpl });
    const pages = await collect(connector.fetch(config(), DEFAULT_STREAM, null));
    expect(pages).toEqual([{ records: [], checkpoint: null, done: true }]);
  });

  it('throws a typed error when the sheet is not shared so the run is recorded as failed', async () => {
    const fake = fakeFetch(() => htmlResponse(fixture('sign-in.html')));
    const connector = createGoogleSheetsConnector({ fetchImpl: fake.fetchImpl });
    await expect(collect(connector.fetch(config(), DEFAULT_STREAM, null))).rejects.toBeInstanceOf(
      GoogleSheetsConnectorError,
    );
  });
});

describe('google sheets connector: test, streams and schema', () => {
  it('reports rows and columns when the tab is readable', async () => {
    const fake = fakeFetch(() => csvResponse(fixture('sheet.csv')));
    const connector = createGoogleSheetsConnector({ fetchImpl: fake.fetchImpl });
    expect(await connector.test(config())).toEqual({
      ok: true,
      message: 'Tab 0 is readable: 3 rows with columns Ref, Party, Category, Amount, Region.',
    });
  });

  it.each([
    ['a sign-in page with HTTP 200', () => htmlResponse(fixture('sign-in.html')), 'HTTP 200'],
    ['HTTP 403', () => csvResponse(new Uint8Array(), 403), 'HTTP 403'],
    ['HTTP 401', () => csvResponse(new Uint8Array(), 401), 'HTTP 401'],
  ])('says the sheet is not shared on %s', async (_label, respond, status) => {
    const fake = fakeFetch(respond);
    const connector = createGoogleSheetsConnector({ fetchImpl: fake.fetchImpl });
    const result = await connector.test(config());
    expect(result.ok).toBe(false);
    expect(result.message).toContain('not shared with anyone who has the link');
    expect(result.message).toContain(status);
    expect(result.message).toContain('Anyone with the link');
  });

  it('says the sheet was not found on HTTP 404', async () => {
    const fake = fakeFetch(() => csvResponse(new Uint8Array(), 404));
    const connector = createGoogleSheetsConnector({ fetchImpl: fake.fetchImpl });
    const result = await connector.test(config({ gid: '999' }));
    expect(result).toEqual({
      ok: false,
      message:
        'No spreadsheet or tab was found at that link (HTTP 404); check the link and the tab id.',
    });
  });

  it('reports other statuses and network failures without throwing', async () => {
    const server = createGoogleSheetsConnector({
      fetchImpl: fakeFetch(() => csvResponse(new Uint8Array(), 503)).fetchImpl,
    });
    expect((await server.test(config())).message).toContain('HTTP 503');
    const offline = createGoogleSheetsConnector({
      fetchImpl: fakeFetch(() => new TypeError('fetch failed')).fetchImpl,
    });
    expect(await offline.test(config())).toEqual({
      ok: false,
      message: 'Could not reach docs.google.com: fetch failed.',
    });
  });

  it('flags a header row that holds nothing', async () => {
    const fake = fakeFetch(() => csvResponse(new TextEncoder().encode('\n\n')));
    const connector = createGoogleSheetsConnector({ fetchImpl: fake.fetchImpl });
    const result = await connector.test(config({ headerRow: 2 }));
    expect(result.ok).toBe(false);
    expect(result.message).toContain('no header on row 2');
  });

  it('exposes one default stream named after the tab and the header as schema', async () => {
    const fake = fakeFetch(() => csvResponse(fixture('sheet.csv')));
    const connector = createGoogleSheetsConnector({ fetchImpl: fake.fetchImpl });
    expect(await connector.discoverStreams?.(config({ gid: '12' }))).toEqual([
      { key: DEFAULT_STREAM, name: 'Sheet gid 12', description: 'Tab 12 as CSV' },
    ]);
    expect(fake.calls).toHaveLength(0);
    expect(await connector.describeSchema?.(config(), DEFAULT_STREAM)).toEqual({
      columns: ['Ref', 'Party', 'Category', 'Amount', 'Region'],
    });
  });
});

describe('module manifest', () => {
  it('is valid, carries the connector and registers into a fresh registry', () => {
    expect(validateModuleManifest(manifest)).toEqual([]);
    expect(manifest.key).toBe('connector_google_sheets');
    expect(manifest.version).toBe('0.1.0');
    const registry = createConnectorRegistry();
    registry.registerAll(manifest.connectors ?? []);
    expect(registry.get('google_sheets').secretFields).toEqual([]);
  });
});
