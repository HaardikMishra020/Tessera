import { MemoryObjectStorage } from '@tessera/connector-sdk';
import {
  DataSourceRepository,
  IngestionRepository,
  PgRecordStore,
  tenantScope,
  type ParserRow,
  type RawRecordRow,
} from '@tessera/db';
import { writeCandidates } from '@tessera/parser-sdk';
import { MANUAL_SCHEDULE } from '@tessera/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  attachmentDisposition,
  lineageFileContentType,
  lineageFileName,
} from '../src/records/lineage-file';
import type { RecordLineage } from '../src/records/lineage.service';
import { HOST_A, HOST_B, startHarness, type Harness } from './harness';

let h: Harness;
let adminA: string;
let viewerA: string;
let adminB: string;
let tenantA: string;
let ids: Record<'uploadOnly' | 'restOnly' | 'merged', string>;
const storage = new MemoryObjectStorage();

const party = {
  key: 'party',
  name: 'Party',
  fields: [
    { key: 'identifier', name: 'Identifier', type: 'text', required: true },
    { key: 'name', name: 'Name', type: 'text' },
  ],
  naturalKey: ['identifier'],
  readPermission: 'records.export',
};
const csv = Buffer.from('Identifier,Name\nP-1,One\nP-2,Two\n');
const uploadMapping = {
  kind: 'mapping',
  entityType: 'party',
  columns: [
    { source: 'Identifier', target: 'identifier' },
    { source: 'Name', target: 'name' },
  ],
  locale: { decimal: '.', dateFormat: 'dd/MM/yyyy', timezone: 'Europe/London', currency: 'GBP' },
};

/**
 * Stands in for the worker's parse step (apps may not import each other): every raw record's
 * payload becomes one candidate through `pick`, written by the real pipeline with the parser id.
 */
async function parse(
  raws: (tx: Parameters<Parameters<typeof tenantScope>[2]>[0]) => Promise<{
    rows: RawRecordRow[];
    parser: ParserRow;
    runId: string;
  }>,
  pick: (payload: Record<string, unknown>) => Record<string, unknown>,
): Promise<void> {
  await tenantScope(h.tdb.app.db, { tenantId: tenantA }, async (tx) => {
    const { rows, parser, runId } = await raws(tx);
    const type = await new PgRecordStore(tx, tenantA).entityTypeByKey('party');
    if (!type) throw new Error('party missing');
    const report = await writeCandidates(
      rows.map((r) => ({
        entityTypeId: type.id,
        data: pick(r.payload as Record<string, unknown>),
        confidence: 0.9,
        rawRecordId: r.id,
      })),
      new PgRecordStore(tx, tenantA),
      { parserId: parser.id, runId },
    );
    expect(report.rejected).toBe(0);
  });
}

async function recordId(identifier: string): Promise<string> {
  const rows = await h.tdb.admin<{ id: string }[]>`
    SELECT r.id FROM records r JOIN entity_types e ON e.id = r.entity_type_id
    WHERE r.tenant_id = ${tenantA} AND e.key = 'party' AND r.data->>'identifier' = ${identifier}`;
  const id = rows[0]?.id;
  if (!id) throw new Error(`no record ${identifier}`);
  return id;
}

beforeAll(async () => {
  h = await startHarness({ storage });
  adminA = await h.signIn(HOST_A, 'admin@tenant-a.local');
  viewerA = await h.signIn(HOST_A, 'viewer@tenant-a.local');
  adminB = await h.signIn(HOST_B, 'admin@tenant-b.local');
  const [row] = await h.tdb.admin<{ id: string }[]>`SELECT id FROM tenants WHERE slug = 'tenant-a'`;
  tenantA = row?.id ?? '';
  for (const [host, cookie] of [
    [HOST_A, adminA],
    [HOST_B, adminB],
  ] as const) {
    expect((await h.as(host, cookie).post('/entity-types').send(party)).status).toBe(201);
  }

  // An upload: P-1 and P-2, parsed by the saved mapping.
  const upload = await h
    .as(HOST_A, adminA)
    .post('/entity-types/party/uploads')
    .attach('file', csv, 'parties march.csv');
  expect(upload.status).toBe(201);
  expect(
    (await h.as(HOST_A, adminA).put('/entity-types/party/parser').send(uploadMapping)).status,
  ).toBeLessThan(300);
  const uploadRunId = upload.body.runId as string;
  await parse(
    async (tx) => {
      const ingestion = new IngestionRepository(tx, tenantA);
      const run = await ingestion.runById(uploadRunId);
      const parser = run ? await ingestion.activeParserFor(run.sourceId) : null;
      if (!parser) throw new Error('upload parser missing');
      return { rows: await ingestion.rawRecordsOfRun(uploadRunId), parser, runId: uploadRunId };
    },
    (p) => ({ identifier: p['Identifier'], name: p['Name'] }),
  );

  // A REST source run: P-2 again (merges into the uploaded record) and P-3.
  await parse(
    async (tx) => {
      const source = await new DataSourceRepository(tx, tenantA).insert({
        connectorType: 'rest',
        name: 'Parties API',
        stream: 'default',
        config: {},
        schedule: MANUAL_SCHEDULE,
      });
      const ingestion = new IngestionRepository(tx, tenantA);
      const run = await ingestion.startRun(source.id, 'manual', {});
      await ingestion.insertRawRecords(source.id, run.id, [
        { externalId: 'api-2', contentHash: 'hash-2', payload: { id: 'P-2', label: 'Two (API)' } },
        { externalId: 'api-3', contentHash: 'hash-3', payload: { id: 'P-3', label: 'Three' } },
      ]);
      await ingestion.updateRun(run.id, { status: 'succeeded', finishedAt: new Date() });
      const parser = await ingestion.insertParser({
        kind: 'mapping',
        entityTypeId: (await new PgRecordStore(tx, tenantA).entityTypeByKey('party'))?.id ?? '',
        sourceId: source.id,
        definition: { ...uploadMapping, columns: [{ source: 'id', target: 'identifier' }] },
      });
      return { rows: await ingestion.rawRecordsOfRun(run.id), parser, runId: run.id };
    },
    (p) => ({ identifier: p['id'], name: p['label'] }),
  );

  ids = {
    uploadOnly: await recordId('P-1'),
    restOnly: await recordId('P-3'),
    merged: await recordId('P-2'),
  };
});
afterAll(async () => {
  await h?.stop();
});

const lineagePath = (id: string) => `/entity-types/party/records/${id}/lineage`;

describe('record lineage (R2.24)', () => {
  it('traces an uploaded record to its row, run, parser and stored file', async () => {
    const res = await h.as(HOST_A, adminA).get(lineagePath(ids.uploadOnly));
    expect(res.status).toBe(200);
    const body = res.body as RecordLineage;
    expect(body.record).toMatchObject({
      id: ids.uploadOnly,
      entityType: 'party',
      data: { identifier: 'P-1', name: 'One' },
      confidence: expect.closeTo(0.9, 5),
    });
    expect(body.merged).toBe(false);
    expect(body.parser).toMatchObject({ kind: 'mapping', version: 1, changedSinceWrite: false });
    expect(body.sources).toHaveLength(1);
    const [entry] = body.sources;
    expect(entry).toMatchObject({
      externalId: 'row:2',
      payload: { Identifier: 'P-1', Name: 'One' },
      source: { name: 'Uploads: party', connectorType: 'upload', connectorName: 'File upload' },
      run: { trigger: 'upload' },
      parser: { id: body.parser?.id, kind: 'mapping', version: 1 },
      file: { name: 'parties march.csv' },
    });

    const file = await h.as(HOST_A, adminA).get(entry?.file?.downloadPath ?? '');
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toMatch(/^text\/csv/);
    expect(file.headers['content-disposition']).toContain('filename="parties march.csv"');
    expect(file.text).toBe(csv.toString('utf8'));
  });

  it('traces a REST record to its source, run trigger and external id, with no file', async () => {
    const res = await h.as(HOST_A, adminA).get(lineagePath(ids.restOnly));
    expect(res.status).toBe(200);
    const body = res.body as RecordLineage;
    expect(body.merged).toBe(false);
    expect(body.sources).toHaveLength(1);
    expect(body.sources[0]).toMatchObject({
      externalId: 'api-3',
      payload: { id: 'P-3', label: 'Three' },
      // The harness registers no connectors, so the key stands in for the display name.
      source: { name: 'Parties API', connectorType: 'rest', connectorName: 'rest' },
      run: { trigger: 'manual', status: 'succeeded' },
      parser: { kind: 'mapping', version: 1 },
      file: null,
    });
  });

  it('lists every raw record of a merged record, oldest link first', async () => {
    const res = await h.as(HOST_A, adminA).get(lineagePath(ids.merged));
    expect(res.status).toBe(200);
    const body = res.body as RecordLineage;
    expect(body.merged).toBe(true);
    expect(body.record.data).toEqual({ identifier: 'P-2', name: 'Two (API)' });
    expect(body.sources.map((s) => s.source.connectorType)).toEqual(['upload', 'rest']);
    expect(body.sources.map((s) => s.externalId)).toEqual(['row:3', 'api-2']);
    // The REST parser wrote last; each entry names the parser that linked it.
    expect(body.parser?.id).toBe(body.sources[1]?.parser?.id);
    expect(body.sources[0]?.parser?.id).not.toBe(body.sources[1]?.parser?.id);
    // A raw record of another record's lineage is not downloadable through this record.
    const restEntry = body.sources[1];
    const other = await h
      .as(HOST_A, adminA)
      .get(`${lineagePath(ids.uploadOnly)}/raw/${restEntry?.rawRecordId ?? ''}/file`);
    expect(other.status).toBe(404);
    const noFile = await h
      .as(HOST_A, adminA)
      .get(`${lineagePath(ids.merged)}/raw/${restEntry?.rawRecordId ?? ''}/file`);
    expect(noFile.status).toBe(404);
  });

  it("refuses a caller without the entity type's read permission", async () => {
    const res = await h.as(HOST_A, viewerA).get(lineagePath(ids.merged));
    expect(res.status).toBe(403);
    expect(res.body.details.permission).toBe('records.export');
    const file = await h
      .as(HOST_A, viewerA)
      .get(`${lineagePath(ids.uploadOnly)}/raw/${ids.uploadOnly}/file`);
    expect(file.status).toBe(403);
  });

  it("answers 404 to another tenant for this tenant's record id, and for unknown ids", async () => {
    const res = await h.as(HOST_B, adminB).get(lineagePath(ids.merged));
    expect(res.status).toBe(404);
    const uploadOnly = (await h.as(HOST_A, adminA).get(lineagePath(ids.uploadOnly)))
      .body as RecordLineage;
    const file = await h
      .as(HOST_B, adminB)
      .get(`${lineagePath(ids.uploadOnly)}/raw/${uploadOnly.sources[0]?.rawRecordId ?? ''}/file`);
    expect(file.status).toBe(404);
    expect((await h.as(HOST_A, adminA).get(lineagePath('not-a-uuid'))).status).toBe(404);
    expect(
      (await h.as(HOST_A, adminA).get(lineagePath('00000000-0000-4000-8000-000000000000'))).status,
    ).toBe(404);
    expect(
      (await h.as(HOST_A, adminA).get(`/entity-types/nothing/records/${ids.merged}/lineage`))
        .status,
    ).toBe(404);
  });
});

describe('lineage file helpers', () => {
  it('prefers the name recorded on the run, else decodes the storage key', () => {
    expect(lineageFileName('t/x/uploads/r/a%20b.csv', { filename: 'Original.csv' })).toBe(
      'Original.csv',
    );
    expect(lineageFileName('t/x/uploads/r/a%20b.csv', {})).toBe('a b.csv');
    expect(lineageFileName('t/x/uploads/r/bad%E0', {})).toBe('bad%E0');
  });

  it('names a file of a multi-file upload from the run file list by storage key', () => {
    const metadata = {
      files: [
        { fileName: 'first.pdf', status: 'accepted', storageKey: 't/x/files/aaa.pdf' },
        { fileName: 'second.pdf', status: 'duplicate', storageKey: 't/x/files/bbb.pdf' },
        { fileName: 'broken.pdf', status: 'rejected', reason: 'not a PDF' },
      ],
    };
    expect(lineageFileName('t/x/files/bbb.pdf', metadata)).toBe('second.pdf');
    expect(lineageFileName('t/x/files/ccc.pdf', metadata)).toBe('ccc.pdf');
  });

  it('types known extensions and falls back to octet-stream', () => {
    expect(lineageFileContentType('a.CSV')).toBe('text/csv');
    expect(lineageFileContentType('a.xlsx')).toMatch(/spreadsheetml/);
    expect(lineageFileContentType('a')).toBe('application/octet-stream');
  });

  it('writes a header-safe disposition with the exact name in filename*', () => {
    expect(attachmentDisposition('a "b"\\c é.csv')).toBe(
      `attachment; filename="a _b__c _.csv"; filename*=UTF-8''a%20%22b%22%5Cc%20%C3%A9.csv`,
    );
  });
});
