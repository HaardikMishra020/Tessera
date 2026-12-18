import { describe, expect, it } from 'vitest';
import {
  compatibleMetrics,
  compatibleWith,
  fetchSemanticCatalog,
  type CatalogCompatible,
  type SemanticCatalog,
} from './semantic-catalog';

const rootA: CatalogCompatible = {
  dimensions: [
    { key: 'a.kind' },
    { key: 'a.at' },
    { key: 'b.group', via: { field: 'link', label: 'Link' } },
  ],
  timeDimensions: [{ key: 'a.at' }],
  defaultTime: true,
};
const rootB: CatalogCompatible = {
  dimensions: [{ key: 'b.group' }],
  timeDimensions: [],
  defaultTime: false,
};

const catalog: SemanticCatalog = {
  metrics: [
    { key: 'a_total', name: 'Total', entityType: 'a', entityTypeName: 'A', compatible: rootA },
    { key: 'a_count', name: 'Count', entityType: 'a', entityTypeName: 'A', compatible: rootA },
    { key: 'b_count', name: 'B count', entityType: 'b', entityTypeName: 'B', compatible: rootB },
  ],
  dimensions: [
    {
      key: 'a.at',
      label: 'At',
      type: 'date',
      entityType: 'a',
      entityTypeName: 'A',
      filterOperators: ['eq', 'between'],
      time: true,
      compatible: rootA,
    },
    {
      key: 'a.kind',
      label: 'Kind',
      type: 'category',
      entityType: 'a',
      entityTypeName: 'A',
      filterOperators: ['eq', 'in'],
      time: false,
      compatible: rootA,
    },
    {
      key: 'b.group',
      label: 'Group',
      type: 'category',
      entityType: 'b',
      entityTypeName: 'B',
      filterOperators: ['eq'],
      time: false,
      compatible: rootB,
    },
  ],
  timeGrains: ['day', 'week', 'month', 'quarter', 'year'],
  timeColumnKey: 'time',
  limit: { default: 1000, max: 10000 },
};

describe('compatibleWith', () => {
  it('offers what every selected metric reaches, relation dimensions included', () => {
    expect(compatibleWith(catalog, { metrics: ['a_total', 'a_count'], dimensions: [] })).toEqual(
      rootA,
    );
  });

  it('offers nothing for metrics of different entity types', () => {
    expect(
      compatibleWith(catalog, { metrics: ['a_total', 'b_count'], dimensions: [] }).dimensions,
    ).toEqual([]);
  });

  it('follows the first dimension without metrics, and offers everything when empty', () => {
    expect(compatibleWith(catalog, { metrics: [], dimensions: ['b.group'] })).toEqual(rootB);
    const all = compatibleWith(catalog, { metrics: [], dimensions: [] });
    expect(all.dimensions.map((d) => d.key)).toEqual(['a.at', 'a.kind', 'b.group']);
    expect(all.timeDimensions.map((d) => d.key)).toEqual(['a.at']);
  });
});

describe('compatibleMetrics', () => {
  it('keeps metrics of the chosen entity type, or those reaching every chosen dimension', () => {
    const keys = (metrics: { key: string }[]) => metrics.map((m) => m.key);
    expect(keys(compatibleMetrics(catalog, { metrics: ['a_total'], dimensions: [] }))).toEqual([
      'a_total',
      'a_count',
    ]);
    expect(keys(compatibleMetrics(catalog, { metrics: [], dimensions: ['b.group'] }))).toEqual([
      'a_total',
      'a_count',
      'b_count',
    ]);
    expect(keys(compatibleMetrics(catalog, { metrics: [], dimensions: ['a.kind'] }))).toEqual([
      'a_total',
      'a_count',
    ]);
  });
});

describe('fetchSemanticCatalog', () => {
  it('returns the catalog, or the API message on refusal', async () => {
    const urls: string[] = [];
    const ok = await fetchSemanticCatalog({}, async (url) => {
      urls.push(String(url));
      return new Response(JSON.stringify(catalog), { status: 200 });
    });
    expect(ok).toEqual({ ok: true, catalog });
    expect(urls).toEqual(['/api/v1/semantic/catalog']);
    const refused = await fetchSemanticCatalog(
      {},
      async () =>
        new Response(JSON.stringify({ error: 'forbidden', message: 'Missing semantic.query' }), {
          status: 403,
        }),
    );
    expect(refused).toEqual({ ok: false, status: 403, message: 'Missing semantic.query' });
    const down = await fetchSemanticCatalog({}, async () => {
      throw new TypeError('network');
    });
    expect(down).toMatchObject({ ok: false, status: 0 });
  });
});
