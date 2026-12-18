import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryQueryCache } from '../src/semantic/query-cache';
import { HOST_A, startHarness, type Harness } from './harness';

/** R1.29: the result cache and its invalidation, observed through the HTTP API. */
let h: Harness;
let admin: string;
let viewer: string;
const cache = new MemoryQueryCache();

const party = {
  key: 'party',
  name: 'Party',
  fields: [
    { key: 'name', name: 'Name', type: 'text', required: true },
    { key: 'region', name: 'Region', type: 'category', options: { values: ['north', 'south'] } },
  ],
  naturalKey: ['name'],
};
const activity = {
  key: 'activity',
  name: 'Activity',
  fields: [
    { key: 'reference', name: 'Ref', type: 'text', required: true },
    { key: 'occurred_at', name: 'Occurred at', type: 'date', required: true },
    { key: 'amount', name: 'Amount', type: 'money', currency: 'GBP' },
    { key: 'party', name: 'Party', type: 'reference', referenceTo: 'party' },
  ],
  naturalKey: ['reference'],
  timeField: 'occurred_at',
};
const item = {
  key: 'item',
  name: 'Item',
  fields: [{ key: 'code', name: 'Code', type: 'text', required: true }],
  naturalKey: ['code'],
};
const restricted = {
  key: 'secret',
  name: 'Secret',
  fields: [{ key: 'code', name: 'Code', type: 'text', required: true }],
  naturalKey: ['code'],
  readPermission: 'audit.view',
};

const byRegion = {
  metrics: ['total_amount', 'activity_count'],
  dimensions: ['party.region'],
  orderBy: [{ ref: 'party.region', dir: 'asc' }],
};
const countOnly = { metrics: ['activity_count'] };

async function put(path: string, body: object): Promise<void> {
  const res = await h.as(HOST_A, admin).put(path).send(body);
  expect(res.status).toBe(200);
}

interface QueryBody {
  cache?: string;
  columns?: Record<string, unknown>[];
  rows?: Record<string, unknown>[];
  sql?: string;
}

async function query(body: object, suffix = ''): Promise<{ status: number; body: QueryBody }> {
  const res = await h.as(HOST_A, viewer).post(`/semantic/query${suffix}`).send(body);
  return { status: res.status, body: res.body as QueryBody };
}

function rowOf(body: QueryBody, region: string): Record<string, unknown> {
  const row = body.rows?.find((r) => r['party.region'] === region);
  if (!row) throw new Error(`no row for ${region}`);
  return row;
}

beforeAll(async () => {
  h = await startHarness({ cache });
  admin = await h.signIn(HOST_A, 'admin@tenant-a.local');
  viewer = await h.signIn(HOST_A, 'viewer@tenant-a.local');
  for (const type of [party, activity, item, restricted]) {
    expect((await h.as(HOST_A, admin).post('/entity-types').send(type)).status).toBe(201);
  }
  const parties = await h
    .as(HOST_A, admin)
    .post('/entity-types/party/records')
    .send({
      records: [
        { name: 'Alpha', region: 'north' },
        { name: 'Beta', region: 'south' },
      ],
    });
  expect(parties.status).toBe(201);
  const acts = await h
    .as(HOST_A, admin)
    .post('/entity-types/activity/records')
    .send({
      records: [
        {
          reference: 'A-1',
          occurred_at: '2026-01-05',
          amount: { amount: '100', currency: 'GBP' },
          party: 'Alpha',
        },
        {
          reference: 'A-2',
          occurred_at: '2026-02-02',
          amount: { amount: '25', currency: 'GBP' },
          party: 'Beta',
        },
      ],
    });
  expect(acts.status).toBe(201);
  expect(acts.body).toMatchObject({ created: 2, rejected: 0 });
  await put('/semantic/definitions/dimensions/party.region', {
    key: 'party.region',
    name: 'Region',
    entityType: 'party',
    field: 'region',
  });
  await put('/semantic/definitions/dimensions/secret.code', {
    key: 'secret.code',
    name: 'Code',
    entityType: 'secret',
    field: 'code',
  });
  await put('/semantic/definitions/metrics/total_amount', {
    key: 'total_amount',
    name: 'Total amount',
    entityType: 'activity',
    aggregation: 'sum',
    field: 'amount',
    format: { kind: 'money', currency: 'GBP' },
  });
  await put('/semantic/definitions/metrics/activity_count', {
    key: 'activity_count',
    name: 'Activities',
    entityType: 'activity',
    aggregation: 'count',
  });
});
afterAll(async () => {
  await h?.stop();
});

describe('semantic query result cache (R1.29)', () => {
  it('serves the second identical query from the cache with the same columns and rows', async () => {
    const first = await query(byRegion);
    expect(first.status).toBe(200);
    expect(first.body.cache).toBe('miss');
    expect(first.body.columns?.[1]).toMatchObject({ key: 'total_amount', type: 'money' });
    // Same query, keys spelled in another order, still the same cache entry.
    const second = await query({
      orderBy: [{ dir: 'asc', ref: 'party.region' }],
      dimensions: ['party.region'],
      metrics: ['total_amount', 'activity_count'],
    });
    expect(second.status).toBe(200);
    expect(second.body.cache).toBe('hit');
    expect(second.body.columns).toEqual(first.body.columns);
    expect(second.body.rows).toEqual(first.body.rows);
    expect(second.body.rows).toHaveLength(2);
  });

  it('misses after records are written to a queried entity type and shows the new rows', async () => {
    expect((await query(byRegion)).body.cache).toBe('hit');
    const write = await h
      .as(HOST_A, admin)
      .post('/entity-types/activity/records')
      .send({
        records: [
          {
            reference: 'A-3',
            occurred_at: '2026-02-10',
            amount: { amount: '5', currency: 'GBP' },
            party: 'Beta',
          },
        ],
      });
    expect(write.status).toBe(201);
    const after = await query(byRegion);
    expect(after.body.cache).toBe('miss');
    const south = rowOf(after.body, 'south');
    expect(Number(south['total_amount'])).toBe(30);
    expect(Number(south['activity_count'])).toBe(2);
    expect((await query(byRegion)).body.cache).toBe('hit');
  });

  it('a write to a joined entity type invalidates too', async () => {
    expect((await query(byRegion)).body.cache).toBe('hit');
    const write = await h
      .as(HOST_A, admin)
      .post('/entity-types/party/records')
      .send({ records: [{ name: 'Gamma', region: 'north' }] });
    expect(write.status).toBe(201);
    expect((await query(byRegion)).body.cache).toBe('miss');
  });

  it('a write to an unrelated entity type leaves the entry alone', async () => {
    expect((await query(countOnly)).body.cache).toBe('miss');
    expect((await query(countOnly)).body.cache).toBe('hit');
    const write = await h
      .as(HOST_A, admin)
      .post('/entity-types/item/records')
      .send({ records: [{ code: 'I-1' }] });
    expect(write.status).toBe(201);
    expect((await query(countOnly)).body.cache).toBe('hit');
    // A rejected-only write changes nothing either.
    const rejected = await h
      .as(HOST_A, admin)
      .post('/entity-types/activity/records')
      .send({ records: [{ occurred_at: '2026-03-01' }] });
    expect(rejected.status).toBe(201);
    expect(rejected.body).toMatchObject({ created: 0, merged: 0, rejected: 1 });
    expect((await query(countOnly)).body.cache).toBe('hit');
  });

  it('a changed metric definition invalidates every query', async () => {
    expect((await query(countOnly)).body.cache).toBe('hit');
    expect((await query(byRegion)).body.cache).toBe('hit');
    await put('/semantic/definitions/metrics/total_amount', {
      key: 'total_amount',
      name: 'Largest amount',
      entityType: 'activity',
      aggregation: 'max',
      field: 'amount',
      format: { kind: 'money', currency: 'GBP' },
    });
    const after = await query(byRegion);
    expect(after.body.cache).toBe('miss');
    expect(Number(rowOf(after.body, 'south')['total_amount'])).toBe(25);
    expect((await query(countOnly)).body.cache).toBe('miss');
  });

  it('explain bypasses the cache; refused and invalid queries are never cached', async () => {
    expect((await query(countOnly)).body.cache).toBe('hit');
    const explained = await query(countOnly, '?explain=true');
    expect(explained.status).toBe(200);
    expect(explained.body.cache).toBe('bypass');
    expect(explained.body.sql).toMatch(/entity_type_id/);
    const before = cache.size;
    expect((await query({ dimensions: ['secret.code'] })).status).toBe(403);
    expect((await query({ metrics: ['ghost'] })).status).toBe(400);
    expect((await query({})).status).toBe(400);
    expect(cache.size).toBe(before);
  });
});
