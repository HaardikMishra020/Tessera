import { systemContext } from '@tessera/core';
import { IngestionRepository, tenantScope } from '@tessera/db';
import { seed, startTestDatabase, type TestDatabase } from '@tessera/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parserFactory } from '../src/parsers';
import { processParseJob } from '../src/processors/upload-parse';

/** R1.24: replaying the same raw records through the same parser version yields identical records. */
let tdb: TestDatabase;
let tenantId: string;
let entityTypeId: string;
let sourceId: string;
let uploadRunId: string;

const mapping = (extra: unknown[] = []) => ({
  kind: 'mapping',
  entityType: 'movement',
  columns: [
    { source: 'Ref', target: 'reference', transforms: [{ op: 'trim' }, ...extra] },
    {
      source: 'Date',
      target: 'occurred_at',
      transforms: [{ op: 'parse_date', format: 'dd/MM/yyyy' }],
    },
    { source: 'Amount', target: 'amount', transforms: [{ op: 'parse_number', decimal: '.' }] },
  ],
  locale: { decimal: '.', dateFormat: 'dd/MM/yyyy', timezone: 'UTC', currency: 'GBP' },
});

const rows = [
  { Ref: ' T-1 ', Date: '05/01/2026', Amount: '1,250.00' },
  { Ref: 'T-2', Date: '06/01/2026', Amount: '7' },
  { Ref: 'T-3', Date: 'bad', Amount: '1' },
];

async function snapshot(): Promise<unknown[]> {
  const rows = await tdb.admin<
    { natural_key_hash: string; data: unknown; valid_from: Date | null }[]
  >`SELECT natural_key_hash, data, valid_from FROM records WHERE entity_type_id = ${entityTypeId} ORDER BY natural_key_hash`;
  return [...rows];
}

beforeAll(async () => {
  tdb = await startTestDatabase();
  const seeded = await seed(tdb.admin, tdb.app.db, {
    platformAdminEmail: 'a@t.local',
    platformAdminPassword: 'admin-local-password',
    tenantUserPassword: 'tenant-local-password',
  });
  tenantId = seeded.tenants[0]?.id ?? '';
  const def = {
    key: 'movement',
    name: 'Movement',
    fields: [
      { key: 'reference', name: 'Ref', type: 'text', required: true },
      { key: 'occurred_at', name: 'Date', type: 'date', required: true },
      { key: 'amount', name: 'Amount', type: 'money' },
    ],
    naturalKey: ['reference'],
    timeField: 'occurred_at',
  };
  const [et] = await tdb.admin<
    { id: string }[]
  >`INSERT INTO entity_types (tenant_id, key, name, definition) VALUES (${tenantId}, 'movement', 'Movement', ${tdb.admin.json(def)}) RETURNING id`;
  entityTypeId = et?.id ?? '';
  const ctx = systemContext(tenantId, []);
  await tenantScope(tdb.app.db, ctx, async (tx) => {
    const repo = new IngestionRepository(tx, tenantId);
    sourceId = (await repo.uploadSourceFor(entityTypeId, 'movement')).id;
    await repo.insertParser({ kind: 'mapping', entityTypeId, sourceId, definition: mapping() });
    const run = await repo.startRun(sourceId, 'upload', {});
    uploadRunId = run.id;
    await repo.insertRawRecords(
      sourceId,
      run.id,
      rows.map((payload, i) => ({ externalId: `row:${i + 2}`, contentHash: `h${i}`, payload })),
    );
  });
});
afterAll(async () => {
  await tdb?.stop();
});

describe('records.replay', () => {
  it('parses the upload, then replays it to identical typed records with merged counts', async () => {
    const first = await processParseJob(
      { tenantId, runId: uploadRunId },
      { db: tdb.app.db, parserFactory },
    );
    expect(first).toMatchObject({ rawRecords: 3, created: 2, merged: 0, rejected: 1 });
    const before = await snapshot();
    expect(before).toHaveLength(2);

    const ctx = systemContext(tenantId, []);
    const replayRunId = await tenantScope(
      tdb.app.db,
      ctx,
      async (tx) =>
        (
          await new IngestionRepository(tx, tenantId).startRun(sourceId, 'replay', {
            replays: uploadRunId,
          })
        ).id,
    );
    const replay = await processParseJob(
      { tenantId, runId: replayRunId, sourceRunId: uploadRunId },
      { db: tdb.app.db, parserFactory },
    );
    expect(replay).toMatchObject({ rawRecords: 3, created: 0, merged: 2, rejected: 1 });
    expect(await snapshot()).toEqual(before);
    const rejected = await tdb.admin<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM rejected_records`;
    expect(rejected[0]?.n).toBe(1);
    const [run] = await tdb.admin<
      { status: string; written: number; merged: number; rejected: number }[]
    >`SELECT status, written, merged, rejected FROM connector_runs WHERE id = ${replayRunId}`;
    expect(run).toEqual({ status: 'succeeded', written: 0, merged: 2, rejected: 1 });
  });

  it('a new parser version changes the typed records on replay without touching raw records', async () => {
    const ctx = systemContext(tenantId, []);
    const rawBefore = [
      ...(await tdb.admin<
        { id: string; payload: unknown }[]
      >`SELECT id, payload FROM raw_records ORDER BY seq`),
    ];
    const replayRunId = await tenantScope(tdb.app.db, ctx, async (tx) => {
      const repo = new IngestionRepository(tx, tenantId);
      const parser = await repo.activeParserFor(sourceId);
      await repo.updateParser(parser?.id ?? '', parser?.version ?? 1, mapping([{ op: 'upper' }]));
      return (await repo.startRun(sourceId, 'replay', { replays: uploadRunId })).id;
    });
    const replay = await processParseJob(
      { tenantId, runId: replayRunId, sourceRunId: uploadRunId },
      { db: tdb.app.db, parserFactory },
    );
    // Upper-cased references hash the same (hashing is case-insensitive) so rows merge, and data changes.
    expect(replay).toMatchObject({ created: 0, merged: 2, rejected: 1 });
    const refs = await tdb.admin<
      { reference: string }[]
    >`SELECT data->>'reference' AS reference FROM records WHERE entity_type_id = ${entityTypeId} ORDER BY 1`;
    expect(refs.map((r) => r.reference)).toEqual(['T-1', 'T-2']);
    expect([
      ...(await tdb.admin<
        { id: string; payload: unknown }[]
      >`SELECT id, payload FROM raw_records ORDER BY seq`),
    ]).toEqual(rawBefore);
  });
});
