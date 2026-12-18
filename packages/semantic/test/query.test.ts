import { describe, expect, it } from 'vitest';
import {
  buildModel,
  planQuery,
  SemanticQueryError,
  validateQuery,
  type SemanticQuery,
} from '../src';
import { model } from './fixture';

function codeOf(query: SemanticQuery, canRead?: (key: string) => boolean): string | undefined {
  try {
    validateQuery(query, model, canRead ? { canRead } : {});
  } catch (e) {
    if (e instanceof SemanticQueryError) return e.code;
    throw e;
  }
  return undefined;
}

const base: SemanticQuery = {
  metrics: ['total_amount'],
  dimensions: ['activity.category'],
  filters: [],
};

describe('validateQuery', () => {
  it('accepts a well-formed query', () => {
    expect(codeOf(base)).toBeUndefined();
  });

  it('rejects empty queries and unknown keys', () => {
    expect(codeOf({ metrics: [], dimensions: [], filters: [] })).toBe('empty_query');
    expect(codeOf({ ...base, metrics: ['nope'] })).toBe('unknown_metric');
    expect(codeOf({ ...base, dimensions: ['nope'] })).toBe('unknown_dimension');
    expect(codeOf({ ...base, filters: [{ ref: 'nope', op: 'eq', value: 1 }] })).toBe(
      'unknown_dimension',
    );
  });

  it('rejects entity types with no relation path', () => {
    const party = {
      ...model.definition,
      metrics: [
        ...model.definition.metrics,
        {
          key: 'party_total',
          name: 'x',
          entityType: 'party' as const,
          aggregation: 'count' as const,
        },
      ],
    };
    const m = buildModel(party);
    expect(() =>
      validateQuery({ metrics: ['total_amount', 'party_total'], dimensions: [], filters: [] }, m),
    ).toThrowError(/span entity types/);
    // Party as root cannot reach activity: no relation from party.
    expect(() =>
      validateQuery(
        { metrics: ['party_total'], dimensions: ['activity.category'], filters: [] },
        m,
      ),
    ).toThrowError(/no relation reaches/);
  });

  it('rejects operators that do not fit the field type', () => {
    expect(
      codeOf({ ...base, filters: [{ ref: 'activity.items', op: 'contains', value: 'a' }] }),
    ).toBe('invalid_operator');
    expect(codeOf({ ...base, filters: [{ ref: 'activity.note', op: 'gt', value: 'a' }] })).toBe(
      'invalid_operator',
    );
    expect(
      codeOf({
        ...base,
        filters: [{ ref: 'activity.flagged', op: 'between', value: [true, false] }],
      }),
    ).toBe('invalid_operator');
    expect(codeOf({ ...base, filters: [{ ref: 'activity.items', op: 'in', value: [] }] })).toBe(
      'invalid_filter_value',
    );
    expect(
      codeOf({ ...base, filters: [{ ref: 'activity.items', op: 'between', value: [1] }] }),
    ).toBe('invalid_filter_value');
    expect(codeOf({ ...base, filters: [{ ref: 'activity.category', op: 'eq' }] })).toBe(
      'invalid_filter_value',
    );
    expect(
      codeOf({ ...base, filters: [{ ref: 'total_amount', op: 'contains', value: 'a' }] }),
    ).toBe('invalid_operator');
    expect(codeOf({ ...base, filters: [{ ref: 'activity_count', op: 'gt', value: 1 }] })).toBe(
      'invalid_filter_value',
    );
  });

  it('checks limit bounds', () => {
    expect(codeOf({ ...base, limit: 0 })).toBe('invalid_limit');
    expect(codeOf({ ...base, limit: 10001 })).toBe('invalid_limit');
    expect(codeOf({ ...base, limit: 2.5 })).toBe('invalid_limit');
    expect(planQuery(base, model).limit).toBe(1000);
    expect(planQuery({ ...base, limit: 10000 }, model).limit).toBe(10000);
  });

  it('checks time fields, ranges and grains', () => {
    expect(codeOf({ ...base, time: { from: '2026-01-01', to: '2026-02-01' } })).toBeUndefined();
    expect(
      codeOf({ ...base, time: { field: 'activity.note', from: '2026-01-01', to: '2026-02-01' } }),
    ).toBe('invalid_time_field');
    expect(codeOf({ ...base, time: { field: 'nope', from: '2026-01-01', to: '2026-02-01' } })).toBe(
      'unknown_time_field',
    );
    expect(codeOf({ ...base, time: { from: '2026-02-01', to: '2026-01-01' } })).toBe(
      'invalid_time_range',
    );
    expect(codeOf({ ...base, time: { from: 'yesterday', to: '2026-01-01' } })).toBe(
      'invalid_time_range',
    );
    expect(
      codeOf({ ...base, time: { from: '2026-01-01', to: '2026-02-01', grain: 'hour' as 'day' } }),
    ).toBe('invalid_time_grain');
    expect(
      codeOf({
        metrics: ['party_count'],
        dimensions: ['party.region'],
        filters: [],
        time: { from: '2026-01-01', to: '2026-02-01' },
      }),
    ).toBeUndefined();
    // Root is party when only party dimensions are asked for: no default time field.
    expect(
      codeOf({
        metrics: [],
        dimensions: ['party.region'],
        filters: [],
        time: { from: '2026-01-01', to: '2026-02-01' },
      }),
    ).toBe('unknown_time_field');
  });

  it('checks orderBy against selected columns', () => {
    expect(codeOf({ ...base, orderBy: [{ ref: 'total_amount', dir: 'desc' }] })).toBeUndefined();
    expect(codeOf({ ...base, orderBy: [{ ref: 'activity_count', dir: 'desc' }] })).toBe(
      'invalid_order_by',
    );
    expect(codeOf({ ...base, orderBy: [{ ref: 'time', dir: 'asc' }] })).toBe('invalid_order_by');
    expect(
      codeOf({
        ...base,
        time: { from: '2026-01-01', to: '2026-02-01', grain: 'month' },
        orderBy: [{ ref: 'time', dir: 'asc' }],
      }),
    ).toBeUndefined();
  });

  it('applies the permission check to every entity type read', () => {
    expect(codeOf(base, () => false)).toBe('forbidden');
    expect(codeOf(base, (key) => key === 'activity')).toBeUndefined();
    expect(codeOf({ ...base, dimensions: ['party.region'] }, (key) => key === 'activity')).toBe(
      'forbidden',
    );
    try {
      validateQuery(base, model, { canRead: () => false });
    } catch (e) {
      expect((e as SemanticQueryError).details).toEqual({
        entityType: 'activity',
        permission: 'records.read.activity',
      });
    }
  });

  it('describes output columns with semantic types', () => {
    const plan = planQuery(
      {
        metrics: ['total_amount', 'activity_count', 'avg_amount', 'max_weight'],
        dimensions: ['activity.category'],
        filters: [],
        time: { from: '2026-01-01', to: '2026-02-01', grain: 'day' },
      },
      model,
    );
    expect(plan.columns).toEqual([
      { key: 'activity.category', kind: 'dimension', type: 'category' },
      { key: 'time', kind: 'time', type: 'timestamp' },
      {
        key: 'total_amount',
        kind: 'metric',
        type: 'money',
        format: { kind: 'money', currency: 'EUR', decimals: 2 },
        currency: 'EUR',
      },
      { key: 'activity_count', kind: 'metric', type: 'integer' },
      {
        key: 'avg_amount',
        kind: 'metric',
        type: 'money',
        format: { kind: 'money', currency: 'EUR' },
        currency: 'EUR',
      },
      { key: 'max_weight', kind: 'metric', type: 'quantity', unit: 'kg' },
    ]);
  });
});
