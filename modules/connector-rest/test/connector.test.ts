import { DEFAULT_STREAM, createConnectorRegistry, type FetchPage } from '@tessera/connector-sdk';
import { validateModuleManifest } from '@tessera/core';
import { describe, expect, it } from 'vitest';
import { restConfigSchema, type RestConfigInput } from '../src/config';
import { RestConnectorError, createRestConnector, type RestCheckpoint } from '../src/connector';
import { manifest } from '../src/index';
import { BASE_URL, fakeFetch, fixtureJson, jsonResponse, pagedFetch } from './support';

const config = (overrides: Partial<RestConfigInput> = {}) =>
  restConfigSchema.parse({ url: BASE_URL, recordsPath: 'data.items', idField: 'id', ...overrides });

async function collect(pages: AsyncIterable<FetchPage>): Promise<FetchPage[]> {
  const out: FetchPage[] = [];
  for await (const page of pages) out.push(page);
  return out;
}

const run = (fake: ReturnType<typeof fakeFetch>, cfg = config(), checkpoint: unknown = null) =>
  collect(
    createRestConnector({ fetchImpl: fake.fetchImpl }).fetch(cfg, DEFAULT_STREAM, checkpoint),
  );

describe('rest connector: schema', () => {
  it('fills defaults and keeps the auth and pagination unions', () => {
    const parsed = restConfigSchema.parse({ url: 'http://localhost:4100/items' });
    expect(parsed).toMatchObject({
      method: 'GET',
      auth: { kind: 'none' },
      recordsPath: '',
      pagination: { kind: 'none' },
      pageLimit: 1000,
    });
    expect(
      restConfigSchema.parse({
        url: BASE_URL,
        pagination: { kind: 'page', param: 'page' },
      }).pagination,
    ).toEqual({ kind: 'page', param: 'page', start: 1 });
  });

  it.each([
    ['a relative path', { url: '/v1/items' }],
    ['an ftp URL', { url: 'ftp://files.example.test/items' }],
    ['a bearer auth without a token', { url: BASE_URL, auth: { kind: 'bearer' } }],
    ['an unknown pagination kind', { url: BASE_URL, pagination: { kind: 'offset' } }],
    ['a page limit of zero', { url: BASE_URL, pageLimit: 0 }],
  ])('rejects %s', (_label, input) => {
    expect(restConfigSchema.safeParse(input).success).toBe(false);
  });
});

describe('rest connector: requests and authentication', () => {
  it.each([
    ['none', { kind: 'none' } as const, null, null],
    ['bearer', { kind: 'bearer', token: 'tok-123' } as const, 'authorization', 'Bearer tok-123'],
    [
      'basic',
      { kind: 'basic', username: 'reader', password: 'pw' } as const,
      'authorization',
      `Basic ${Buffer.from('reader:pw').toString('base64')}`,
    ],
    ['header', { kind: 'header', name: 'x-api-key', value: 'k-9' } as const, 'x-api-key', 'k-9'],
  ])('auth kind %s sets the right header', async (_kind, auth, header, expected) => {
    const fake = fakeFetch(() => jsonResponse(fixtureJson('page-3.json')));
    await run(fake, config({ auth }));
    const call = fake.calls[0];
    expect(call?.headers.get('accept')).toBe('application/json');
    if (header === null) expect(call?.headers.has('authorization')).toBe(false);
    else expect(call?.headers.get(header)).toBe(expected);
  });

  it('sends configured headers, query parameters, the method and a JSON body with a timeout', async () => {
    const fake = fakeFetch(() => jsonResponse(fixtureJson('page-3.json')));
    await run(
      fake,
      config({
        method: 'POST',
        headers: { 'x-client': 'tessera' },
        query: { region: 'north' },
        body: { filter: { category: 'fees' } },
      }),
    );
    const call = fake.calls[0];
    expect(call?.url.searchParams.get('region')).toBe('north');
    expect(call?.init?.method).toBe('POST');
    expect(call?.init?.body).toBe(JSON.stringify({ filter: { category: 'fees' } }));
    expect(call?.headers.get('content-type')).toBe('application/json');
    expect(call?.headers.get('x-client')).toBe('tessera');
    expect(call?.init?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('rest connector: records path and ids', () => {
  it('reads records at a nested path with external ids from idField', async () => {
    const fake = fakeFetch(() => jsonResponse(fixtureJson('page-1.json')));
    const [page] = await run(fake);
    expect(page?.records.map((r) => r.externalId)).toEqual(['101', '102']);
    expect(page?.records[0]?.payload).toMatchObject({ party: 'Alpha', amount: 120.5 });
    expect(page?.done).toBe(true);
  });

  it.each(['', '$'])('treats recordsPath %j as the root array', async (recordsPath) => {
    const fake = fakeFetch(() => jsonResponse(fixtureJson('root-array.json')));
    const [page] = await run(fake, config({ recordsPath, idField: 'ref' }));
    expect(page?.records.map((r) => r.externalId)).toEqual(['M-1', 'M-2']);
  });

  it('yields null ids when idField is absent or missing on a record', async () => {
    const fake = fakeFetch(() => jsonResponse(fixtureJson('root-array.json')));
    const [withoutField] = await run(fake, config({ recordsPath: '', idField: undefined }));
    expect(withoutField?.records.every((r) => r.externalId === null)).toBe(true);
    const [missing] = await run(fake, config({ recordsPath: '', idField: 'nope' }));
    expect(missing?.records.every((r) => r.externalId === null)).toBe(true);
  });

  it('throws a typed error when the records path points at no array', async () => {
    const fake = fakeFetch(() => jsonResponse(fixtureJson('page-1.json')));
    await expect(run(fake, config({ recordsPath: 'data.meta' }))).rejects.toMatchObject({
      name: 'RestConnectorError',
      code: 'records_path',
    });
  });
});

describe('rest connector: pagination', () => {
  it('none: one request, one page, done', async () => {
    const fake = pagedFetch();
    const pages = await run(fake);
    expect(fake.calls).toHaveLength(1);
    expect(pages).toHaveLength(1);
    expect(pages[0]?.done).toBe(true);
    expect(pages[0]?.checkpoint).toEqual({});
  });

  it('page: increments the parameter until an empty page and records the page number', async () => {
    const fake = pagedFetch();
    const pages = await run(
      fake,
      config({
        pagination: { kind: 'page', param: 'page', start: 1, sizeParam: 'per_page', size: 2 },
      }),
    );
    expect(fake.calls.map((c) => c.url.searchParams.get('page'))).toEqual(['1', '2', '3']);
    expect(fake.calls.every((c) => c.url.searchParams.get('per_page') === '2')).toBe(true);
    expect(pages.map((p) => p.records.length)).toEqual([2, 2, 1]);
    expect(pages.map((p) => p.done)).toEqual([false, false, true]);
    expect(pages.map((p) => (p.checkpoint as RestCheckpoint).page)).toEqual([1, 2, 3]);
  });

  it('page without a size: stops after the first empty page, which is yielded as done', async () => {
    const fake = pagedFetch();
    const pages = await run(fake, config({ pagination: { kind: 'page', param: 'p', start: 0 } }));
    expect(fake.calls.map((c) => c.url.searchParams.get('p'))).toEqual(['0', '1', '2', '3']);
    expect(pages.map((p) => p.records.length)).toEqual([2, 2, 1, 0]);
    expect(pages.map((p) => p.done)).toEqual([false, false, false, true]);
  });

  it('cursor: sends the cursor from the response back until it is missing', async () => {
    const fake = pagedFetch();
    const pages = await run(
      fake,
      config({ pagination: { kind: 'cursor', cursorPath: 'data.next_cursor', param: 'cursor' } }),
    );
    expect(fake.calls.map((c) => c.url.searchParams.get('cursor'))).toEqual([null, 'c2', 'c3']);
    expect(pages.map((p) => p.done)).toEqual([false, false, true]);
    expect(pages.map((p) => (p.checkpoint as RestCheckpoint).cursor)).toEqual([
      undefined,
      'c2',
      'c3',
    ]);
    expect(pages.flatMap((p) => p.records.map((r) => r.externalId))).toEqual([
      '101',
      '102',
      '103',
      '104',
      '105',
    ]);
  });

  it('next_url: follows the URL in the response as given', async () => {
    const fake = pagedFetch();
    const pages = await run(fake, config({ pagination: { kind: 'next_url', path: 'data.next' } }));
    expect(fake.calls.map((c) => c.url.toString())).toEqual([
      BASE_URL,
      `${BASE_URL}?cursor=c2`,
      `${BASE_URL}?cursor=c3`,
    ]);
    expect(pages.map((p) => p.done)).toEqual([false, false, true]);
    expect((pages[1]?.checkpoint as RestCheckpoint).nextUrl).toBe(`${BASE_URL}?cursor=c2`);
  });

  it('stops at pageLimit and marks that page done', async () => {
    const fake = pagedFetch();
    const pages = await run(
      fake,
      config({
        pagination: { kind: 'cursor', cursorPath: 'data.next_cursor', param: 'cursor' },
        pageLimit: 2,
      }),
    );
    expect(fake.calls).toHaveLength(2);
    expect(pages.map((p) => p.done)).toEqual([false, true]);
  });
});

describe('rest connector: incremental checkpoint', () => {
  const incremental = { param: 'updated_since', checkpointPath: 'updated_at' };
  const cursor = { kind: 'cursor', cursorPath: 'data.next_cursor', param: 'cursor' } as const;

  it('sends the initial value, then computes the highest value across all pages', async () => {
    const fake = pagedFetch();
    const pages = await run(
      fake,
      config({
        pagination: cursor,
        incremental: { ...incremental, initial: '2026-01-01T00:00:00Z' },
      }),
    );
    expect(
      fake.calls.every((c) => c.url.searchParams.get('updated_since') === '2026-01-01T00:00:00Z'),
    ).toBe(true);
    expect(pages.map((p) => (p.checkpoint as RestCheckpoint).incremental)).toEqual([
      '2026-12-03T10:30:00Z',
      '2026-12-09T12:00:00Z',
      '2026-12-09T12:00:00Z',
    ]);
  });

  it('resumes from a stored checkpoint: sends it as the parameter and starts pagination over', async () => {
    const fake = pagedFetch();
    const stored: RestCheckpoint = { cursor: 'c3', incremental: '2026-12-09T12:00:00Z' };
    const pages = await run(fake, config({ pagination: cursor, incremental }), stored);
    expect(fake.calls[0]?.url.searchParams.get('updated_since')).toBe('2026-12-09T12:00:00Z');
    expect(fake.calls[0]?.url.searchParams.get('cursor')).toBeNull();
    expect(fake.calls[1]?.url.searchParams.get('cursor')).toBe('c2');
    // Nothing newer arrived, so the stored value carries forward.
    expect((pages.at(-1)?.checkpoint as RestCheckpoint).incremental).toBe('2026-12-09T12:00:00Z');
  });

  it('sends no parameter on the first run without an initial value and ignores foreign checkpoints', async () => {
    const fake = fakeFetch(() => jsonResponse(fixtureJson('root-array.json')));
    const cfg = config({
      recordsPath: '',
      idField: 'ref',
      incremental: { param: 'since', checkpointPath: 'movement' },
    });
    const [page] = await run(fake, cfg, { unrelated: true });
    expect(fake.calls[0]?.url.searchParams.has('since')).toBe(false);
    expect((page?.checkpoint as RestCheckpoint).incremental).toBe(4);
  });
});

describe('rest connector: test and errors', () => {
  it('reports the status and the number of records found', async () => {
    const connector = createRestConnector({
      fetchImpl: fakeFetch(() => jsonResponse(fixtureJson('page-1.json'))).fetchImpl,
    });
    expect(await connector.test(config())).toEqual({
      ok: true,
      message: 'api.example.test answered HTTP 200 with 2 records at "data.items".',
    });
    expect((await connector.test(config({ recordsPath: 'data.items.0.party' }))).message).toContain(
      'no array was found at "data.items.0.party"',
    );
  });

  it.each([
    [401, 'check the authentication settings'],
    [403, 'check the authentication settings'],
    [404, 'check the URL'],
    [429, 'rate limiting'],
    [500, 'server error'],
  ])('describes HTTP %i with a hint and never echoes the token', async (status, hint) => {
    const connector = createRestConnector({
      fetchImpl: fakeFetch(() => jsonResponse({ error: 'denied' }, status)).fetchImpl,
    });
    const result = await connector.test(
      config({ auth: { kind: 'bearer', token: 'super-secret' } }),
    );
    expect(result.ok).toBe(false);
    expect(result.message).toContain(`api.example.test answered HTTP ${status}; `);
    expect(result.message).toContain(hint);
    expect(result.message).not.toContain('super-secret');
  });

  it('reports non-JSON bodies and network failures without throwing', async () => {
    const html = createRestConnector({
      fetchImpl: fakeFetch(() => new Response('<html></html>', { status: 200 })).fetchImpl,
    });
    expect((await html.test(config())).message).toContain('not JSON');
    const offline = createRestConnector({
      fetchImpl: fakeFetch(() => new TypeError('fetch failed')).fetchImpl,
    });
    expect(await offline.test(config())).toEqual({
      ok: false,
      message: 'Could not reach api.example.test: fetch failed.',
    });
  });

  it('fetch throws the typed error on HTTP failures so the run is recorded as failed', async () => {
    const fake = fakeFetch(() => jsonResponse({}, 500));
    await expect(run(fake)).rejects.toBeInstanceOf(RestConnectorError);
    await expect(run(fake)).rejects.toMatchObject({ code: 'http_error', status: 500 });
  });

  it('describes the schema as the union of record keys and names one stream after the host', async () => {
    const connector = createRestConnector({
      fetchImpl: fakeFetch(() => jsonResponse(fixtureJson('root-array.json'))).fetchImpl,
    });
    expect(await connector.describeSchema?.(config({ recordsPath: '' }), DEFAULT_STREAM)).toEqual({
      columns: ['ref', 'item', 'movement', 'region'],
    });
    expect(await connector.discoverStreams?.(config())).toEqual([
      { key: DEFAULT_STREAM, name: 'api.example.test', description: BASE_URL },
    ]);
  });
});

describe('module manifest', () => {
  it('is valid, lists the three secret paths and registers into a fresh registry', () => {
    expect(validateModuleManifest(manifest)).toEqual([]);
    expect(manifest.key).toBe('connector_rest');
    expect(manifest.version).toBe('0.1.0');
    const registry = createConnectorRegistry();
    registry.registerAll(manifest.connectors ?? []);
    expect(registry.get('rest_api').secretFields).toEqual([
      'auth.token',
      'auth.password',
      'auth.value',
    ]);
  });
});
