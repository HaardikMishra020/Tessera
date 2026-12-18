import { randomBytes } from 'node:crypto';
import {
  ConnectorRegistry,
  fetchedRecord,
  type ConnectorDefinition,
  type FetchPage,
} from '@tessera/connector-sdk';
import { SecretBox, systemContext } from '@tessera/core';
import { DataSourceRepository, IngestionRepository, tenantScope } from '@tessera/db';
import { seed, startTestDatabase, type TestDatabase } from '@tessera/db/testing';
import { DEFAULT_LOCALE, type Parser } from '@tessera/parser-sdk';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ConnectorRunError,
  markConnectorRunFailed,
  processConnectorRun,
  type ConnectorRunDeps,
} from '../src/processors/connector-run';

let tdb: TestDatabase;
let tenantId: string;
let entityTypeId: string;
const secretBox = SecretBox.fromKey(randomBytes(32));

/** What the fake connector saw on each call, so tests can assert on decrypted config and checkpoints. */
const calls: { token: string; stream: string; checkpoint: unknown }[] = [];
let rowsByPage: Record<string, unknown>[][] = [];
let failOnPage: number | null = null;

const configSchema = z.object({ token: z.string() });
const fake: ConnectorDefinition<z.infer<typeof configSchema>> = {
  key: 'fake_pages',
  name: 'Fake pages',
  description: 'Yields the configured pages',
  configSchema,
  secretFields: ['token'],
  test: async () => ({ ok: true, message: 'ok' }),
  fetch: async function* (config, stream, checkpoint): AsyncIterable<FetchPage> {
    calls.push({ token: config.token, stream, checkpoint });
    for (const [i, rows] of rowsByPage.entries()) {
      if (failOnPage === i) throw new Error(`page ${i} exploded`);
      yield {
        records: rows.map((r) => fetchedRecord(r, String(r['code']))),
        checkpoint: { page: i + 1 },
        done: i === rowsByPage.length - 1,
      };
    }
  },
};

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

function deps(): ConnectorRunDeps {
  const registry = new ConnectorRegistry();
  registry.register(fake);
  return {
    db: tdb.app.db,
    registry,
    secretBox,
    parserFactory: () => ({ parser: passthrough, locale: DEFAULT_LOCALE }),
  };
}

async function newSource(name: string, withParser: boolean): Promise<string> {
  const ctx = systemContext(tenantId, []);
  return tenantScope(tdb.app.db, ctx, async (tx) => {
    const source = await new DataSourceRepository(tx, tenantId).insert({
      connectorType: 'fake_pages',
      name,
      stream: 'things',
      config: { token: secretBox.encrypt('plain-token') },
      schedule: { kind: 'manual', paused: false },
    });
    if (withParser)
      await new IngestionRepository(tx, tenantId).insertParser({
        kind: 'code',
        entityTypeId,
        sourceId: source.id,
        definition: {},
      });
    return source.id;
  });
}

async function sourceRow(id: string) {
  const [row] = await tdb.admin<
    { health: string; checkpoint: unknown; last_run_at: Date | null }[]
  >`SELECT health, checkpoint, last_run_at FROM data_sources WHERE id = ${id}`;
  return row;
}

async function runRows(sourceId: string) {
  return tdb.admin<
    {
      id: string;
      trigger: string;
      status: string;
      fetched: number;
      written: number;
      merged: number;
      rejected: number;
      error: string | null;
      metadata: Record<string, unknown>;
    }[]
  >`SELECT id, trigger, status, fetched, written, merged, rejected, error, metadata
    FROM connector_runs WHERE source_id = ${sourceId} ORDER BY started_at`;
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
});
afterAll(async () => {
  await tdb?.stop();
});

describe('connector.run processor (R2.4, R2.8 to R2.11)', () => {
  it('fetches two pages, keeps raw records once across identical runs, stores the checkpoint and parses with lineage', async () => {
    const sourceId = await newSource('Paged', true);
    rowsByPage = [
      [
        { code: 'A', qty: 1 },
        { code: 'B', qty: 2 },
      ],
      [{ code: 'C', qty: 'many' }],
    ];
    const first = await processConnectorRun({ tenantId, sourceId, trigger: 'schedule' }, deps());
    expect(first).toMatchObject({
      status: 'succeeded',
      pages: 2,
      fetched: 3,
      newRawRecords: 3,
      created: 2,
      merged: 0,
      rejected: 1,
      health: 'warning',
      writtenEntityTypeIds: [entityTypeId],
      awaitingParser: false,
    });
    // The connector received the decrypted secret, the stream and no checkpoint on the first run.
    expect(calls.at(-1)).toEqual({ token: 'plain-token', stream: 'things', checkpoint: null });
    expect(await sourceRow(sourceId)).toMatchObject({ health: 'warning', checkpoint: { page: 2 } });
    expect((await sourceRow(sourceId))?.last_run_at).toBeInstanceOf(Date);
    const [run] = await runRows(sourceId);
    expect(run).toMatchObject({
      trigger: 'schedule',
      status: 'succeeded',
      fetched: 3,
      written: 2,
      merged: 0,
      rejected: 1,
      error: null,
      metadata: { pages: 2, newRawRecords: 3, duplicates: 0, awaitingParser: false },
    });
    expect(first.runId).toBe(run?.id);
    const records = await tdb.admin<{ data: { code: string } }[]>`
      SELECT data FROM records WHERE entity_type_id = ${entityTypeId} ORDER BY data->>'code'`;
    expect(records.map((r) => r.data.code)).toEqual(['A', 'B']);
    const lineage = await tdb.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM record_sources rs JOIN raw_records rr ON rr.id = rs.raw_record_id WHERE rr.run_id = ${run?.id ?? ''}`;
    expect(lineage[0]?.n).toBe(2);
    const events = await tdb.admin<{ type: string; payload: Record<string, unknown> }[]>`
      SELECT type, payload FROM event_outbox WHERE tenant_id = ${tenantId} AND payload->>'runId' = ${run?.id ?? ''} ORDER BY type`;
    expect(events.map((e) => e.type)).toEqual(['records.written', 'sources.run_finished']);
    expect(events[1]?.payload).toMatchObject({
      sourceId,
      status: 'succeeded',
      fetched: 3,
      written: 2,
      rejected: 1,
      health: 'warning',
    });

    // Second run with identical content: everything is a duplicate, nothing new is parsed, and
    // the connector resumes from the stored checkpoint. Health recovers because nothing was rejected.
    const second = await processConnectorRun({ tenantId, sourceId, trigger: 'schedule' }, deps());
    expect(second).toMatchObject({
      status: 'succeeded',
      fetched: 3,
      newRawRecords: 0,
      created: 0,
      merged: 0,
      rejected: 0,
      health: 'healthy',
      writtenEntityTypeIds: [],
    });
    expect(calls.at(-1)?.checkpoint).toEqual({ page: 2 });
    const raws = await tdb.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM raw_records WHERE source_id = ${sourceId}`;
    expect(raws[0]?.n).toBe(3);
    expect((await runRows(sourceId))[1]).toMatchObject({
      status: 'succeeded',
      fetched: 3,
      metadata: { newRawRecords: 0, duplicates: 3 },
    });
  });

  it('stores raw records and marks the run awaiting a parser when the source has none (R2.11)', async () => {
    const sourceId = await newSource('Parserless', false);
    rowsByPage = [[{ code: 'X', qty: 1 }]];
    const result = await processConnectorRun({ tenantId, sourceId, trigger: 'manual' }, deps());
    expect(result).toMatchObject({
      status: 'succeeded',
      fetched: 1,
      newRawRecords: 1,
      created: 0,
      awaitingParser: true,
      health: 'healthy',
    });
    const [run] = await runRows(sourceId);
    expect(run).toMatchObject({ status: 'succeeded', metadata: { awaitingParser: true } });
    const raws = await tdb.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM raw_records WHERE source_id = ${sourceId}`;
    expect(raws[0]?.n).toBe(1);
  });

  it('uses the run the API created for a manual run, and skips a newcomer while it is running (R2.8)', async () => {
    const sourceId = await newSource('Busy', true);
    rowsByPage = [[{ code: 'M', qty: 1 }]];
    const ctx = systemContext(tenantId, []);
    const manualRunId = await tenantScope(
      tdb.app.db,
      ctx,
      async (tx) =>
        (await new IngestionRepository(tx, tenantId).startRun(sourceId, 'manual', {})).id,
    );
    // The scheduler fires while the manual run is still marked running.
    const overlapping = await processConnectorRun(
      { tenantId, sourceId, trigger: 'schedule' },
      deps(),
    );
    expect(overlapping).toMatchObject({ status: 'skipped', reason: 'already_running' });
    let runs = await runRows(sourceId);
    expect(runs).toHaveLength(2);
    expect(runs[1]).toMatchObject({
      trigger: 'schedule',
      status: 'skipped',
      metadata: { skippedFor: manualRunId },
    });
    expect(runs[1]?.error).toMatch(/still running/);
    // The manual run itself proceeds and completes on its own row.
    const manual = await processConnectorRun(
      { tenantId, sourceId, runId: manualRunId, trigger: 'manual' },
      deps(),
    );
    expect(manual).toMatchObject({ runId: manualRunId, status: 'succeeded', created: 1 });
    runs = await runRows(sourceId);
    expect(runs[0]).toMatchObject({ id: manualRunId, trigger: 'manual', status: 'succeeded' });
    // A retried job for a run that already finished does nothing.
    const retry = await processConnectorRun(
      { tenantId, sourceId, runId: manualRunId, trigger: 'manual' },
      deps(),
    );
    expect(retry).toMatchObject({ status: 'skipped', reason: 'run_not_running' });
    expect(await runRows(sourceId)).toHaveLength(2);
  });

  it('a failing connector marks the run failed and the source failing, keeping no raw records of the run', async () => {
    const sourceId = await newSource('Broken', true);
    rowsByPage = [[{ code: 'F1', qty: 1 }], [{ code: 'F2', qty: 2 }]];
    failOnPage = 1;
    const job = { tenantId, sourceId, trigger: 'schedule' as const };
    let caught: unknown;
    try {
      await processConnectorRun(job, deps());
    } catch (e) {
      caught = e;
    } finally {
      failOnPage = null;
    }
    expect(caught).toBeInstanceOf(ConnectorRunError);
    const error = caught as ConnectorRunError;
    expect(error.message).toMatch(/page 1 exploded/);
    expect(error.sourceId).toBe(sourceId);
    // One transaction per run: the first page's raw records rolled back with the failure.
    const raws = await tdb.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM raw_records WHERE source_id = ${sourceId}`;
    expect(raws[0]?.n).toBe(0);
    await markConnectorRunFailed(tdb.app.db, job, error);
    const runs = await runRows(sourceId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ trigger: 'schedule', status: 'failed' });
    expect(runs[0]?.error).toMatch(/page 1 exploded/);
    expect(await sourceRow(sourceId)).toMatchObject({ health: 'failing', checkpoint: null });
    const events = await tdb.admin<{ payload: Record<string, unknown> }[]>`
      SELECT payload FROM event_outbox WHERE type = 'sources.run_finished' AND payload->>'sourceId' = ${sourceId}`;
    expect(events).toHaveLength(1);
    expect(events[0]?.payload).toMatchObject({ status: 'failed', health: 'failing' });
    const records = await tdb.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM records WHERE data->>'code' LIKE 'F%'`;
    expect(records[0]?.n).toBe(0);
  });

  it('an unknown connector type fails the run the same way', async () => {
    const sourceId = await newSource('Orphan', false);
    await tdb.admin`UPDATE data_sources SET connector_type = 'vanished' WHERE id = ${sourceId}`;
    const job = { tenantId, sourceId, trigger: 'manual' as const };
    await expect(processConnectorRun(job, deps())).rejects.toThrow(/No connector is registered/);
  });
});
