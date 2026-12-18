import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  ConnectorRegistry,
  isConnectorDefinition,
  MemoryObjectStorage,
  type ConnectorDefinition,
  type FetchPage,
} from '@tessera/connector-sdk';
import { loadModules } from '@tessera/core';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryJobQueue } from '../src/queue/job-queue';
import { HOST_A, HOST_B, startHarness, type Harness } from './harness';

const FIXTURES = resolve(import.meta.dirname, '..', '..', '..', 'fixtures', 'demo', 'pdf');
const ONE_PAGE = 'statement-2026-11.pdf';
const TWO_PAGES = 'statement-2026-10.pdf';
const SCANNED = 'statement-2026-09-scanned.pdf';
const fixture = (name: string): Promise<Buffer> => readFile(resolve(FIXTURES, name));
const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** A connector without the file capability, to prove the route refuses its sources. */
const rowsOnly: ConnectorDefinition<Record<string, never>> = {
  key: 'rows_only',
  name: 'Rows only',
  description: 'An in-process stand-in that fetches rows and takes no files',
  configSchema: z.object({}).strict(),
  secretFields: [],
  test: async () => ({ ok: true, message: 'Reachable' }),
  fetch: async function* (): AsyncIterable<FetchPage> {
    yield { records: [], checkpoint: null, done: true };
  },
};

/** Registers the real module exactly as the hosts do: by package name, through the loader (ADR 0009). */
async function registryWithPdf(): Promise<ConnectorRegistry> {
  const registry = new ConnectorRegistry();
  const name = '@tessera/connector-pdf';
  for (const { manifest } of await loadModules([name], (n) => import(n)))
    for (const c of manifest.connectors ?? []) if (isConnectorDefinition(c)) registry.register(c);
  registry.register(rowsOnly);
  return registry;
}

let h: Harness;
let adminA: string;
let viewerA: string;
let adminB: string;
let pdfSource: string;
const storage = new MemoryObjectStorage();
const queue = new MemoryJobQueue();

async function createSource(cookie: string, host: string, body: object): Promise<string> {
  const res = await h.as(host, cookie).post('/sources').send(body);
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function rawRecordsOf(sourceId: string) {
  return h.tdb.admin<
    { payload: Record<string, unknown>; storage_key: string | null; content_hash: string }[]
  >`SELECT payload, storage_key, content_hash FROM raw_records WHERE source_id = ${sourceId} ORDER BY seq`;
}

beforeAll(async () => {
  h = await startHarness({ storage, queue, connectors: await registryWithPdf() });
  adminA = await h.signIn(HOST_A, 'admin@tenant-a.local');
  viewerA = await h.signIn(HOST_A, 'viewer@tenant-a.local');
  adminB = await h.signIn(HOST_B, 'admin@tenant-b.local');
  pdfSource = await createSource(adminA, HOST_A, {
    name: 'Statements',
    connector: 'pdf',
    config: { description: 'Monthly account statements' },
  });
});
afterAll(async () => {
  await h?.stop();
});

describe('POST /sources/:id/files (R3.9 to R3.12)', () => {
  it('offers the pdf connector and tests object storage', async () => {
    const connectors = await h.as(HOST_A, adminA).get('/connectors');
    expect(connectors.body.map((c: { key: string }) => c.key)).toContain('pdf');
    // The console offers a file drop for connectors that declare the files capability (R3.23).
    const pdf = connectors.body.find((c: { key: string }) => c.key === 'pdf');
    expect(pdf.files).toEqual({ extensions: ['.pdf'], maxBytes: 32 * 1024 * 1024, maxFiles: 20 });
    const rows = connectors.body.find((c: { key: string }) => c.key === 'rows_only');
    if (rows) expect(rows.files).toBeNull();
    // The production definition probes the S3 store from the environment; tests have none.
    const tested = await h.as(HOST_A, adminA).post('/sources/test').send({ sourceId: pdfSource });
    expect(tested.status).toBe(201);
    expect(tested.body.message).toMatch(/^Object storage is (reachable|not reachable)/);
  });

  it('accepts the three demo statements, one raw record each, and starts an upload run', async () => {
    const files = await Promise.all([ONE_PAGE, TWO_PAGES, SCANNED].map(fixture));
    const res = await h
      .as(HOST_A, adminA)
      .post(`/sources/${pdfSource}/files`)
      .attach('files', files[0] as Buffer, ONE_PAGE)
      .attach('files', files[1] as Buffer, TWO_PAGES)
      .attach('files', files[2] as Buffer, SCANNED);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      sourceId: pdfSource,
      accepted: 3,
      duplicates: 0,
      rejected: 0,
      parsing: false,
      awaitingParser: true,
    });
    expect(res.body.files.map((f: { status: string }) => f.status)).toEqual([
      'accepted',
      'accepted',
      'accepted',
    ]);

    const raws = await rawRecordsOf(pdfSource);
    expect(raws).toHaveLength(3);
    const [one, two, scanned] = raws;
    expect(one).toMatchObject({
      content_hash: sha256(files[0] as Buffer),
      payload: {
        fileName: ONE_PAGE,
        contentType: 'application/pdf',
        size: (files[0] as Buffer).length,
        pageCount: 1,
        pagesWithText: 1,
        imageCount: 0,
      },
    });
    expect(one?.payload['storageKey']).toMatch(
      new RegExp(
        `^tenants/[0-9a-f-]+/sources/${pdfSource}/files/${sha256(files[0] as Buffer)}\\.pdf$`,
      ),
    );
    expect(one?.storage_key).toBe(one?.payload['storageKey']);
    expect(one?.payload['textPreview']).toContain('ST-1101');
    expect(two?.payload).toMatchObject({ fileName: TWO_PAGES, pageCount: 2, pagesWithText: 2 });
    expect(String(two?.payload['textPreview'])).toHaveLength(2000);
    expect(scanned?.payload).toMatchObject({
      fileName: SCANNED,
      pageCount: 1,
      pagesWithText: 0,
      imageCount: 1,
      textPreview: '',
    });

    // The bytes in object storage are the uploaded file, untouched.
    const stored = await storage.get(String(one?.payload['storageKey']));
    expect(Buffer.from(stored).equals(files[0] as Buffer)).toBe(true);

    const run = (await h.as(HOST_A, adminA).get(`/sources/${pdfSource}/runs`)).body[0];
    expect(run).toMatchObject({
      id: res.body.runId,
      trigger: 'upload',
      status: 'succeeded',
      fetched: 3,
      metadata: { newRawRecords: 3, duplicates: 0, rejectedFiles: 0, awaitingParser: true },
    });
    const source = await h.as(HOST_A, adminA).get(`/sources/${pdfSource}`);
    expect(source.body.health).toBe('healthy');
    const audit = await h.tdb.admin<{ action: string }[]>`
      SELECT action FROM audit_log WHERE target_id = ${res.body.runId}`;
    expect(audit.map((a) => a.action)).toEqual(['sources.files_upload']);
  });

  it('creates nothing for a file it already holds, whatever its name', async () => {
    const before = storage.objects.size;
    const res = await h
      .as(HOST_A, adminA)
      .post(`/sources/${pdfSource}/files`)
      .attach('files', await fixture(ONE_PAGE), 'renamed-copy.pdf');
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ accepted: 0, duplicates: 1, rejected: 0, parsing: false });
    expect(res.body.files[0]).toMatchObject({ fileName: 'renamed-copy.pdf', status: 'duplicate' });
    expect(await rawRecordsOf(pdfSource)).toHaveLength(3);
    expect(storage.objects.size).toBe(before);
    const run = (await h.as(HOST_A, adminA).get(`/sources/${pdfSource}/runs`)).body[0];
    expect(run).toMatchObject({ trigger: 'upload', status: 'succeeded', fetched: 0 });
  });

  it('refuses a non-PDF, a damaged PDF and an oversized file with reasons and keeps the good one', async () => {
    const source = await createSource(adminA, HOST_A, {
      name: 'More statements',
      connector: 'pdf',
      config: {},
    });
    const good = await fixture(TWO_PAGES);
    const res = await h
      .as(HOST_A, adminA)
      .post(`/sources/${source}/files`)
      .attach('files', Buffer.from('date,amount\n2026-11-01,3\n'), 'notes.csv')
      .attach('files', Buffer.from('date,amount\n2026-11-01,3\n'), 'disguised.pdf')
      .attach('files', Buffer.alloc(32 * 1024 * 1024 + 1, 0x25), 'huge.pdf')
      .attach('files', good, TWO_PAGES);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ accepted: 1, duplicates: 0, rejected: 3 });
    expect(res.body.files).toEqual([
      {
        fileName: 'notes.csv',
        status: 'rejected',
        size: 25,
        reason: 'Only .pdf files are accepted.',
      },
      {
        fileName: 'disguised.pdf',
        status: 'rejected',
        size: 25,
        reason: 'The file is not a readable PDF.',
      },
      {
        fileName: 'huge.pdf',
        status: 'rejected',
        size: 32 * 1024 * 1024 + 1,
        reason: 'The file is larger than the 32 MB limit.',
      },
      expect.objectContaining({ fileName: TWO_PAGES, status: 'accepted' }),
    ]);
    expect(await rawRecordsOf(source)).toHaveLength(1);
    const run = (await h.as(HOST_A, adminA).get(`/sources/${source}/runs`)).body[0];
    expect(run.metadata.files).toHaveLength(4);
    expect(run.metadata.rejectedFiles).toBe(3);
  });

  it('starts no run when every file is refused', async () => {
    const source = await createSource(adminA, HOST_A, {
      name: 'Empty',
      connector: 'pdf',
      config: {},
    });
    const res = await h
      .as(HOST_A, adminA)
      .post(`/sources/${source}/files`)
      .attach('files', Buffer.from('hello'), 'hello.txt');
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ runId: null, accepted: 0, rejected: 1 });
    expect((await h.as(HOST_A, adminA).get(`/sources/${source}/runs`)).body).toEqual([]);
  });

  it('queues parsing like a connector run when the source has a parser', async () => {
    const type = {
      key: 'document',
      name: 'Document',
      fields: [{ key: 'title', name: 'Title', type: 'text', required: true }],
      naturalKey: ['title'],
    };
    expect((await h.as(HOST_A, adminA).post('/entity-types').send(type)).status).toBe(201);
    const source = await createSource(adminA, HOST_A, {
      name: 'Parsed',
      connector: 'pdf',
      config: {},
    });
    const saved = await h
      .as(HOST_A, adminA)
      .put(`/sources/${source}/parser`)
      .send({
        kind: 'mapping',
        entityType: 'document',
        columns: [{ source: 'fileName', target: 'title' }],
        locale: { decimal: '.', dateFormat: 'yyyy-MM-dd', timezone: 'UTC', currency: 'GBP' },
      });
    expect(saved.status).toBe(200);
    const jobs = queue.jobs.length;
    const res = await h
      .as(HOST_A, adminA)
      .post(`/sources/${source}/files`)
      .attach('files', await fixture(SCANNED), SCANNED);
    expect(res.body).toMatchObject({ accepted: 1, parsing: true, awaitingParser: false });
    expect(queue.jobs.slice(jobs)).toEqual([
      {
        name: 'upload.parse',
        payload: { tenantId: expect.any(String), runId: res.body.runId },
        jobId: `upload.parse:${res.body.runId}`,
      },
    ]);
    const run = (await h.as(HOST_A, adminA).get(`/sources/${source}/runs`)).body[0];
    expect(run).toMatchObject({ trigger: 'upload', status: 'running', fetched: 1 });
  });

  it('refuses sources whose connector takes no files, and requests without files', async () => {
    const rows = await createSource(adminA, HOST_A, {
      name: 'Rows',
      connector: 'rows_only',
      config: {},
    });
    const refused = await h
      .as(HOST_A, adminA)
      .post(`/sources/${rows}/files`)
      .attach('files', await fixture(ONE_PAGE), ONE_PAGE);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toBe('Sources of connector "rows_only" do not accept files');
    const empty = await h.as(HOST_A, adminA).post(`/sources/${pdfSource}/files`).field('x', '1');
    expect(empty.status).toBe(400);
  });

  it('requires sources.manage', async () => {
    const res = await h
      .as(HOST_A, viewerA)
      .post(`/sources/${pdfSource}/files`)
      .attach('files', await fixture(ONE_PAGE), ONE_PAGE);
    expect(res.status).toBe(403);
  });

  it("does not let another tenant upload to this tenant's source", async () => {
    const before = (await rawRecordsOf(pdfSource)).length;
    const res = await h
      .as(HOST_B, adminB)
      .post(`/sources/${pdfSource}/files`)
      .attach('files', await fixture(TWO_PAGES), 'other.pdf');
    expect(res.status).toBe(404);
    expect(await rawRecordsOf(pdfSource)).toHaveLength(before);
  });

  it('lists the documents a file source holds, newest first, to sources.manage only (R3.23)', async () => {
    const res = await h.as(HOST_A, adminA).get(`/sources/${pdfSource}/documents`);
    expect(res.status).toBe(200);
    const names = (res.body as { fileName: string }[]).map((d) => d.fileName);
    expect(names).toEqual(expect.arrayContaining([ONE_PAGE, TWO_PAGES, SCANNED]));
    const scanned = (
      res.body as { fileName: string; pageCount: number; pagesWithText: number }[]
    ).find((d) => d.fileName === SCANNED);
    expect(scanned?.pagesWithText).toBeLessThan(scanned?.pageCount ?? 0);
    expect(res.body[0]).toMatchObject({
      rawRecordId: expect.any(String),
      runId: expect.any(String),
      contentType: 'application/pdf',
    });
    expect((await h.as(HOST_A, viewerA).get(`/sources/${pdfSource}/documents`)).status).toBe(403);
    expect((await h.as(HOST_B, adminB).get(`/sources/${pdfSource}/documents`)).status).toBe(404);
  });
});
