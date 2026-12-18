import { startTestDatabase, type TestDatabase } from '@tessera/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compile, postgresJsonbDialect, type SemanticQuery } from '../src';
import { ACTIVITY_TYPE_ID, model, PARTY_TYPE_ID } from './fixture';

/**
 * Runs compiled SQL against the migrated `records` table (R1.27). Rows are inserted as the
 * superuser so the fixture can use fixed ids; the compiler itself never names tenants.
 */
let tdb: TestDatabase;
const TENANT = '33333333-3333-4333-8333-333333333333';
const PARTY_NORTH = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PARTY_SOUTH = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

async function insert(
  entityTypeId: string,
  id: string | null,
  data: Record<string, unknown>,
): Promise<void> {
  if (id) {
    await tdb.admin`INSERT INTO records (id, tenant_id, entity_type_id, data, natural_key_hash) VALUES (${id}::uuid, ${TENANT}::uuid, ${entityTypeId}::uuid, ${tdb.admin.json(data)}, md5(random()::text))`;
  } else {
    await tdb.admin`INSERT INTO records (tenant_id, entity_type_id, data, natural_key_hash) VALUES (${TENANT}::uuid, ${entityTypeId}::uuid, ${tdb.admin.json(data)}, md5(random()::text))`;
  }
}

function query(q: SemanticQuery) {
  const compiled = compile(q, model, postgresJsonbDialect);
  return tdb.admin.unsafe(compiled.sql, compiled.params as never[]);
}

beforeAll(async () => {
  tdb = await startTestDatabase();
  await tdb.admin`INSERT INTO tenants (id, slug, name) VALUES (${TENANT}::uuid, 'semantic', 'Semantic'), ('44444444-4444-4444-8444-444444444444', 'other', 'Other')`;
  const placeholder = {
    key: 'x',
    name: 'X',
    fields: [{ key: 'k', name: 'K', type: 'text' }],
    naturalKey: ['k'],
  };
  await tdb.admin`INSERT INTO entity_types (id, tenant_id, key, name, definition) VALUES
    (${ACTIVITY_TYPE_ID}::uuid, ${TENANT}::uuid, 'activity', 'Activity', ${tdb.admin.json(placeholder)}),
    (${PARTY_TYPE_ID}::uuid, ${TENANT}::uuid, 'party', 'Party', ${tdb.admin.json(placeholder)})`;
  await insert(PARTY_TYPE_ID, PARTY_NORTH, { name: 'Northern Co', region: 'north' });
  await insert(PARTY_TYPE_ID, PARTY_SOUTH, { name: 'Southern Ltd', region: 'south' });
  const rows: Record<string, unknown>[] = [
    {
      occurred_at: '2026-01-05T10:00:00Z',
      due_on: '2026-01-20',
      amount: { amount: '100.00', currency: 'EUR' },
      weight: { value: '2.5', unit: 'kg' },
      items: 2,
      rate: '0.10',
      note: 'first 50% off',
      category: 'a',
      flagged: true,
      counterparty: PARTY_NORTH,
    },
    {
      occurred_at: '2026-01-20T10:00:00Z',
      due_on: '2026-02-01',
      amount: { amount: '50.00', currency: 'EUR' },
      weight: { value: '1.0', unit: 'kg' },
      items: 4,
      rate: '0.20',
      note: 'second',
      category: 'a',
      flagged: false,
      counterparty: PARTY_SOUTH,
    },
    {
      occurred_at: '2026-02-03T10:00:00Z',
      due_on: '2026-02-10',
      amount: { amount: '30.00', currency: 'EUR' },
      weight: { value: '4.0', unit: 'kg' },
      items: 6,
      rate: '0.05',
      note: 'third',
      category: 'b',
      flagged: true,
      counterparty: PARTY_NORTH,
    },
    {
      occurred_at: '2026-03-15T10:00:00Z',
      due_on: '2026-03-20',
      amount: { amount: '20.00', currency: 'EUR' },
      items: 8,
      rate: '0.30',
      category: 'b',
      flagged: false,
    },
  ];
  for (const row of rows) await insert(ACTIVITY_TYPE_ID, null, row);
  // A row of another tenant with the same entity type id: RLS is the parent's job, the compiler
  // must simply never name tenants. It is excluded here only by the time range of the assertions
  // that would otherwise see it.
  await tdb.admin`INSERT INTO records (tenant_id, entity_type_id, data, natural_key_hash) VALUES ('44444444-4444-4444-8444-444444444444', ${PARTY_TYPE_ID}::uuid, '{"name":"Other"}', 'other')`;
});

afterAll(async () => {
  await tdb?.stop();
});

describe('PostgresJsonbDialect against Postgres', () => {
  it('sums money by category and counts rows', async () => {
    const rows = await query({
      metrics: ['total_amount', 'activity_count', 'avg_items'],
      dimensions: ['activity.category'],
      filters: [],
      orderBy: [{ ref: 'activity.category', dir: 'asc' }],
    });
    expect(rows).toEqual([
      {
        'activity.category': 'a',
        total_amount: '150.00',
        activity_count: '2',
        avg_items: '3.0000000000000000',
      },
      {
        'activity.category': 'b',
        total_amount: '50.00',
        activity_count: '2',
        avg_items: '7.0000000000000000',
      },
    ]);
  });

  it('buckets by month within an exclusive upper bound', async () => {
    const rows = await query({
      metrics: ['total_amount'],
      dimensions: [],
      filters: [],
      time: { from: '2026-01-01', to: '2026-03-01', grain: 'month' },
      orderBy: [{ ref: 'time', dir: 'asc' }],
    });
    expect(
      rows.map((r) => [new Date(r['time'] as string).toISOString().slice(0, 7), r['total_amount']]),
    ).toEqual([
      ['2026-01', '150.00'],
      ['2026-02', '30.00'],
    ]);
  });

  it('groups by a dimension on a joined entity type', async () => {
    const rows = await query({
      metrics: ['total_amount', 'activity_count'],
      dimensions: ['party.region'],
      filters: [],
      orderBy: [{ ref: 'party.region', dir: 'asc' }],
    });
    expect(rows).toEqual([
      { 'party.region': 'north', total_amount: '130.00', activity_count: '2' },
      { 'party.region': 'south', total_amount: '50.00', activity_count: '1' },
      { 'party.region': null, total_amount: '20.00', activity_count: '1' },
    ]);
  });

  it('evaluates formula metrics and filters on them', async () => {
    const rows = await query({
      metrics: ['avg_amount', 'flagged_share'],
      dimensions: ['activity.category'],
      filters: [{ ref: 'avg_amount', op: 'gt', value: 30 }],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.['activity.category']).toBe('a');
    expect(Number(rows[0]?.['avg_amount'])).toBeCloseTo(75);
    expect(Number(rows[0]?.['flagged_share'])).toBeCloseTo(66.67, 1);
  });

  it('applies every filter operator against real data', async () => {
    const count = async (filters: SemanticQuery['filters']) => {
      const rows = await query({ metrics: ['activity_count'], dimensions: [], filters });
      return Number(rows[0]?.['activity_count']);
    };
    expect(await count([{ ref: 'activity.category', op: 'in', value: ['a'] }])).toBe(2);
    expect(await count([{ ref: 'activity.note', op: 'contains', value: '50%' }])).toBe(1);
    expect(await count([{ ref: 'activity.note', op: 'contains', value: '_' }])).toBe(0);
    expect(await count([{ ref: 'activity.counterparty', op: 'is_null' }])).toBe(1);
    expect(await count([{ ref: 'activity.items', op: 'between', value: [4, 6] }])).toBe(2);
    expect(await count([{ ref: 'activity.due_on', op: 'lt', value: '2026-02-01' }])).toBe(1);
    expect(await count([{ ref: 'activity.flagged', op: 'eq', value: true }])).toBe(2);
    expect(await count([{ ref: 'activity.counterparty', op: 'eq', value: PARTY_NORTH }])).toBe(2);
    expect(await count([{ ref: 'activity_count', op: 'gte', value: 10 }])).toBe(NaN);
  });

  it('filters aggregates with HAVING and min/max over quantity and decimal', async () => {
    const rows = await query({
      metrics: ['min_rate', 'max_weight', 'party_count'],
      dimensions: ['activity.category'],
      filters: [{ ref: 'party_count', op: 'gte', value: 2 }],
    });
    expect(rows).toEqual([
      { 'activity.category': 'a', min_rate: '0.10', max_weight: '2.5', party_count: '2' },
    ]);
  });
});
