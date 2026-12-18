import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HOST_A, HOST_B, startHarness, type Harness } from './harness';

let h: Harness;
let adminA: string;
let viewerA: string;
let adminB: string;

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
    { key: 'items', name: 'Items', type: 'integer' },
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

beforeAll(async () => {
  h = await startHarness();
  adminA = await h.signIn(HOST_A, 'admin@tenant-a.local');
  viewerA = await h.signIn(HOST_A, 'viewer@tenant-a.local');
  adminB = await h.signIn(HOST_B, 'admin@tenant-b.local');
  for (const type of [party, activity, restricted]) {
    expect((await h.as(HOST_A, adminA).post('/entity-types').send(type)).status).toBe(201);
  }
  expect((await h.as(HOST_B, adminB).post('/entity-types').send(party)).status).toBe(201);
  const parties = await h
    .as(HOST_A, adminA)
    .post('/entity-types/party/records')
    .send({
      records: [
        { name: 'Alpha', region: 'north' },
        { name: 'Beta', region: 'south' },
      ],
    });
  expect(parties.status).toBe(201);
  const rows = [
    ['A-1', '2026-01-05', '100', '2', 'Alpha'],
    ['A-2', '2026-01-20', '50', '1', 'Alpha'],
    ['A-3', '2026-02-02', '25', '5', 'Beta'],
    ['A-4', '2026-02-10', '', '1', 'Beta'],
  ];
  const acts = await h
    .as(HOST_A, adminA)
    .post('/entity-types/activity/records')
    .send({
      records: rows.map(([reference, occurred_at, amount, items, p]) => ({
        reference,
        occurred_at,
        ...(amount ? { amount: { amount, currency: 'GBP' } } : {}),
        items,
        party: p,
      })),
    });
  expect(acts.status).toBe(201);
  expect(acts.body.rejections).toEqual([]);
  expect(acts.body).toMatchObject({ created: 4, rejected: 0 });
  await h
    .as(HOST_B, adminB)
    .post('/entity-types/party/records')
    .send({ records: [{ name: 'Other', region: 'north' }] });
});
afterAll(async () => {
  await h?.stop();
});

describe('semantic definitions (R1.25)', () => {
  it('saves dimensions and metrics only when the model still builds', async () => {
    const dim = await h
      .as(HOST_A, adminA)
      .put('/semantic/definitions/dimensions/party.region')
      .send({ key: 'party.region', name: 'Region', entityType: 'party', field: 'region' });
    expect(dim.status).toBe(200);
    expect(dim.body).toMatchObject({ kind: 'dimension', key: 'party.region', version: 1 });
    expect(
      (
        await h
          .as(HOST_A, adminA)
          .put('/semantic/definitions/dimensions/activity.occurred_at')
          .send({
            key: 'activity.occurred_at',
            name: 'Occurred at',
            entityType: 'activity',
            field: 'occurred_at',
          })
      ).status,
    ).toBe(200);
    expect(
      (
        await h
          .as(HOST_A, adminA)
          .put('/semantic/definitions/metrics/total_amount')
          .send({
            key: 'total_amount',
            name: 'Total amount',
            entityType: 'activity',
            aggregation: 'sum',
            field: 'amount',
            format: { kind: 'money', currency: 'GBP' },
          })
      ).status,
    ).toBe(200);
    expect(
      (
        await h.as(HOST_A, adminA).put('/semantic/definitions/metrics/activity_count').send({
          key: 'activity_count',
          name: 'Activities',
          entityType: 'activity',
          aggregation: 'count',
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await h
          .as(HOST_A, adminA)
          .put('/semantic/definitions/metrics/avg_amount')
          .send({
            key: 'avg_amount',
            name: 'Average',
            formula: 'total_amount / activity_count',
            format: { kind: 'money', currency: 'GBP' },
          })
      ).status,
    ).toBe(200);

    const badField = await h.as(HOST_A, adminA).put('/semantic/definitions/metrics/nope').send({
      key: 'nope',
      name: 'Nope',
      entityType: 'activity',
      aggregation: 'sum',
      field: 'missing',
    });
    expect(badField.status).toBe(400);
    expect(badField.body.details.issues[0].path).toBe('unknown_field');
    const badFormula = await h
      .as(HOST_A, adminA)
      .put('/semantic/definitions/metrics/broken')
      .send({ key: 'broken', name: 'Broken', formula: 'total_amount / ghost' });
    expect(badFormula.status).toBe(400);
    const wrongKey = await h
      .as(HOST_A, adminA)
      .put('/semantic/definitions/metrics/x')
      .send({ key: 'y', name: 'Y', entityType: 'activity', aggregation: 'count' });
    expect(wrongKey.status).toBe(400);
    expect(
      (
        await h
          .as(HOST_A, viewerA)
          .put('/semantic/definitions/metrics/v')
          .send({ key: 'v', name: 'V', entityType: 'activity', aggregation: 'count' })
      ).status,
    ).toBe(403);
  });

  it('lists definitions and the built model; a metric a formula needs cannot be deleted', async () => {
    const list = await h.as(HOST_A, viewerA).get('/semantic/definitions/metrics');
    expect(list.body.map((d: { key: string }) => d.key)).toEqual([
      'activity_count',
      'avg_amount',
      'total_amount',
    ]);
    const model = await h.as(HOST_A, viewerA).get('/semantic/model');
    expect(model.body.relations).toEqual([
      { fromEntity: 'activity', field: 'party', toEntity: 'party' },
    ]);
    expect(model.body.entityTypes.map((t: { key: string }) => t.key).sort()).toEqual([
      'activity',
      'party',
      'secret',
    ]);
    expect(
      (await h.as(HOST_A, adminA).delete('/semantic/definitions/metrics/total_amount')).status,
    ).toBe(400);
    expect((await h.as(HOST_B, adminB).get('/semantic/definitions')).body).toEqual([]);
  });
});

describe('semantic query (R1.26, R1.27, R1.28)', () => {
  it('aggregates across a reference join with column metadata', async () => {
    const res = await h
      .as(HOST_A, viewerA)
      .post('/semantic/query?explain=true')
      .send({
        metrics: ['total_amount', 'activity_count', 'avg_amount'],
        dimensions: ['party.region'],
        orderBy: [{ ref: 'party.region', dir: 'asc' }],
      });
    expect(res.status).toBe(200);
    expect(res.body.columns).toEqual([
      { key: 'party.region', kind: 'dimension', type: 'category' },
      {
        key: 'total_amount',
        kind: 'metric',
        type: 'money',
        currency: 'GBP',
        format: { kind: 'money', currency: 'GBP' },
      },
      { key: 'activity_count', kind: 'metric', type: 'integer' },
      {
        key: 'avg_amount',
        kind: 'metric',
        type: 'money',
        currency: 'GBP',
        format: { kind: 'money', currency: 'GBP' },
      },
    ]);
    expect(res.body.rows).toHaveLength(2);
    const [north, south] = res.body.rows;
    expect(north['party.region']).toBe('north');
    expect(Number(north.total_amount)).toBe(150);
    expect(Number(north.activity_count)).toBe(2);
    expect(Number(north.avg_amount)).toBe(75);
    expect(south['party.region']).toBe('south');
    expect(Number(south.total_amount)).toBe(25);
    expect(Number(south.activity_count)).toBe(2);
    expect(res.body.sql).toMatch(/entity_type_id/);
    expect(res.body.sql).not.toMatch(/tenant_id/);
  });

  it('buckets by time grain and filters', async () => {
    const res = await h
      .as(HOST_A, viewerA)
      .post('/semantic/query')
      .send({
        metrics: ['activity_count'],
        time: { from: '2026-01-01', to: '2026-03-01', grain: 'month' },
        filters: [{ ref: 'party.region', op: 'eq', value: 'north' }],
      });
    expect(res.status).toBe(200);
    expect(res.body.rows).toHaveLength(1);
    expect(res.body.rows[0].time).toMatch(/^2026-01-01/);
    expect(Number(res.body.rows[0].activity_count)).toBe(2);
    expect(res.body.sql).toBeUndefined();
  });

  it('binds an in filter as one array parameter (the page filter shape)', async () => {
    const res = await h
      .as(HOST_A, viewerA)
      .post('/semantic/query')
      .send({
        metrics: ['activity_count'],
        filters: [{ ref: 'party.region', op: 'in', value: ['north', 'west'] }],
      });
    expect(res.status).toBe(200);
    expect(Number(res.body.rows[0].activity_count)).toBe(2);
  });

  it('refuses unknown objects, bad shapes and entity types the user may not read', async () => {
    const unknown = await h
      .as(HOST_A, viewerA)
      .post('/semantic/query')
      .send({ metrics: ['ghost'] });
    expect(unknown.status).toBe(400);
    expect(unknown.body.details.issues[0].path).toBe('unknown_metric');
    expect((await h.as(HOST_A, viewerA).post('/semantic/query').send({})).status).toBe(400);
    expect(
      (
        await h
          .as(HOST_A, adminA)
          .put('/semantic/definitions/dimensions/secret.code')
          .send({ key: 'secret.code', name: 'Code', entityType: 'secret', field: 'code' })
      ).status,
    ).toBe(200);
    const forbidden = await h
      .as(HOST_A, viewerA)
      .post('/semantic/query')
      .send({ dimensions: ['secret.code'] });
    expect(forbidden.status).toBe(403);
    expect(
      (
        await h
          .as(HOST_A, adminA)
          .post('/semantic/query')
          .send({ dimensions: ['secret.code'] })
      ).status,
    ).toBe(200);
  });

  it('never sees another tenant: tenant B has no definitions and no rows', async () => {
    expect(
      (
        await h
          .as(HOST_B, adminB)
          .post('/semantic/query')
          .send({ dimensions: ['party.region'] })
      ).status,
    ).toBe(400);
    expect(
      (
        await h
          .as(HOST_B, adminB)
          .put('/semantic/definitions/dimensions/party.region')
          .send({ key: 'party.region', name: 'Region', entityType: 'party', field: 'region' })
      ).status,
    ).toBe(200);
    const res = await h
      .as(HOST_B, adminB)
      .post('/semantic/query')
      .send({ dimensions: ['party.region'] });
    expect(res.body.rows).toEqual([{ 'party.region': 'north' }]);
  });
});
