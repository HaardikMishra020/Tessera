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
    { key: 'identifier', name: 'Id', type: 'text', required: true },
    { key: 'name', name: 'Name', type: 'text' },
  ],
  naturalKey: ['identifier'],
};
const movement = {
  key: 'movement',
  name: 'Movement',
  fields: [
    { key: 'reference', name: 'Ref', type: 'text', required: true },
    { key: 'occurred_at', name: 'Date', type: 'date', required: true },
    { key: 'amount', name: 'Amount', type: 'money', currency: 'EUR' },
    { key: 'counterparty', name: 'Counterparty', type: 'reference', referenceTo: 'party' },
  ],
  naturalKey: ['reference'],
  timeField: 'occurred_at',
  readPermission: 'records.export',
};

beforeAll(async () => {
  h = await startHarness();
  adminA = await h.signIn(HOST_A, 'admin@tenant-a.local');
  viewerA = await h.signIn(HOST_A, 'viewer@tenant-a.local');
  adminB = await h.signIn(HOST_B, 'admin@tenant-b.local');
  for (const cookie of [adminA, adminB]) {
    const host = cookie === adminA ? HOST_A : HOST_B;
    expect((await h.as(host, cookie).post('/entity-types').send(party)).status).toBe(201);
    expect((await h.as(host, cookie).post('/entity-types').send(movement)).status).toBe(201);
  }
});
afterAll(async () => {
  await h?.stop();
});

describe('records (R1.18 to R1.20)', () => {
  it('writes candidates, merges duplicates by natural key and reports rejections', async () => {
    const first = await h
      .as(HOST_A, adminA)
      .post('/entity-types/party/records')
      .send({
        records: [
          { identifier: 'P-1', name: 'One' },
          { identifier: 'P-2', name: 'Two' },
          { name: 'no id' },
        ],
      });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ created: 2, merged: 0, rejected: 1 });
    expect(first.body.rejections[0].errors).toEqual([{ field: 'identifier', message: 'required' }]);
    const second = await h
      .as(HOST_A, adminA)
      .post('/entity-types/party/records')
      .send({ records: [{ identifier: 'p-1', name: 'One renamed' }, { identifier: 'P-3' }] });
    expect(second.body).toMatchObject({ created: 1, merged: 1, rejected: 0 });
    const page = await h.as(HOST_A, adminA).get('/entity-types/party/records');
    expect(page.body.total).toBe(3);
    const one = page.body.items.find(
      (r: { data: { identifier: string } }) => r.data.identifier === 'p-1',
    );
    expect(one.data.name).toBe('One renamed');
  });

  it('resolves references by natural key and sets valid_from from the time field', async () => {
    const res = await h
      .as(HOST_A, adminA)
      .post('/entity-types/movement/records')
      .send({
        records: [
          { reference: 'M-1', occurred_at: '2026-03-01', amount: '10.50', counterparty: 'P-1' },
          { reference: 'M-2', occurred_at: '2026-03-02', amount: '7', counterparty: 'P-404' },
        ],
      });
    expect(res.body).toMatchObject({ created: 1, rejected: 1 });
    expect(res.body.rejections[0].errors[0].message).toMatch(/no party record/);
    const rows = await h.tdb.admin<{ data: Record<string, unknown>; valid_from: Date }[]>`
      SELECT r.data, r.valid_from FROM records r JOIN entity_types e ON e.id = r.entity_type_id WHERE e.key = 'movement'`;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.data['amount']).toEqual({ amount: '10.5', currency: 'EUR' });
    expect(typeof rows[0]?.data['counterparty']).toBe('string');
    expect(rows[0]?.valid_from.toISOString()).toBe('2026-03-01T00:00:00.000Z');
    const rejected = await h.as(HOST_A, adminA).get('/entity-types/movement/records/rejected');
    expect(rejected.body).toHaveLength(1);
  });

  it('enforces write permission and the entity type read permission', async () => {
    expect(
      (
        await h
          .as(HOST_A, viewerA)
          .post('/entity-types/party/records')
          .send({ records: [{ identifier: 'x' }] })
      ).status,
    ).toBe(403);
    expect((await h.as(HOST_A, viewerA).get('/entity-types/party/records')).status).toBe(200);
    const restricted = await h.as(HOST_A, viewerA).get('/entity-types/movement/records');
    expect(restricted.status).toBe(403);
    expect(restricted.body.details.permission).toBe('records.export');
  });

  it('keeps tenants apart even with identical keys and natural keys', async () => {
    const b = await h
      .as(HOST_B, adminB)
      .post('/entity-types/party/records')
      .send({ records: [{ identifier: 'P-1', name: 'B one' }] });
    expect(b.body).toMatchObject({ created: 1, merged: 0 });
    const pageB = await h.as(HOST_B, adminB).get('/entity-types/party/records');
    expect(pageB.body.total).toBe(1);
    expect(pageB.body.items[0].data.name).toBe('B one');
    const pageA = await h.as(HOST_A, adminA).get('/entity-types/party/records');
    expect(pageA.body.total).toBe(3);
  });

  it('places rows in per-tenant partitions and publishes records.written events', async () => {
    const parts = await h.tdb.admin<{ relname: string; n: number }[]>`
      SELECT c.relname, (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from %I', c.relname), false, true, '')))[1]::text::int AS n
      FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent
      WHERE p.relname = 'records' ORDER BY 1`;
    const named = parts.filter((p) => p.relname !== 'records_default');
    expect(named).toHaveLength(2);
    expect(named.reduce((s, p) => s + p.n, 0)).toBe(5);
    expect(parts.find((p) => p.relname === 'records_default')?.n).toBe(0);
    const events = await h.tdb.admin<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM event_outbox WHERE type = 'records.written'`;
    expect(events[0]?.n).toBe(4);
  });
});
