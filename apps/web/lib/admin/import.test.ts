import { describe, expect, it, vi } from 'vitest';
import {
  buildBundle,
  importPath,
  importSignature,
  initialKind,
  objectHref,
  problemRows,
  readImportResponse,
  resultRows,
  sendImport,
  summarise,
  type ImportReport,
} from './import';

describe('buildBundle', () => {
  it('wraps one document of a kind in an array under its member', () => {
    expect(buildBundle('{"key":"a.b"}', 'dimensions')).toEqual({
      ok: true,
      bundle: { dimensions: [{ key: 'a.b' }] },
      count: 1,
    });
  });

  it('takes an array of one kind as it is', () => {
    const result = buildBundle('[{"key":"x"},{"key":"y"},{"key":"z"}]', 'metrics');
    expect(result).toEqual({
      ok: true,
      bundle: { metrics: [{ key: 'x' }, { key: 'y' }, { key: 'z' }] },
      count: 3,
    });
  });

  it('sends a bundle object as it is and counts its documents', () => {
    const text = JSON.stringify({ entityTypes: [{ key: 't' }], dimensions: [{}, {}], extra: 1 });
    const result = buildBundle(text, 'bundle');
    expect(result).toEqual({
      ok: true,
      bundle: { entityTypes: [{ key: 't' }], dimensions: [{}, {}], extra: 1 },
      count: 3,
    });
  });

  it('reports text that is not JSON before any request', () => {
    const result = buildBundle('{"key": ', 'dimensions');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/^Not valid JSON/);
  });

  it('refuses empty text, an empty array and a value that is not a document', () => {
    expect(buildBundle('   ', 'menus').ok).toBe(false);
    expect(buildBundle('[]', 'menus').ok).toBe(false);
    expect(buildBundle('42', 'menus').ok).toBe(false);
  });

  it('refuses a bundle that is an array or names no member', () => {
    expect(buildBundle('[{"key":"a"}]', 'bundle').ok).toBe(false);
    expect(buildBundle('{"things":[]}', 'bundle').ok).toBe(false);
  });
});

describe('import options', () => {
  it('builds the route with mode and dry run', () => {
    expect(importPath('create', true)).toBe('/config/import?mode=create&dryRun=true');
    expect(importPath('replace', false)).toBe('/config/import?mode=replace&dryRun=false');
  });

  it('preselects a kind from the query only when it names a member', () => {
    expect(initialKind('filterSets')).toBe('filterSets');
    expect(initialKind(['metrics', 'pages'])).toBe('metrics');
    expect(initialKind('nonsense')).toBe('bundle');
    expect(initialKind(undefined)).toBe('bundle');
  });

  it('gives a different signature when the text, kind or mode changes', () => {
    const base = importSignature('[]', 'dimensions', 'create');
    expect(importSignature('[]', 'dimensions', 'create')).toBe(base);
    expect(importSignature('[ ]', 'dimensions', 'create')).not.toBe(base);
    expect(importSignature('[]', 'metrics', 'create')).not.toBe(base);
    expect(importSignature('[]', 'dimensions', 'replace')).not.toBe(base);
  });

  it('links each kind to its console screen', () => {
    expect(objectHref('entityTypes', 'cube')).toBe('/admin/entity-types/cube');
    expect(objectHref('dimensions', 'cube.grade')).toBe('/admin/semantic/dimensions/cube.grade');
    expect(objectHref('metrics', 'm')).toBe('/admin/semantic/metrics/m');
    expect(objectHref('pages', 'p')).toBe('/admin/pages/p');
    expect(objectHref('menus', 'civil')).toBe('/admin/menus/civil');
    expect(objectHref('filterSets', 'f')).toBe('/admin/filter-sets/f');
    expect(objectHref('fxRates', 'x y')).toBe('/admin/fx-rates/x%20y');
  });
});

const REPORT: ImportReport = {
  dryRun: true,
  mode: 'create',
  results: [
    { member: 'dimensions', item: 1, key: 'a.x', action: 'created' },
    { member: 'dimensions', item: 2, key: 'a.y', action: 'created' },
    { member: 'metrics', item: 1, key: 'm', action: 'replaced' },
  ],
};

describe('reading the answer', () => {
  it('reads a success report', () => {
    expect(readImportResponse(200, REPORT)).toEqual({ ok: true, report: REPORT });
  });

  it('reads the problems of a 422 from the raw body', () => {
    const outcome = readImportResponse(422, {
      error: 'validation',
      message: 'The import has problems',
      problems: [
        { member: 'dimensions', item: 2, key: 'a.y', path: 'field', message: 'unknown field' },
      ],
      details: { issues: [{ path: 'dimensions[2].field', message: 'unknown field' }] },
    });
    expect(outcome).toEqual({
      ok: false,
      status: 422,
      message: 'The import has problems',
      problems: [
        { member: 'dimensions', item: 2, key: 'a.y', path: 'field', message: 'unknown field' },
      ],
      issues: [],
    });
  });

  it('rebuilds problems from issue paths when the body has none, keeping other issues', () => {
    const outcome = readImportResponse(409, {
      message: 'Saving metrics item 3 (m) failed',
      details: {
        issues: [
          { path: 'metrics[3].formula', message: 'unknown metric' },
          { path: 'version', message: 'stale' },
        ],
      },
    });
    expect(outcome).toEqual({
      ok: false,
      status: 409,
      message: 'Saving metrics item 3 (m) failed',
      problems: [
        { member: 'metrics', item: 3, key: null, path: 'formula', message: 'unknown metric' },
      ],
      issues: [{ path: 'version', message: 'stale' }],
    });
  });

  it('falls back to the status when the body has no message', () => {
    const outcome = readImportResponse(500, null);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.message).toBe('Request failed with 500');
  });

  it('posts the bundle to the route and reads a text body', async () => {
    const send = vi.fn(async () => new Response('Forbidden', { status: 403 }));
    const outcome = await sendImport(send, { menus: [{ key: 'm' }] }, 'replace', true);
    expect(send).toHaveBeenCalledWith('/api/v1/config/import?mode=replace&dryRun=true', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ menus: [{ key: 'm' }] }),
    });
    expect(outcome).toMatchObject({ ok: false, status: 403, message: 'Forbidden' });
  });
});

describe('report rows', () => {
  it('says what a dry run would do and summarises it', () => {
    expect(resultRows(REPORT).map((r) => r.text)).toEqual(['To create', 'To create', 'To replace']);
    expect(summarise(REPORT)).toBe('2 to create, 1 to replace');
  });

  it('says what a real run did', () => {
    const done = { ...REPORT, dryRun: false };
    expect(resultRows(done).map((r) => r.outcome)).toEqual(['created', 'created', 'replaced']);
    expect(summarise(done)).toBe('2 created, 1 replaced');
    expect(summarise({ ...done, results: [] })).toBe('Nothing to import');
  });

  it('orders problems by member and item and names the field path', () => {
    const rows = problemRows([
      { member: 'metrics', item: 1, key: 'm', path: '', message: 'already exists' },
      { member: 'dimensions', item: 3, key: null, path: 'field', message: 'unknown field' },
      { member: 'dimensions', item: 2, key: 'a.y', path: 'entityType', message: 'unknown type' },
    ]);
    expect(rows.map((r) => [r.member, r.item, r.key, r.text])).toEqual([
      ['dimensions', 2, 'a.y', 'entityType: unknown type'],
      ['dimensions', 3, '', 'field: unknown field'],
      ['metrics', 1, 'm', 'already exists'],
    ]);
  });
});
