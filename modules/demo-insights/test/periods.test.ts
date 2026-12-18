import { describe, expect, it } from 'vitest';
import { semanticQuerySchema, type SemanticQuery } from '@tessera/schemas';
import { compile, postgresJsonbDialect, type CurrencyOptions } from '@tessera/semantic';
import {
  COMPARISON_QUERY,
  comparisonPeriod,
  describePeriod,
  varianceCompanionQueries,
  varianceQueries,
} from '../src/index';
import { demoLikeModel, TRANSACTION_TYPE_ID } from './fixture';

const query = (time?: SemanticQuery['time']): SemanticQuery =>
  semanticQuerySchema.parse({
    metrics: ['total_amount'],
    filters: [{ ref: 'transaction.category', op: 'in', value: ['travel'] }],
    ...(time ? { time } : {}),
  });

/** The validated query in the compiler's shape, as the API's semantic service hands it over. */
function compileQuery(q: SemanticQuery, currency?: CurrencyOptions) {
  return compile(
    {
      metrics: q.metrics,
      dimensions: q.dimensions,
      filters: q.filters,
      ...(q.time
        ? {
            time: {
              from: q.time.from,
              to: q.time.to,
              ...(q.time.field ? { field: q.time.field } : {}),
              ...(q.time.grain ? { grain: q.time.grain } : {}),
            },
          }
        : {}),
      ...(q.orderBy ? { orderBy: q.orderBy } : {}),
      ...(q.limit !== undefined ? { limit: q.limit } : {}),
    },
    demoLikeModel,
    postgresJsonbDialect,
    currency ? { currency } : {},
  );
}

describe('comparisonPeriod', () => {
  it('takes the same number of days immediately before for the previous period', () => {
    expect(comparisonPeriod({ from: '2026-11-01', to: '2026-12-01' }, 'previous_period')).toEqual({
      from: '2026-10-02',
      to: '2026-11-01',
    });
    expect(comparisonPeriod({ from: '2026-03-01', to: '2026-03-08' }, 'previous_period')).toEqual({
      from: '2026-02-22',
      to: '2026-03-01',
    });
  });

  it('moves both ends back one calendar year, 29 February to 28 February', () => {
    expect(
      comparisonPeriod({ from: '2026-11-01', to: '2026-12-01' }, 'same_period_last_year'),
    ).toEqual({ from: '2025-11-01', to: '2025-12-01' });
    expect(
      comparisonPeriod({ from: '2028-02-01', to: '2028-02-29' }, 'same_period_last_year'),
    ).toEqual({ from: '2027-02-01', to: '2027-02-28' });
  });

  it('keeps timestamps as UTC timestamps', () => {
    expect(
      comparisonPeriod(
        { from: '2026-12-01T00:00:00+01:00', to: '2026-12-02T00:00:00+01:00' },
        'previous_period',
      ),
    ).toEqual({ from: '2026-11-29T23:00:00.000Z', to: '2026-12-01T00:00:00+01:00' });
  });

  it('gives null for an empty or unreadable range', () => {
    expect(comparisonPeriod({ from: '2026-12-01', to: '2026-12-01' }, 'previous_period')).toBe(
      null,
    );
    expect(comparisonPeriod({ from: 'soon', to: '2026-12-01' }, 'previous_period')).toBe(null);
  });
});

describe('varianceQueries', () => {
  const time = { field: 'transaction.occurred_at', from: '2026-11-01', to: '2026-12-01' };

  it('keeps the widget query as the current one and shifts only the range for the previous', () => {
    const q = query(time);
    const { current, previous, periods } = varianceQueries(q, { comparison: 'previous_period' });
    expect(current).toBe(q);
    expect(previous).toEqual({
      metrics: ['total_amount'],
      dimensions: [],
      filters: [{ ref: 'transaction.category', op: 'in', value: ['travel'] }],
      time: { field: 'transaction.occurred_at', from: '2026-10-02', to: '2026-11-01' },
    });
    expect(periods).toEqual({
      current: { from: '2026-11-01', to: '2026-12-01' },
      previous: { from: '2026-10-02', to: '2026-11-01' },
    });
    // The derived query is still a valid semantic query.
    expect(semanticQuerySchema.safeParse(previous).success).toBe(true);
  });

  it('compares with the same period last year', () => {
    const { previous } = varianceQueries(query(time), { comparison: 'same_period_last_year' });
    expect(previous?.time).toEqual({
      field: 'transaction.occurred_at',
      from: '2025-11-01',
      to: '2025-12-01',
    });
  });

  it('has no comparison without a time range', () => {
    const q = query();
    expect(varianceQueries(q, { comparison: 'previous_period' })).toEqual({
      current: q,
      previous: null,
      periods: null,
    });
    expect(varianceCompanionQueries(q, { comparison: 'previous_period' })).toEqual({});
  });

  it('offers the previous query as the companion the renderer runs', () => {
    const companions = varianceCompanionQueries(query(time), { comparison: 'previous_period' });
    expect(Object.keys(companions)).toEqual([COMPARISON_QUERY]);
    expect(companions[COMPARISON_QUERY]?.time?.from).toBe('2026-10-02');
  });
});

describe('variance queries through the semantic compiler', () => {
  const time = { field: 'transaction.occurred_at', from: '2026-11-01', to: '2026-12-01' };
  const currency = {
    reportingCurrency: 'GBP',
    rates: {
      baseCurrency: 'GBP',
      rates: [{ currency: 'EUR', validFrom: '2025-01-01', rate: '0.85' }],
    },
  };

  it('compiles both periods to the same SQL with only the range parameters changed', () => {
    const { current, previous } = varianceQueries(query(time), { comparison: 'previous_period' });
    if (!previous) throw new Error('expected a previous query');
    const now = compileQuery(current);
    const before = compileQuery(previous);

    const expected = [
      `SELECT "r"."data"->'amount'->>'currency' AS "currency", SUM(("r"."data"->'amount'->>'amount')::numeric) AS "total_amount"`,
      `FROM "records" "r"`,
      `WHERE "r"."entity_type_id" = $1 AND ("r"."data"->>'occurred_at')::date >= $2 AND ("r"."data"->>'occurred_at')::date < $3 AND "r"."data"->>'category' = ANY($4)`,
      `GROUP BY 1`,
      `LIMIT 1000`,
    ].join('\n');
    expect(now.sql).toBe(expected);
    expect(before.sql).toBe(expected);
    expect(now.params).toEqual([TRANSACTION_TYPE_ID, '2026-11-01', '2026-12-01', ['travel']]);
    expect(before.params).toEqual([TRANSACTION_TYPE_ID, '2026-10-02', '2026-11-01', ['travel']]);
  });

  it('splits both periods by currency when there is no rate table', () => {
    const { current, previous } = varianceQueries(query(time), {
      comparison: 'same_period_last_year',
    });
    if (!previous) throw new Error('expected a previous query');
    for (const q of [current, previous]) {
      const { columns } = compileQuery(q);
      expect(columns.map((c) => c.key)).toEqual(['currency', 'total_amount']);
      expect(columns[1]?.currencyColumn).toBe('currency');
    }
  });

  it('converts both periods into the reporting currency when rates are published', () => {
    const { current, previous } = varianceQueries(query(time), { comparison: 'previous_period' });
    if (!previous) throw new Error('expected a previous query');
    const now = compileQuery(current, currency);
    const before = compileQuery(previous, currency);
    expect(before.sql).toBe(now.sql);
    expect(now.columns.map((c) => c.key)).toEqual(['total_amount']);
    expect(now.columns[0]?.currency).toBe('GBP');
    expect(before.params).toContain('2026-10-02');
    expect(now.params).toContain('2026-11-01');
  });
});

describe('describePeriod', () => {
  it('shows the half-open range with the last day included', () => {
    expect(describePeriod({ from: '2026-11-01', to: '2026-12-01' })).toBe(
      '1 Nov 2026 – 30 Nov 2026',
    );
    expect(describePeriod({ from: '2026-11-01', to: '2026-11-02' })).toBe('1 Nov 2026');
  });
});
