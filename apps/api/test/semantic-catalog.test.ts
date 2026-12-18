/**
 * `GET /semantic/catalog` (T4.1, R4.6): what the page builder's query builder may offer, per
 * tenant and per caller, and proof that every entry is a query `POST /semantic/query` accepts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FilterOp, SemanticCatalog } from '@tessera/semantic';
import { HOST_A, HOST_B, startHarness, type Harness } from './harness';

let h: Harness;
let adminA: string;
let viewerA: string;
let adminB: string;
let noRolesA: string;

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
const restricted = {
  key: 'secret',
  name: 'Secret',
  fields: [{ key: 'code', name: 'Code', type: 'text', required: true }],
  naturalKey: ['code'],
  readPermission: 'audit.view',
};

/** A value of the right shape and type for `op` on a dimension of `type`, so the SQL runs. */
function sampleFor(type: string, op: FilterOp): { value?: unknown } {
  const one = type === 'date' || type === 'timestamp' ? '2026-01-15' : 'x';
  switch (op) {
    case 'is_null':
    case 'is_not_null':
      return {};
    case 'in':
      return { value: [one] };
    case 'between':
      return { value: ['2026-01-01', '2026-02-01'] };
    default:
      return { value: one };
  }
}

async function put(host: string, cookie: string, path: string, body: object): Promise<void> {
  const res = await h.as(host, cookie).put(path).send(body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

beforeAll(async () => {
  h = await startHarness();
  adminA = await h.signIn(HOST_A, 'admin@tenant-a.local');
  viewerA = await h.signIn(HOST_A, 'viewer@tenant-a.local');
  adminB = await h.signIn(HOST_B, 'admin@tenant-b.local');
  for (const type of [party, activity, restricted]) {
    expect((await h.as(HOST_A, adminA).post('/entity-types').send(type)).status).toBe(201);
  }
  expect((await h.as(HOST_B, adminB).post('/entity-types').send(party)).status).toBe(201);
  const dims = [
    ['party.region', 'Region', 'party', 'region'],
    ['party.name', 'Party name', 'party', 'name'],
    ['activity.occurred_at', 'Occurred at', 'activity', 'occurred_at'],
    ['activity.reference', 'Reference', 'activity', 'reference'],
    ['secret.code', 'Code', 'secret', 'code'],
  ] as const;
  for (const [key, name, entityType, field] of dims) {
    await put(HOST_A, adminA, `/semantic/definitions/dimensions/${key}`, {
      key,
      name,
      entityType,
      field,
    });
  }
  await put(HOST_A, adminA, '/semantic/definitions/metrics/total_amount', {
    key: 'total_amount',
    name: 'Total amount',
    entityType: 'activity',
    aggregation: 'sum',
    field: 'amount',
    format: { kind: 'money', currency: 'GBP' },
  });
  await put(HOST_A, adminA, '/semantic/definitions/metrics/activity_count', {
    key: 'activity_count',
    name: 'Activities',
    entityType: 'activity',
    aggregation: 'count',
  });
  await put(HOST_A, adminA, '/semantic/definitions/metrics/avg_amount', {
    key: 'avg_amount',
    name: 'Average amount',
    formula: 'total_amount / activity_count',
    format: { kind: 'money', currency: 'GBP' },
  });
  await put(HOST_A, adminA, '/semantic/definitions/metrics/secret_count', {
    key: 'secret_count',
    name: 'Codes',
    entityType: 'secret',
    aggregation: 'count',
  });
  await put(HOST_B, adminB, '/semantic/definitions/dimensions/party.label', {
    key: 'party.label',
    name: 'Label',
    entityType: 'party',
    field: 'name',
  });
  const created = await h
    .as(HOST_A, adminA)
    .post('/users')
    .send({ email: 'nobody@tenant-a.local', password: 'nobody-password', roleIds: [] });
  expect(created.status).toBe(201);
  noRolesA = await h.signIn(HOST_A, 'nobody@tenant-a.local', 'nobody-password');
});
afterAll(async () => {
  await h?.stop();
});

async function catalogOf(host: string, cookie: string): Promise<SemanticCatalog> {
  const res = await h.as(host, cookie).get('/semantic/catalog');
  expect(res.status).toBe(200);
  return res.body as SemanticCatalog;
}

describe('GET /semantic/catalog (R4.6)', () => {
  it('lists metrics, dimensions reached through relations, time dimensions and grains', async () => {
    const catalog = await catalogOf(HOST_A, viewerA);
    expect(catalog.metrics.map((m) => m.key)).toEqual([
      'activity_count',
      'avg_amount',
      'total_amount',
    ]);
    const total = catalog.metrics.find((m) => m.key === 'total_amount');
    expect(total).toMatchObject({
      name: 'Total amount',
      format: { kind: 'money', currency: 'GBP' },
    });
    expect(total?.compatible.dimensions).toContainEqual({
      key: 'party.region',
      via: { field: 'party', label: 'Party' },
    });
    expect(total?.compatible.dimensions).toContainEqual({ key: 'activity.reference' });
    expect(total?.compatible.timeDimensions).toEqual([{ key: 'activity.occurred_at' }]);
    expect(total?.compatible.defaultTime).toBe(true);
    expect(catalog.dimensions.find((d) => d.key === 'activity.occurred_at')).toMatchObject({
      label: 'Occurred at',
      type: 'date',
      time: true,
    });
    expect(catalog.timeGrains).toEqual(['day', 'week', 'month', 'quarter', 'year']);
  });

  it('leaves out entity types the caller may not read', async () => {
    const viewer = await catalogOf(HOST_A, viewerA);
    expect(viewer.dimensions.map((d) => d.key)).not.toContain('secret.code');
    expect(viewer.metrics.map((m) => m.key)).not.toContain('secret_count');
    const admin = await catalogOf(HOST_A, adminA);
    expect(admin.dimensions.map((d) => d.key)).toContain('secret.code');
    expect(admin.metrics.map((m) => m.key)).toContain('secret_count');
  });

  it('every entry, used in a minimal query, is accepted by POST /semantic/query', async () => {
    for (const cookie of [viewerA, adminA]) {
      const catalog = await catalogOf(HOST_A, cookie);
      const time = { from: '2026-01-01', to: '2026-03-01' };
      const queries: object[] = [];
      const roots = [
        ...catalog.metrics.map((m) => ({ base: { metrics: [m.key] }, compatible: m.compatible })),
        ...catalog.dimensions.map((d) => ({
          base: { dimensions: [d.key] },
          compatible: d.compatible,
        })),
      ];
      for (const { base, compatible } of roots) {
        const dimensions = 'dimensions' in base ? base.dimensions : [];
        queries.push(base);
        for (const d of compatible.dimensions)
          queries.push({ ...base, dimensions: [...dimensions, d.key] });
        for (const d of compatible.timeDimensions)
          for (const grain of catalog.timeGrains)
            queries.push({ ...base, time: { ...time, field: d.key, grain } });
        if (compatible.defaultTime) queries.push({ ...base, time });
        for (const d of catalog.dimensions.filter((x) =>
          compatible.dimensions.some((c) => c.key === x.key),
        ))
          for (const op of d.filterOperators)
            queries.push({
              ...base,
              filters: [{ ref: d.key, op, ...sampleFor(d.type, op) }],
            });
      }
      expect(queries.length).toBeGreaterThan(50);
      // A few hundred requests: send them in batches so the test stays quick under a loaded run.
      for (let i = 0; i < queries.length; i += 25) {
        const batch = queries.slice(i, i + 25);
        const answers = await Promise.all(
          batch.map((query) => h.as(HOST_A, cookie).post('/semantic/query').send(query)),
        );
        answers.forEach((res, n) =>
          expect(res.status, `${JSON.stringify(batch[n])} -> ${JSON.stringify(res.body)}`).toBe(
            200,
          ),
        );
      }
    }
  }, 180_000);

  it('never shows another tenant', async () => {
    const b = await catalogOf(HOST_B, adminB);
    expect(b.metrics).toEqual([]);
    expect(b.dimensions.map((d) => d.key)).toEqual(['party.label']);
    const a = await catalogOf(HOST_A, adminA);
    expect(a.dimensions.map((d) => d.key)).not.toContain('party.label');
  });

  it('is refused without semantic.query', async () => {
    const res = await h.as(HOST_A, noRolesA).get('/semantic/catalog');
    expect(res.status).toBe(403);
  });
});
