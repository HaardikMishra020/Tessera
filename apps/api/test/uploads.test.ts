import { MemoryObjectStorage } from '@tessera/connector-sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryJobQueue } from '../src/queue/job-queue';
import { HOST_A, HOST_B, startHarness, type Harness } from './harness';

let h: Harness;
let adminA: string;
let viewerA: string;
let adminB: string;
let storage: MemoryObjectStorage;
let queue: MemoryJobQueue;

const csv = Buffer.from(
  'Ref,Date,Amount\nT-1,05/01/2026,"1,250.00"\nT-2,06/01/2026,7\nT-1,05/01/2026,"1,250.00"\n',
);

beforeAll(async () => {
  storage = new MemoryObjectStorage();
  queue = new MemoryJobQueue();
  h = await startHarness({ storage, queue });
  adminA = await h.signIn(HOST_A, 'admin@tenant-a.local');
  viewerA = await h.signIn(HOST_A, 'viewer@tenant-a.local');
  adminB = await h.signIn(HOST_B, 'admin@tenant-b.local');
  const type = {
    key: 'movement',
    name: 'Movement',
    fields: [
      { key: 'reference', name: 'Ref', type: 'text', required: true },
      { key: 'occurred_at', name: 'Date', type: 'date' },
      { key: 'amount', name: 'Amount', type: 'money', currency: 'GBP' },
    ],
    naturalKey: ['reference'],
  };
  expect((await h.as(HOST_A, adminA).post('/entity-types').send(type)).status).toBe(201);
  expect((await h.as(HOST_B, adminB).post('/entity-types').send(type)).status).toBe(201);
});
afterAll(async () => {
  await h?.stop();
});

describe('uploads (R1.21)', () => {
  it('stores the file, creates one raw record per distinct row and finishes the run when no parser exists', async () => {
    const res = await h
      .as(HOST_A, adminA)
      .post('/entity-types/movement/uploads')
      .attach('file', csv, 'jan.csv');
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      columns: ['Ref', 'Date', 'Amount'],
      rows: 3,
      rawRecordsCreated: 2,
      parsing: false,
    });
    expect([...storage.objects.keys()][0]).toMatch(
      /^tenants\/[0-9a-f-]+\/uploads\/[0-9a-f-]+\/jan\.csv$/,
    );
    const run = await h.as(HOST_A, adminA).get(`/uploads/${res.body.runId}`);
    expect(run.body).toMatchObject({
      trigger: 'upload',
      status: 'succeeded',
      fetched: 2,
      metadata: { filename: 'jan.csv', duplicates: 1, awaitingParser: true },
    });
    expect(queue.jobs).toEqual([]);
  });

  it('re-uploading the same content creates no new raw records', async () => {
    const res = await h
      .as(HOST_A, adminA)
      .post('/entity-types/movement/uploads')
      .attach('file', csv, 'jan-again.csv');
    expect(res.status).toBe(201);
    expect(res.body.rawRecordsCreated).toBe(0);
    const raw = await h.tdb.admin<{ n: number }[]>`SELECT count(*)::int AS n FROM raw_records`;
    expect(raw[0]?.n).toBe(2);
    const runs = await h.as(HOST_A, adminA).get('/entity-types/movement/uploads');
    expect(runs.body).toHaveLength(2);
  });

  it('the same content in another tenant is a different source and is stored again', async () => {
    const res = await h
      .as(HOST_B, adminB)
      .post('/entity-types/movement/uploads')
      .attach('file', csv, 'jan.csv');
    expect(res.body.rawRecordsCreated).toBe(2);
    expect((await h.as(HOST_B, adminB).get('/entity-types/movement/uploads')).body).toHaveLength(1);
  });

  it('rejects unsupported files, files without a header, and callers without records.upload', async () => {
    expect(
      (
        await h
          .as(HOST_A, viewerA)
          .post('/entity-types/movement/uploads')
          .attach('file', csv, 'jan.csv')
      ).status,
    ).toBe(403);
    const pdf = await h
      .as(HOST_A, adminA)
      .post('/entity-types/movement/uploads')
      .attach('file', Buffer.from('%PDF-1.4'), 'doc.pdf');
    expect(pdf.status).toBe(400);
    const empty = await h
      .as(HOST_A, adminA)
      .post('/entity-types/movement/uploads')
      .attach('file', Buffer.from(''), 'empty.csv');
    expect(empty.status).toBe(400);
    const missing = await h
      .as(HOST_A, adminA)
      .post('/entity-types/movement/uploads')
      .field('note', 'no file');
    expect(missing.status).toBe(400);
  });

  it('parses XLSX too', async () => {
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Sheet1');
    ws.addRow(['Ref', 'Date', 'Amount']);
    ws.addRow(['X-1', new Date(Date.UTC(2026, 1, 1)), 12.5]);
    const bytes = Buffer.from(await wb.xlsx.writeBuffer());
    const res = await h
      .as(HOST_A, adminA)
      .post('/entity-types/movement/uploads')
      .attach('file', bytes, 'feb.xlsx');
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ rows: 1, rawRecordsCreated: 1 });
    const [raw] = await h.tdb.admin<
      { payload: Record<string, string> }[]
    >`SELECT payload FROM raw_records WHERE external_id = 'row:2' AND payload->>'Ref' = 'X-1'`;
    expect(raw?.payload).toEqual({ Ref: 'X-1', Date: '2026-02-01T00:00:00.000Z', Amount: '12.5' });
  });
});
