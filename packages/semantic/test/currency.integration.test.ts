import { startTestDatabase, type TestDatabase } from '@tessera/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  compile,
  currencyWarnings,
  postgresJsonbDialect,
  type CurrencyOptions,
  type SemanticQuery,
} from '../src';
import { ACTIVITY_TYPE_ID } from './fixture';
import { CONVERT_TO_GBP, currencyModel, RATES } from './currency-fixture';

/**
 * Runs converted and split money queries against Postgres (Spec 02, R2.22 and R2.23). Rates:
 * EUR 0.85 from 2026-01-01 and 0.80 from 2026-02-01, USD 0.75 from 2026-03-01, GBP base.
 */
let tdb: TestDatabase;
const TENANT = '55555555-5555-4555-8555-555555555555';

const charge = (amount: string, currency: string) => ({ amount, currency });

beforeAll(async () => {
  tdb = await startTestDatabase();
  await tdb.admin`INSERT INTO tenants (id, slug, name) VALUES (${TENANT}::uuid, 'money', 'Money')`;
  const placeholder = {
    key: 'x',
    name: 'X',
    fields: [{ key: 'k', name: 'K', type: 'text' }],
    naturalKey: ['k'],
  };
  await tdb.admin`INSERT INTO entity_types (id, tenant_id, key, name, definition) VALUES
    (${ACTIVITY_TYPE_ID}::uuid, ${TENANT}::uuid, 'activity', 'Activity', ${tdb.admin.json(placeholder)})`;
  const rows: Record<string, unknown>[] = [
    // EUR before the first EUR rate: left out, warned about.
    { occurred_at: '2025-12-31T09:00:00Z', category: 'a', charge: charge('100.00', 'EUR') },
    // GBP is the base: always 1, but EUR reporting has no EUR rate on this date.
    { occurred_at: '2025-12-30T09:00:00Z', category: 'b', charge: charge('5.00', 'GBP') },
    {
      occurred_at: '2026-01-10T09:00:00Z',
      category: 'a',
      flagged: true,
      charge: charge('100.00', 'EUR'),
    },
    { occurred_at: '2026-02-10T09:00:00Z', category: 'a', charge: charge('100.00', 'EUR') },
    { occurred_at: '2026-02-15T09:00:00Z', category: 'b', charge: charge('50.00', 'GBP') },
    // USD before its first rate: left out, warned about.
    { occurred_at: '2026-01-20T09:00:00Z', category: 'b', charge: charge('10.00', 'USD') },
    {
      occurred_at: '2026-03-05T09:00:00Z',
      category: 'b',
      flagged: true,
      charge: charge('20.00', 'USD'),
    },
    // No charge at all: neither summed nor warned about.
    { occurred_at: '2026-03-06T09:00:00Z', category: 'b' },
  ];
  for (const data of rows) {
    await tdb.admin`INSERT INTO records (tenant_id, entity_type_id, data, natural_key_hash) VALUES (${TENANT}::uuid, ${ACTIVITY_TYPE_ID}::uuid, ${tdb.admin.json(data as never)}, md5(random()::text))`;
  }
});

afterAll(async () => {
  await tdb?.stop();
});

async function query(q: SemanticQuery, currency?: CurrencyOptions) {
  const compiled = compile(q, currencyModel, postgresJsonbDialect, currency ? { currency } : {});
  const rows = await tdb.admin.unsafe(compiled.sql, compiled.params as never[]);
  const check = compiled.currencyCheck
    ? await tdb.admin.unsafe(compiled.currencyCheck.sql, compiled.currencyCheck.params as never[])
    : [];
  return { rows, warnings: currencyWarnings(check), columns: compiled.columns };
}

describe('currency-aware money aggregation against Postgres', () => {
  it('converts into the base currency and leaves out amounts without a rate', async () => {
    const { rows, warnings } = await query(
      { metrics: ['total_charge', 'flagged_charge'], dimensions: [], filters: [] },
      CONVERT_TO_GBP,
    );
    // 85 (EUR 100 at 0.85) + 80 (EUR 100 at 0.80) + 50 + 5 (GBP) + 15 (USD 20 at 0.75).
    expect(Number(rows[0]?.['total_charge'])).toBeCloseTo(235, 6);
    expect(Number(rows[0]?.['flagged_charge'])).toBeCloseTo(100, 6);
    expect(warnings.map((w) => [w.currency, w.missingFrom])).toEqual([
      ['EUR', '2025-12-31'],
      ['USD', '2026-01-20'],
    ]);
  });

  it('converts into a reporting currency other than the base through both rates', async () => {
    const { rows, warnings } = await query(
      { metrics: ['total_charge'], dimensions: [], filters: [] },
      { reportingCurrency: 'EUR', rates: RATES },
    );
    // EUR 100 + EUR 100 + GBP 50 / 0.80 + USD 20 * 0.75 / 0.80; nothing dated before 2026 has a EUR rate.
    expect(Number(rows[0]?.['total_charge'])).toBeCloseTo(281.25, 6);
    expect(warnings.map((w) => [w.currency, w.missingFrom])).toEqual([
      ['EUR', '2025-12-30'],
      ['USD', '2026-01-20'],
    ]);
  });

  it('warns only about the query scope', async () => {
    const { rows, warnings } = await query(
      {
        metrics: ['total_charge'],
        dimensions: ['activity.category'],
        filters: [{ ref: 'activity.category', op: 'eq', value: 'b' }],
        time: { from: '2026-02-01', to: '2026-04-01' },
      },
      CONVERT_TO_GBP,
    );
    expect(rows).toHaveLength(1);
    expect(Number(rows[0]?.['total_charge'])).toBeCloseTo(65, 6);
    expect(warnings).toEqual([]);
  });

  it('splits by currency without a rate table', async () => {
    const { rows } = await query({
      metrics: ['total_charge'],
      dimensions: ['activity.category'],
      filters: [],
      orderBy: [
        { ref: 'activity.category', dir: 'asc' },
        { ref: 'currency', dir: 'asc' },
      ],
    });
    const total = (v: unknown) => (v === null ? null : Number(v));
    // The record without a charge forms its own group with no currency and no total.
    expect(
      rows.map((r) => [r['activity.category'], r['currency'], total(r['total_charge'])]),
    ).toEqual([
      ['a', 'EUR', 300],
      ['b', 'GBP', 55],
      ['b', 'USD', 30],
      ['b', null, null],
    ]);
  });
});
