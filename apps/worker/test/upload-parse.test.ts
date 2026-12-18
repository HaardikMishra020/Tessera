import { systemContext } from '@tessera/core';
import { IngestionRepository, tenantScope } from '@tessera/db';
import { seed, startTestDatabase, type TestDatabase } from '@tessera/db/testing';
import { DEFAULT_LOCALE, type Parser } from '@tessera/parser-sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEventBus, drainOutbox } from '../src/processors/outbox-drain';
import { markRunFailed, processParseJob } from '../src/processors/upload-parse';

let tdb: TestDatabase;
let tenantId: string;
let entityTypeId: string;
let sourceId: string;

/** A stand-in parser: payload columns are already field keys. */
const passthrough: Parser = {
  kind: 'code',
  parse: async (raw) => [
    {
      entityTypeId,
      data: raw.payload as Record<string, unknown>,
      confidence: 1,
      rawRecordId: raw.id,
    },
  ],
};

beforeAll(async () => {
  tdb = await startTestDatabase();
  const seeded = await seed(tdb.admin, tdb.app.db, {
    platformAdminEmail: 'a@t.local',
    platformAdminPassword: 'admin-local-password',
    tenantUserPassword: 'tenant-local-password',
  });
  tenantId = seeded.tenants[0]?.id ?? '';
  const def = {
    key: 'thing',
    name: 'Thing',
    fields: [
      { key: 'code', name: 'Code', type: 'text', required: true },
      { key: 'qty', name: 'Qty', type: 'integer' },
    ],
    naturalKey: ['code'],
  };
  const [et] = await tdb.admin<
    { id: string }[]
  >`INSERT INTO entity_types (tenant_id, key, name, definition) VALUES (${tenantId}, 'thing', 'Thing', ${tdb.admin.json(def)}) RETURNING id`;
  entityTypeId = et?.id ?? '';
  const ctx = systemContext(tenantId, []);
  sourceId = await tenantScope(
    tdb.app.db,
    ctx,
    async (tx) =>
      (await new IngestionRepository(tx, tenantId).uploadSourceFor(entityTypeId, 'thing')).id,
  );
});
afterAll(async () => {
  await tdb?.stop();
});

async function newRun(rows: Record<string, unknown>[]): Promise<string> {
  const ctx = systemContext(tenantId, []);
  return tenantScope(tdb.app.db, ctx, async (tx) => {
    const repo = new IngestionRepository(tx, tenantId);
    const run = await repo.startRun(sourceId, 'upload', {});
    await repo.insertRawRecords(
      sourceId,
      run.id,
      rows.map((payload, i) => ({
        externalId: `row:${i}`,
        contentHash: `${run.id}:${i}`,
        payload,
      })),
    );
    return run.id;
  });
}

describe('upload.parse processor', () => {
  it('leaves a run awaiting a parser when the source has none', async () => {
    const runId = await newRun([{ code: 'A' }]);
    const result = await processParseJob(
      { tenantId, runId },
      { db: tdb.app.db, parserFactory: () => ({ parser: passthrough, locale: DEFAULT_LOCALE }) },
    );
    expect(result.skipped).toBe('no_parser');
    const [run] = await tdb.admin<
      { status: string; metadata: { awaitingParser: boolean } }[]
    >`SELECT status, metadata FROM connector_runs WHERE id = ${runId}`;
    expect(run).toMatchObject({ status: 'succeeded', metadata: { awaitingParser: true } });
  });

  it('parses a run into records with lineage and counts, and rejects bad rows', async () => {
    const ctx = systemContext(tenantId, []);
    await tenantScope(tdb.app.db, ctx, (tx) =>
      new IngestionRepository(tx, tenantId).insertParser({
        kind: 'code',
        entityTypeId,
        sourceId,
        definition: {},
      }),
    );
    const runId = await newRun([
      { code: 'A', qty: '3' },
      { code: 'B', qty: 'many' },
      { code: 'a', qty: '4' },
    ]);
    const result = await processParseJob(
      { tenantId, runId },
      { db: tdb.app.db, parserFactory: () => ({ parser: passthrough, locale: DEFAULT_LOCALE }) },
    );
    expect(result).toMatchObject({
      rawRecords: 3,
      created: 1,
      merged: 0,
      rejected: 1,
      writtenEntityTypeIds: [entityTypeId],
    });
    // The write is announced like the API's direct write, in the same transaction (R1.29).
    const events = await tdb.admin<
      { payload: { entityTypeId: string; runId: string } }[]
    >`SELECT payload FROM event_outbox WHERE type = 'records.written' AND tenant_id = ${tenantId}`;
    expect(events.map((e) => e.payload)).toEqual([
      expect.objectContaining({ entityTypeId, runId, created: 1, merged: 0 }),
    ]);
    const [run] = await tdb.admin<
      { status: string; written: number; rejected: number; fetched: number }[]
    >`SELECT status, written, rejected, fetched FROM connector_runs WHERE id = ${runId}`;
    expect(run).toMatchObject({ status: 'succeeded', fetched: 3, written: 1, rejected: 1 });
    const recs = await tdb.admin<
      { data: { code: string; qty: number } }[]
    >`SELECT data FROM records WHERE entity_type_id = ${entityTypeId}`;
    expect(recs).toHaveLength(1);
    expect(recs[0]?.data).toEqual({ code: 'a', qty: 4 });
    const lineage = await tdb.admin<{ n: number }[]>`SELECT count(*)::int AS n FROM record_sources`;
    expect(lineage[0]?.n).toBe(1);
    const rejected = await tdb.admin<
      { errors: { field: string }[] }[]
    >`SELECT errors FROM rejected_records WHERE run_id = ${runId}`;
    expect(rejected[0]?.errors[0]?.field).toBe('qty');
  });

  it('a failing parser marks the run failed without writing records', async () => {
    const runId = await newRun([{ code: 'Z' }]);
    const broken: Parser = {
      kind: 'code',
      parse: async () => {
        throw new Error('boom');
      },
    };
    await expect(
      processParseJob(
        { tenantId, runId },
        { db: tdb.app.db, parserFactory: () => ({ parser: broken, locale: DEFAULT_LOCALE }) },
      ),
    ).rejects.toThrow(/boom/);
    await markRunFailed(tdb.app.db, tenantId, runId, 'boom');
    const [run] = await tdb.admin<
      { status: string; error: string }[]
    >`SELECT status, error FROM connector_runs WHERE id = ${runId}`;
    expect(run).toEqual({ status: 'failed', error: 'boom' });
    const z = await tdb.admin<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM records WHERE data->>'code' = 'Z'`;
    expect(z[0]?.n).toBe(0);
  });
});

describe('outbox.drain', () => {
  it('drains pending events through the bus until the outbox is empty', async () => {
    const ctx = systemContext(tenantId, []);
    await tenantScope(tdb.app.db, ctx, async (tx) => {
      for (let i = 0; i < 5; i += 1) {
        await tx.execute(
          `INSERT INTO event_outbox (id, tenant_id, type, payload, correlation_id, occurred_at) VALUES (gen_random_uuid(), '${tenantId}', 'records.written', '{}', 'c', now())`,
        );
      }
    });
    const lines: string[] = [];
    const bus = createEventBus(tdb.app.db, (l) => void lines.push(l));
    const r = await drainOutbox(bus, 2);
    expect(r.published).toBeGreaterThanOrEqual(5);
    expect(lines.filter((l) => l.startsWith('records.written')).length).toBeGreaterThanOrEqual(5);
    const pending = await tdb.admin<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM event_outbox WHERE published_at IS NULL`;
    expect(pending[0]?.n).toBe(0);
  });
});
