import { describe, expect, it } from 'vitest';
import {
  compile,
  currencyWarnings,
  postgresJsonbDialect,
  SemanticQueryError,
  type CurrencyOptions,
  type SemanticQuery,
} from '../src';
import { ACTIVITY_TYPE_ID, model, PARTY_TYPE_ID } from './fixture';
import { CONVERT_TO_GBP, currencyModel, RATES } from './currency-fixture';

/** Spec 02, R2.22 and R2.23: money metrics never add amounts in different currencies. */
const run = (query: SemanticQuery, currency?: CurrencyOptions) =>
  compile(query, currencyModel, postgresJsonbDialect, currency ? { currency } : {});

const FX_CTE = `WITH "fx" ("currency", "valid_from", "rate") AS (SELECT "t"."c", "t"."d"::date, "t"."r"::numeric FROM unnest($1::text[], $2::text[], $3::text[]) AS "t" ("c", "d", "r"))`;
const RATE_PARAMS = [
  ['GBP', 'EUR', 'EUR', 'USD'],
  ['-infinity', '2026-01-01', '2026-02-01', '2026-03-01'],
  ['1', '0.85', '0.80', '0.75'],
];
const RECORD_DATE = `(("r"."data"->>'occurred_at')::timestamptz AT TIME ZONE 'UTC')::date`;
const CHARGE = `("r"."data"->'charge'->>'amount')::numeric`;
const CHARGE_CURRENCY = `"r"."data"->'charge'->>'currency'`;
const rate = (code: string, date = RECORD_DATE) =>
  `(SELECT "fx"."rate" FROM "fx" WHERE "fx"."currency" = ${code} AND "fx"."valid_from" <= ${date} ORDER BY "fx"."valid_from" DESC LIMIT 1)`;

describe('money conversion into the reporting currency (R2.22)', () => {
  it('converts each amount at the latest rate on or before the record date, as a CTE of parameters', () => {
    const { sql, params, columns, currencyCheck } = run(
      { metrics: ['total_charge'], dimensions: [], filters: [] },
      CONVERT_TO_GBP,
    );
    expect(sql).toBe(
      [
        FX_CTE,
        `SELECT SUM((${CHARGE} * ${rate(CHARGE_CURRENCY)})) AS "total_charge"`,
        `FROM "records" "r"`,
        `WHERE "r"."entity_type_id" = $4`,
        `LIMIT 1000`,
      ].join('\n'),
    );
    expect(params).toEqual([...RATE_PARAMS, ACTIVITY_TYPE_ID]);
    expect(sql).not.toMatch(/tenant/);
    // The metric's fixed GBP format gives way to the reporting currency.
    expect(columns).toEqual([
      {
        key: 'total_charge',
        kind: 'metric',
        type: 'money',
        format: { kind: 'money' },
        currency: 'GBP',
      },
    ]);
    expect(currencyCheck?.sql).toBe(
      [
        FX_CTE,
        `SELECT "m"."currency", to_char(MIN("m"."on"), 'YYYY-MM-DD') AS "missing_from"`,
        `FROM (`,
        `  SELECT ${CHARGE_CURRENCY} AS "currency", ${RECORD_DATE} AS "on"`,
        `  FROM "records" "r"`,
        `  WHERE "r"."entity_type_id" = $4 AND ${CHARGE} IS NOT NULL AND ${rate(CHARGE_CURRENCY)} IS NULL`,
        `) "m"`,
        `GROUP BY 1`,
        `ORDER BY 1`,
      ].join('\n'),
    );
    expect(currencyCheck?.params).toEqual([...RATE_PARAMS, ACTIVITY_TYPE_ID]);
  });

  it('divides by the reporting currency rate when it is not the base currency', () => {
    const { sql, params, columns } = run(
      { metrics: ['total_charge', 'flagged_charge'], dimensions: [], filters: [] },
      { reportingCurrency: 'EUR', rates: RATES },
    );
    const converted = `(${CHARGE} * ${rate(CHARGE_CURRENCY)} / ${rate('$4')})`;
    expect(sql).toBe(
      [
        FX_CTE,
        `SELECT SUM(${converted}) AS "total_charge", SUM(${converted}) FILTER (WHERE ("r"."data"->>'flagged')::boolean = $6) AS "flagged_charge"`,
        `FROM "records" "r"`,
        `WHERE "r"."entity_type_id" = $5`,
        `LIMIT 1000`,
      ].join('\n'),
    );
    expect(params).toEqual([...RATE_PARAMS, 'EUR', ACTIVITY_TYPE_ID, true]);
    expect(columns.map((c) => c.currency)).toEqual(['EUR', 'EUR']);
  });

  it('checks the reporting currency rate too, and one unfiltered branch covers filtered metrics', () => {
    const { currencyCheck } = run(
      { metrics: ['total_charge', 'flagged_charge'], dimensions: [], filters: [] },
      { reportingCurrency: 'EUR', rates: RATES },
    );
    const own = rate(CHARGE_CURRENCY);
    expect(currencyCheck?.sql).toBe(
      [
        FX_CTE,
        `SELECT "m"."currency", to_char(MIN("m"."on"), 'YYYY-MM-DD') AS "missing_from"`,
        `FROM (`,
        `  SELECT CASE WHEN ${own} IS NULL THEN ${CHARGE_CURRENCY} ELSE $4 END AS "currency", ${RECORD_DATE} AS "on"`,
        `  FROM "records" "r"`,
        `  WHERE "r"."entity_type_id" = $5 AND ${CHARGE} IS NOT NULL AND (${own} IS NULL OR ${rate('$4')} IS NULL)`,
        `) "m"`,
        `GROUP BY 1`,
        `ORDER BY 1`,
      ].join('\n'),
    );
  });

  it('keeps the query scope and a filtered metric own filter in the check', () => {
    const { currencyCheck } = run(
      {
        metrics: ['flagged_charge'],
        dimensions: [],
        filters: [{ ref: 'activity.category', op: 'eq', value: 'a' }],
        time: { from: '2026-01-01', to: '2026-04-01' },
      },
      CONVERT_TO_GBP,
    );
    expect(currencyCheck?.sql).toContain(
      `WHERE "r"."entity_type_id" = $4 AND ("r"."data"->>'occurred_at')::timestamptz >= $5 AND ("r"."data"->>'occurred_at')::timestamptz < $6 AND "r"."data"->>'category' = $7 AND ${CHARGE} IS NOT NULL AND ${rate(CHARGE_CURRENCY)} IS NULL AND ("r"."data"->>'flagged')::boolean = $8`,
    );
    expect(currencyCheck?.params).toEqual([
      ...RATE_PARAMS,
      ACTIVITY_TYPE_ID,
      '2026-01-01',
      '2026-04-01',
      'a',
      true,
    ]);
  });

  it('converts at today for an entity type without a time field', () => {
    const { sql, params } = run(
      { metrics: ['total_balance'], dimensions: [], filters: [] },
      CONVERT_TO_GBP,
    );
    expect(sql).toBe(
      [
        FX_CTE,
        `SELECT SUM((("r"."data"->'balance'->>'amount')::numeric * ${rate(`"r"."data"->'balance'->>'currency'`, 'CURRENT_DATE')})) AS "total_balance"`,
        `FROM "records" "r"`,
        `WHERE "r"."entity_type_id" = $4`,
        `LIMIT 1000`,
      ].join('\n'),
    );
    expect(params).toEqual([...RATE_PARAMS, PARTY_TYPE_ID]);
  });

  it('places the CTE before a formula wrapper and converts avg, min and max but not counts', () => {
    const { sql, columns } = run(
      {
        metrics: ['average_charge', 'largest_charge', 'charged_count'],
        dimensions: [],
        filters: [],
      },
      CONVERT_TO_GBP,
    );
    expect(sql.split('\n')[0]).toBe(FX_CTE);
    expect(sql.split('\n')[1]).toMatch(/^SELECT \(\("q"\."total_charge"\)::numeric/);
    expect(sql).toContain('\nFROM (\n  SELECT ');
    expect(sql).toContain(`MAX((${CHARGE} * ${rate(CHARGE_CURRENCY)})) AS "largest_charge"`);
    expect(sql).toContain(`COUNT(${CHARGE}) AS "charged_count"`);
    expect(sql).toContain(`SUM((${CHARGE} * ${rate(CHARGE_CURRENCY)})) AS "total_charge"`);
    expect(columns.map((c) => [c.key, c.currency])).toEqual([
      ['average_charge', 'GBP'],
      ['largest_charge', 'GBP'],
      ['charged_count', undefined],
    ]);
  });

  it('needs no conversion when the field fixes the reporting currency', () => {
    const fixed = compile(
      { metrics: ['total_amount'], dimensions: [], filters: [] },
      model,
      postgresJsonbDialect,
      { currency: { reportingCurrency: 'EUR', rates: RATES } },
    );
    expect(fixed.sql).not.toContain('"fx"');
    expect(fixed.currencyCheck).toBeUndefined();
    expect(fixed.columns[0]?.currency).toBe('EUR');
  });

  it('converts a field with a fixed currency other than the reporting one', () => {
    const fixed = compile(
      { metrics: ['total_amount'], dimensions: [], filters: [] },
      model,
      postgresJsonbDialect,
      { currency: CONVERT_TO_GBP },
    );
    expect(fixed.sql.startsWith(FX_CTE)).toBe(true);
    expect(fixed.columns[0]).toMatchObject({ currency: 'GBP', format: { kind: 'money' } });
    expect(fixed.columns[0]?.format?.currency).toBeUndefined();
  });

  it('compiles no check when no metric aggregates money', () => {
    const counted = run(
      { metrics: ['activity_count'], dimensions: [], filters: [] },
      CONVERT_TO_GBP,
    );
    expect(counted.currencyCheck).toBeUndefined();
    expect(counted.sql).not.toContain('"fx"');
  });
});

describe('money split by currency without rates (R2.22)', () => {
  it('adds an implicit currency dimension to the grouping and points money columns at it', () => {
    const { sql, params, columns, currencyCheck } = run({
      metrics: ['total_charge', 'activity_count'],
      dimensions: ['activity.category'],
      filters: [],
      orderBy: [{ ref: 'total_charge', dir: 'desc' }],
    });
    expect(sql).toBe(
      [
        `SELECT "r"."data"->>'category' AS "activity.category", ${CHARGE_CURRENCY} AS "currency", SUM(${CHARGE}) AS "total_charge", COUNT(*) AS "activity_count"`,
        `FROM "records" "r"`,
        `WHERE "r"."entity_type_id" = $1`,
        `GROUP BY 1, 2`,
        `ORDER BY "total_charge" DESC`,
        `LIMIT 1000`,
      ].join('\n'),
    );
    expect(params).toEqual([ACTIVITY_TYPE_ID]);
    expect(currencyCheck).toBeUndefined();
    expect(columns).toEqual([
      { key: 'activity.category', kind: 'dimension', type: 'category' },
      { key: 'currency', kind: 'dimension', type: 'category', role: 'currency' },
      {
        key: 'total_charge',
        kind: 'metric',
        type: 'money',
        format: { kind: 'money' },
        currencyColumn: 'currency',
      },
      { key: 'activity_count', kind: 'metric', type: 'integer' },
    ]);
  });

  it('splits after the time bucket and carries the split into formulas', () => {
    const { sql, columns } = run({
      metrics: ['average_charge'],
      dimensions: [],
      filters: [],
      time: { from: '2026-01-01', to: '2026-04-01', grain: 'month' },
    });
    expect(sql).toContain(
      `SELECT date_trunc('month', ("r"."data"->>'occurred_at')::timestamptz) AS "time", ${CHARGE_CURRENCY} AS "currency", SUM(${CHARGE}) AS "total_charge", COUNT(*) AS "activity_count"`,
    );
    expect(sql).toContain('GROUP BY 1, 2');
    expect(columns.map((c) => c.key)).toEqual(['time', 'currency', 'average_charge']);
    expect(columns[2]).toMatchObject({
      currencyColumn: 'currency',
      format: { kind: 'money', decimals: 2 },
    });
  });

  it('splits with a reporting currency but no rate table', () => {
    const { columns } = run(
      { metrics: ['total_charge'], dimensions: [], filters: [] },
      { reportingCurrency: 'GBP' },
    );
    expect(columns.map((c) => c.key)).toEqual(['currency', 'total_charge']);
  });

  it('does not split a field whose currency is fixed', () => {
    const fixed = compile(
      { metrics: ['total_amount'], dimensions: [], filters: [] },
      model,
      postgresJsonbDialect,
    );
    expect(fixed.columns.map((c) => c.key)).toEqual(['total_amount']);
    expect(fixed.columns[0]?.currency).toBe('EUR');
  });

  it('refuses to split two money fields whose currencies may differ', () => {
    expect(() =>
      run({ metrics: ['total_charge', 'total_fee'], dimensions: [], filters: [] }),
    ).toThrow(SemanticQueryError);
    try {
      run({ metrics: ['total_charge', 'total_fee'], dimensions: [], filters: [] });
    } catch (e) {
      expect((e as SemanticQueryError).code).toBe('ambiguous_currency');
    }
    // With rates both convert, so the query is fine.
    expect(
      run({ metrics: ['total_charge', 'total_fee'], dimensions: [], filters: [] }, CONVERT_TO_GBP)
        .columns,
    ).toHaveLength(2);
  });
});

describe('missing-rate warnings (R2.23)', () => {
  it('name the currency and the earliest date without a rate', () => {
    expect(
      currencyWarnings([
        { currency: 'USD', missing_from: '2026-01-05' },
        { currency: 'EUR', missing_from: '2025-12-30' },
      ]),
    ).toEqual([
      {
        code: 'fx_rate_missing',
        currency: 'USD',
        missingFrom: '2026-01-05',
        message:
          'No USD rate on or before 2026-01-05: those amounts are left out of the converted total.',
      },
      {
        code: 'fx_rate_missing',
        currency: 'EUR',
        missingFrom: '2025-12-30',
        message:
          'No EUR rate on or before 2025-12-30: those amounts are left out of the converted total.',
      },
    ]);
  });
});
