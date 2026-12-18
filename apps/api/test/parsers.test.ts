import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryJobQueue } from '../src/queue/job-queue';
import { HOST_A, startHarness, type Harness } from './harness';

let h: Harness;
let admin: string;
let viewer: string;
let runId: string;
const queue = new MemoryJobQueue();

const csv = Buffer.from(
  'Ref,Date,Amount,Status\n T-1 ,05/01/2026,"1,250.00",Paid\nT-2,06/01/2026,7,\nT-3,bad date,lots,Open\n',
);
const mapping = {
  kind: 'mapping',
  entityType: 'movement',
  columns: [
    { source: 'Ref', target: 'reference', transforms: [{ op: 'trim' }] },
    {
      source: 'Date',
      target: 'occurred_at',
      transforms: [{ op: 'parse_date', format: 'dd/MM/yyyy' }],
    },
    { source: 'Amount', target: 'amount', transforms: [{ op: 'parse_number', decimal: '.' }] },
    {
      source: 'Status',
      target: 'status',
      transforms: [
        { op: 'map_value', map: { Paid: 'paid' } },
        { op: 'default', value: 'open' },
      ],
    },
  ],
  locale: { decimal: '.', dateFormat: 'dd/MM/yyyy', timezone: 'Europe/London', currency: 'GBP' },
};

beforeAll(async () => {
  h = await startHarness({ queue });
  admin = await h.signIn(HOST_A, 'admin@tenant-a.local');
  viewer = await h.signIn(HOST_A, 'viewer@tenant-a.local');
  const type = {
    key: 'movement',
    name: 'Movement',
    fields: [
      { key: 'reference', name: 'Ref', type: 'text', required: true },
      { key: 'occurred_at', name: 'Date', type: 'date', required: true },
      { key: 'amount', name: 'Amount', type: 'money' },
      { key: 'status', name: 'Status', type: 'category', options: { values: ['open', 'paid'] } },
    ],
    naturalKey: ['reference'],
    timeField: 'occurred_at',
  };
  expect((await h.as(HOST_A, admin).post('/entity-types').send(type)).status).toBe(201);
  const upload = await h
    .as(HOST_A, admin)
    .post('/entity-types/movement/uploads')
    .attach('file', csv, 'jan.csv');
  expect(upload.status).toBe(201);
  runId = upload.body.runId;
});
afterAll(async () => {
  await h?.stop();
});

describe('mapping parser API (R1.22, R1.23, R1.24)', () => {
  it('has no parser until one is saved', async () => {
    const res = await h.as(HOST_A, admin).get('/entity-types/movement/parser');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ parser: null });
  });

  it('previews without saving: mapped rows, validation errors and missing columns', async () => {
    const res = await h
      .as(HOST_A, admin)
      .post('/entity-types/movement/parser/preview')
      .send(mapping);
    expect(res.status).toBe(201);
    expect(res.body.runId).toBe(runId);
    expect(res.body.summary).toEqual({ previewed: 3, wouldCreate: 2, wouldReject: 1 });
    expect(res.body.missingColumns).toEqual([]);
    const byRef = Object.fromEntries(
      res.body.rows.map((r: { source: { Ref: string } }) => [r.source.Ref.trim(), r]),
    );
    expect(byRef['T-1'].data).toEqual({
      reference: 'T-1',
      occurred_at: '2026-01-05',
      amount: '1250',
      status: 'paid',
    });
    expect(byRef['T-2'].data.status).toBe('open');
    expect(byRef['T-3'].errors.map((e: { field: string }) => e.field).sort()).toEqual([
      'amount',
      'occurred_at',
    ]);
    expect(
      byRef['T-3'].errors.find((e: { field: string }) => e.field === 'occurred_at').message,
    ).toMatch(/parse_date/);
    const records = await h.tdb.admin<{ n: number }[]>`SELECT count(*)::int AS n FROM records`;
    expect(records[0]?.n).toBe(0);
  });

  it('rejects mappings that do not fit the entity type', async () => {
    const wrongTarget = await h
      .as(HOST_A, admin)
      .put('/entity-types/movement/parser')
      .send({ ...mapping, columns: [{ source: 'Ref', target: 'nope' }] });
    expect(wrongTarget.status).toBe(400);
    expect(wrongTarget.body.details.issues[0].path).toBe('columns.0.target');
    const wrongType = await h
      .as(HOST_A, admin)
      .put('/entity-types/movement/parser')
      .send({ ...mapping, entityType: 'other' });
    expect(wrongType.status).toBe(400);
    expect(
      (await h.as(HOST_A, viewer).put('/entity-types/movement/parser').send(mapping)).status,
    ).toBe(403);
  });

  it('saves the mapping with a preview, then bumps the version on update', async () => {
    const saved = await h.as(HOST_A, admin).put('/entity-types/movement/parser').send(mapping);
    expect(saved.status).toBe(200);
    expect(saved.body.parser).toMatchObject({ kind: 'mapping', version: 1 });
    expect(saved.body.preview.summary.wouldCreate).toBe(2);
    const stale = await h
      .as(HOST_A, admin)
      .put('/entity-types/movement/parser?version=9')
      .send(mapping);
    expect(stale.status).toBe(409);
    const updated = await h
      .as(HOST_A, admin)
      .put('/entity-types/movement/parser?version=1')
      .send(mapping);
    expect(updated.body.parser.version).toBe(2);
    expect(
      (await h.as(HOST_A, admin).get('/entity-types/movement/parser')).body.parser.version,
    ).toBe(2);
  });

  it('replay creates a replay run and enqueues records.replay with the current parser', async () => {
    const res = await h.as(HOST_A, admin).post(`/uploads/${runId}/replay`);
    expect(res.status).toBe(201);
    expect(res.body.parserVersion).toBe(2);
    const job = queue.jobs.find((j) => j.name === 'records.replay');
    expect(job?.payload).toMatchObject({
      runId: res.body.replayRunId,
      parserId: res.body.parserId,
      sourceRunId: runId,
      wholeSource: false,
    });
    const run = await h.as(HOST_A, admin).get(`/uploads/${res.body.replayRunId}`);
    expect(run.body).toMatchObject({
      trigger: 'replay',
      status: 'running',
      metadata: { replays: runId },
    });
  });

  it('previews the latest upload even when a replay run is newer', async () => {
    const res = await h
      .as(HOST_A, admin)
      .post('/entity-types/movement/parser/preview')
      .send(mapping);
    expect(res.status).toBe(201);
    expect(res.body.runId).toBe(runId);
    expect(res.body.summary.previewed).toBe(3);
  });

  it('a new upload on a source with a parser enqueues upload.parse', async () => {
    const res = await h
      .as(HOST_A, admin)
      .post('/entity-types/movement/uploads')
      .attach('file', Buffer.from('Ref,Date,Amount,Status\nT-9,01/02/2026,1,Paid\n'), 'feb.csv');
    expect(res.body.parsing).toBe(true);
    expect(
      queue.jobs.some(
        (j) =>
          j.name === 'upload.parse' && (j.payload as { runId: string }).runId === res.body.runId,
      ),
    ).toBe(true);
  });
});
