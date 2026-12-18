import { describe, expect, it } from 'vitest';
import {
  buildCatalog,
  buildModel,
  filterOperatorsFor,
  validateQuery,
  type CatalogCompatible,
  type FilterOp,
  type SemanticCatalog,
  type SemanticQuery,
} from '../src';
import { definition, model } from './fixture';

const SAMPLE: Record<FilterOp, unknown> = {
  eq: 'x',
  neq: 'x',
  in: ['x'],
  between: ['a', 'b'],
  gt: 'x',
  gte: 'x',
  lt: 'x',
  lte: 'x',
  contains: 'x',
  is_null: undefined,
  is_not_null: undefined,
};

/** Every minimal query a catalog entry implies, so each can be checked against the planner. */
function queriesOf(catalog: SemanticCatalog): SemanticQuery[] {
  const time = { from: '2026-01-01', to: '2026-02-01' };
  const around = (base: SemanticQuery, compatible: CatalogCompatible): SemanticQuery[] => [
    ...compatible.dimensions.map((d) => ({
      ...base,
      dimensions: [...base.dimensions, d.key],
    })),
    ...compatible.timeDimensions.flatMap((d) =>
      catalog.timeGrains.map((grain) => ({
        ...base,
        time: { ...time, field: d.key, grain },
        orderBy: [{ ref: catalog.timeColumnKey, dir: 'asc' as const }],
      })),
    ),
    ...(compatible.defaultTime ? [{ ...base, time }] : []),
    ...catalog.dimensions
      .filter((d) => compatible.dimensions.some((c) => c.key === d.key))
      .flatMap((d) =>
        d.filterOperators.map((op) => ({
          ...base,
          filters: [{ ref: d.key, op, ...(SAMPLE[op] === undefined ? {} : { value: SAMPLE[op] }) }],
        })),
      ),
  ];
  return [
    ...catalog.metrics.flatMap((m) => {
      const base: SemanticQuery = {
        metrics: [m.key],
        dimensions: [],
        filters: [],
        limit: catalog.limit.max,
        orderBy: [{ ref: m.key, dir: 'desc' }],
      };
      return [base, ...around(base, m.compatible)];
    }),
    ...catalog.dimensions.flatMap((d) => {
      const base: SemanticQuery = { metrics: [], dimensions: [d.key], filters: [] };
      return [base, ...around(base, d.compatible)];
    }),
  ];
}

describe('buildCatalog (R4.6)', () => {
  const catalog = buildCatalog(model);

  it('lists metrics, dimensions with their types and operators, grains and limits', () => {
    expect(catalog.metrics.map((m) => m.key).sort()).toEqual(
      definition.metrics.map((m) => m.key).sort(),
    );
    expect(catalog.metrics.find((m) => m.key === 'total_amount')).toMatchObject({
      name: 'Total amount',
      format: { kind: 'money', currency: 'EUR', decimals: 2 },
      entityType: 'activity',
    });
    expect(catalog.metrics.find((m) => m.key === 'avg_amount')?.entityType).toBe('activity');
    expect(catalog.dimensions.find((d) => d.key === 'activity.category')).toMatchObject({
      label: 'Category',
      type: 'category',
      time: false,
      filterOperators: ['eq', 'neq', 'in', 'contains', 'is_null', 'is_not_null'],
    });
    expect(catalog.dimensions.find((d) => d.key === 'activity.occurred_at')).toMatchObject({
      time: true,
      filterOperators: [
        'eq',
        'neq',
        'in',
        'between',
        'gt',
        'gte',
        'lt',
        'lte',
        'is_null',
        'is_not_null',
      ],
    });
    expect(catalog.timeGrains).toEqual(['day', 'week', 'month', 'quarter', 'year']);
    expect(catalog.limit).toEqual({ default: 1000, max: 10000 });
  });

  it('offers dimensions reached through a relation, with the reference field they join on', () => {
    const metric = catalog.metrics.find((m) => m.key === 'total_amount');
    expect(metric?.compatible.dimensions).toContainEqual({
      key: 'party.region',
      via: { field: 'counterparty', label: 'Counterparty' },
    });
    expect(metric?.compatible.dimensions).toContainEqual({ key: 'activity.category' });
    expect(metric?.compatible.timeDimensions.map((d) => d.key)).toEqual([
      'activity.occurred_at',
      'activity.due_on',
    ]);
    expect(metric?.compatible.defaultTime).toBe(true);
    // No relation leads from party back to activity, so a party-rooted query cannot reach it.
    const region = catalog.dimensions.find((d) => d.key === 'party.region');
    expect(region?.compatible.dimensions.map((d) => d.key).sort()).toEqual([
      'party.name',
      'party.region',
    ]);
    expect(region?.compatible.defaultTime).toBe(false);
  });

  it('every entry, used in a minimal query, passes semantic query validation', () => {
    const queries = queriesOf(catalog);
    expect(queries.length).toBeGreaterThan(100);
    for (const query of queries) {
      expect(() => validateQuery(query, model), JSON.stringify(query)).not.toThrow();
    }
  });

  it('leaves out entity types the caller may not read, and what only they reach', () => {
    const canRead = (key: string): boolean => key !== 'activity';
    const limited = buildCatalog(model, { canRead });
    expect(limited.metrics).toEqual([]);
    expect(limited.dimensions.map((d) => d.key).sort()).toEqual(['party.name', 'party.region']);
    for (const query of queriesOf(limited)) {
      expect(() => validateQuery(query, model, { canRead }), JSON.stringify(query)).not.toThrow();
    }
    const noParty = buildCatalog(model, { canRead: (key) => key !== 'party' });
    const metric = noParty.metrics.find((m) => m.key === 'total_amount');
    expect(metric?.compatible.dimensions.map((d) => d.key)).not.toContain('party.region');
  });

  it('drops dimensions behind an ambiguous relation and formulas spanning entity types', () => {
    const ambiguous = buildModel({
      ...definition,
      entityTypes: definition.entityTypes.map((t) =>
        t.key === 'activity'
          ? {
              ...t,
              fields: [
                ...t.fields,
                { key: 'second', name: 'Second', type: 'reference', referenceTo: 'party' },
              ],
            }
          : t,
      ),
      metrics: [
        ...definition.metrics,
        { key: 'party_total', name: 'Parties total', entityType: 'party', aggregation: 'count' },
        { key: 'mixed', name: 'Mixed', formula: 'total_amount / party_total' },
      ],
      relations: [
        ...definition.relations,
        { fromEntity: 'activity', field: 'second', toEntity: 'party' },
      ],
    });
    const c = buildCatalog(ambiguous);
    expect(c.metrics.map((m) => m.key)).not.toContain('mixed');
    const metric = c.metrics.find((m) => m.key === 'total_amount');
    expect(metric?.compatible.dimensions.map((d) => d.key)).not.toContain('party.region');
    for (const query of queriesOf(c)) {
      expect(() => validateQuery(query, ambiguous), JSON.stringify(query)).not.toThrow();
    }
  });

  it('derives operators from the planner for every field type', () => {
    expect(filterOperatorsFor('boolean')).toEqual(['eq', 'neq', 'in', 'is_null', 'is_not_null']);
    expect(filterOperatorsFor('money')).toContain('between');
    expect(filterOperatorsFor('text')).toContain('contains');
    expect(filterOperatorsFor('location')).toEqual(['is_null', 'is_not_null']);
  });
});
