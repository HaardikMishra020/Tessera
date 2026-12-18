import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fakeGateway } from '@tessera/ai/testing';
import {
  ConnectorRegistry,
  fetchedRecord,
  MemoryObjectStorage,
  type ConnectorDefinition,
  type FetchPage,
} from '@tessera/connector-sdk';
import { InMemoryAiUsageStore, SecretBox, systemContext } from '@tessera/core';
import {
  ConfigObjectRepository,
  DataSourceRepository,
  DEMO_DOCUMENTS,
  DEMO_FX_RATES,
  DEMO_REPORTING_CURRENCY,
  DEMO_SOURCE_NAMES,
  EntityTypeRepository,
  executeCompiled,
  readCurrencySettings,
  seedDemo,
  SemanticDefinitionRepository,
  tenantScope,
  type ConnectorRunner,
  type DemoSeedResult,
  type ParseRunner,
} from '@tessera/db';
import { seed, startTestDatabase, type TestDatabase } from '@tessera/db/testing';
import { dimensionSchema, metricSchema } from '@tessera/schemas';
import {
  buildModel,
  compile,
  currencyWarnings,
  postgresJsonbDialect,
  type CurrencyOptions,
  type MetricDef,
  type QueryWarning,
  type SemanticModelDefinition,
  type SemanticQuery,
} from '@tessera/semantic';
import { validateWidget } from '@tessera/widgets/schemas';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parserFactory } from '../src/parsers';
import { processConnectorRun } from '../src/processors/connector-run';
import { processParseJob } from '../src/processors/upload-parse';

/**
 * The demo seed (Spec 02, T2.10) against a disposable database: the tenant, records, definitions
 * and pages land through the worker's own parse step, the three live sources are created with
 * encrypted secrets and mapping parsers and run once through the worker's `processConnectorRun`,
 * a second run changes nothing but the `demo_source` stand-in rows (which the database source
 * then picks up), and the published pages' queries answer through the semantic layer.
 *
 * The connector modules cannot be imported here (apps never depend on modules), so `rest_api` and
 * `postgres` are fakes with the real connectors' keys and secret fields: the REST fake serves
 * `fixtures/demo/*.json` the way the stand-in server does, the database fake reads the
 * `demo_source.movements` table the seed fills, above the stored cursor. The `pdf` fake accepts
 * files as the PDF connector does, and the AI parser of the PDF source runs on the fake provider
 * with the recorded outputs of packages/ai/fixtures (Spec 03, T3.6).
 */
const ROOT = resolve(import.meta.dirname, '../../..');

/** Fixture facts the Spec 01 gate established for transactions-500.csv and parties.csv. */
const EXPECTED = { rawTransactions: 520, typedTransactions: 512, rejected: 8, parties: 6 };
/** `fixtures/demo/`: 8 parties (6 of the CSV plus 2), 400 REST movements, 300 database movements. */
const LIVE = { parties: 8, newParties: 2, restMovements: 400, dbMovements: 300, addedOnRerun: 5 };
const DEMO_SERVER_URL = 'http://localhost:4600';
const DATABASE_URL = 'postgres://reader:reader-password@stand-in.local:5432/source';
/**
 * The three demo statements with the recorded fake outputs and the demo threshold of 0.95: the
 * printed rows (8 + 40, confidence 0.97) are written, the scanned statement's six rows (0.9, and
 * ST-904 at 0.55) wait for review.
 */
const PDF = { files: 3, written: 48, queued: 6 };

let tdb: TestDatabase;
let first: DemoSeedResult;
let second: DemoSeedResult;
const secretBox = SecretBox.fromKey(randomBytes(32));
const storage = new MemoryObjectStorage();
const aiUsage = new InMemoryAiUsageStore();
const ai = fakeGateway([], { includeRecorded: true, store: aiUsage });
/** Connection strings the database fake received: the seed must hand the connector the plaintext. */
const databaseConnections: string[] = [];

const PLATFORM_TABLES = [
  'entity_types',
  'data_sources',
  'connector_runs',
  'raw_records',
  'parsers',
  'records',
  'record_sources',
  'rejected_records',
  'review_items',
  'semantic_definitions',
  'config_objects',
  'config_object_versions',
  'users',
  'roles',
] as const;

async function countRows(tenantId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of PLATFORM_TABLES) {
    const [row] = await tdb.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM ${tdb.admin(table)} WHERE tenant_id = ${tenantId}`;
    counts[table] = row?.n ?? 0;
  }
  return counts;
}

async function fixture(name: string): Promise<Record<string, unknown>[]> {
  return JSON.parse(await readFile(resolve(ROOT, 'fixtures/demo', name), 'utf8')) as Record<
    string,
    unknown
  >[];
}

/** The REST stand-in's two routes, as `fixtures/demo/*.json` serve them, without a socket. */
const restFake: ConnectorDefinition<{ url: string; idField?: string | undefined }> = {
  key: 'rest_api',
  name: 'REST API (fake)',
  description: 'Serves fixtures/demo',
  configSchema: z.looseObject({ url: z.string(), idField: z.string().optional() }),
  secretFields: ['auth.token', 'auth.password', 'auth.value'],
  test: async () => ({ ok: true, message: 'ok' }),
  fetch: async function* (config): AsyncIterable<FetchPage> {
    const path = new URL(config.url).pathname;
    const rows = await fixture(path === '/api/parties' ? 'parties.json' : 'movements.json');
    const size = 100;
    for (let page = 0; page * size < rows.length; page++) {
      const slice = rows.slice(page * size, (page + 1) * size);
      yield {
        records: slice.map((r) =>
          fetchedRecord(r, config.idField ? String(r[config.idField]) : null),
        ),
        checkpoint: { page: page + 1 },
        done: (page + 1) * size >= rows.length,
      };
    }
  },
};

/** The database stand-in read in cursor order above the checkpoint, as the Postgres connector does. */
const postgresFake: ConnectorDefinition<{ connectionString: string }> = {
  key: 'postgres',
  name: 'Postgres (fake)',
  description: 'Reads demo_source.movements',
  configSchema: z.looseObject({ connectionString: z.string() }),
  secretFields: ['connectionString'],
  test: async () => ({ ok: true, message: 'ok' }),
  fetch: async function* (config, _stream, checkpoint): AsyncIterable<FetchPage> {
    databaseConnections.push(config.connectionString);
    const since =
      checkpoint && typeof checkpoint === 'object' && 'value' in checkpoint
        ? String((checkpoint as { value: unknown }).value)
        : null;
    const rows = await tdb.app.sql<Record<string, string>[]>`
      SELECT id::text, reference, occurred_at::text, amount::text, currency, counterparty, category,
             updated_at::text
      FROM demo_source.movements
      WHERE ${since === null ? tdb.app.sql`true` : tdb.app.sql`updated_at > ${since}::timestamptz`}
      ORDER BY updated_at, id`;
    const last = rows.at(-1);
    yield {
      records: rows.map((r) => fetchedRecord(r, r['id'] ?? null)),
      checkpoint: last ? { column: 'updated_at', value: last['updated_at'] } : checkpoint,
      done: true,
    };
  },
};

/** The PDF connector's file intake, without reading the PDF: every `.pdf` is accepted. */
const pdfFake: ConnectorDefinition<{ description?: string | undefined }> = {
  key: 'pdf',
  name: 'PDF documents (fake)',
  description: 'Receives PDF files by upload',
  configSchema: z.object({ description: z.string().optional() }),
  secretFields: [],
  test: async () => ({ ok: true, message: 'ok' }),
  fetch: async function* (): AsyncIterable<FetchPage> {
    yield* [];
  },
  files: {
    extensions: ['.pdf'],
    maxBytes: 32 * 1024 * 1024,
    inspect: async (file) => ({
      ok: true,
      contentType: 'application/pdf',
      summary: { pageCount: file.name.includes('2026-10') ? 2 : 1 },
    }),
  },
};

function registry(): ConnectorRegistry {
  const r = new ConnectorRegistry();
  r.register(restFake);
  r.register(postgresFake);
  r.register(pdfFake);
  return r;
}

async function runSeed(): Promise<DemoSeedResult> {
  const parseRun: ParseRunner = (job) =>
    processParseJob(job, {
      db: tdb.app.db,
      parserFactory,
      ai: { gateway: ai.gateway, documents: storage },
    });
  const connectors = registry();
  const runConnector: ConnectorRunner = (job) =>
    processConnectorRun(job, { db: tdb.app.db, registry: connectors, secretBox, parserFactory });
  return seedDemo(tdb.admin, tdb.app.db, {
    tenantUserPassword: 'tenant-local-password',
    fixturesDir: resolve(ROOT, 'fixtures'),
    storage,
    parseRun,
    validateWidget,
    connectors,
    secretBox,
    sources: { demoServerUrl: DEMO_SERVER_URL, databaseUrl: DATABASE_URL },
    runConnector,
  });
}

/** The tenant's semantic model from its stored configuration, as the API builds it. */
async function modelDefinition(tenantId: string): Promise<SemanticModelDefinition> {
  return tenantScope(tdb.app.db, systemContext(tenantId, []), async (tx) => {
    const types = await new EntityTypeRepository(tx, tenantId).list();
    const definitions = await new SemanticDefinitionRepository(tx, tenantId).list();
    return {
      entityTypes: types.map((t) => ({
        id: t.id,
        key: t.key,
        name: t.definition.name,
        fields: t.definition.fields.map((f) => ({
          key: f.key,
          name: f.name,
          type: f.type,
          ...(f.referenceTo ? { referenceTo: f.referenceTo } : {}),
        })),
        ...(t.definition.timeField ? { timeField: t.definition.timeField } : {}),
      })),
      relations: types.flatMap((t) =>
        t.definition.fields
          .filter((f) => f.type === 'reference' && f.referenceTo)
          .map((f) => ({ fromEntity: t.key, field: f.key, toEntity: f.referenceTo ?? '' })),
      ),
      dimensions: definitions
        .filter((d) => d.kind === 'dimension')
        .map((d) => dimensionSchema.parse(d.definition)),
      metrics: definitions
        .filter((d) => d.kind === 'metric')
        .map((d) => metricSchema.parse(d.definition) as MetricDef),
    };
  });
}

/**
 * Runs a query the way the API does: with the tenant's reporting currency and published rate table
 * (R2.22), returning the rows and the missing-rate warnings (R2.23). `currency` overrides them.
 */
async function semanticResult(
  tenantId: string,
  query: SemanticQuery,
  currency?: CurrencyOptions,
): Promise<{ rows: Record<string, unknown>[]; warnings: QueryWarning[] }> {
  const model = buildModel(await modelDefinition(tenantId));
  return tenantScope(tdb.app.db, systemContext(tenantId, []), async (tx) => {
    const options = currency ?? (await readCurrencySettings(tx, tenantId));
    const compiled = compile(query, model, postgresJsonbDialect, { currency: options });
    const rows = await executeCompiled(tx, compiled.sql, compiled.params);
    const check = compiled.currencyCheck
      ? await executeCompiled(tx, compiled.currencyCheck.sql, compiled.currencyCheck.params)
      : [];
    return { rows, warnings: currencyWarnings(check) };
  });
}

async function semanticQuery(
  tenantId: string,
  query: SemanticQuery,
): Promise<Record<string, unknown>[]> {
  return (await semanticResult(tenantId, query)).rows;
}

async function liveSourceRows(tenantId: string) {
  return tdb.admin<
    {
      id: string;
      name: string;
      connector_type: string;
      schedule: { kind: string; everyMinutes?: number };
      config: Record<string, unknown>;
      health: string;
      last_run_at: Date | null;
      checkpoint: unknown;
      parsers: number;
      runs: number;
    }[]
  >`
    SELECT ds.id, ds.name, ds.connector_type, ds.schedule, ds.config, ds.health, ds.last_run_at,
           ds.checkpoint,
           (SELECT count(*)::int FROM parsers p WHERE p.source_id = ds.id AND p.status = 'active') AS parsers,
           (SELECT count(*)::int FROM connector_runs r WHERE r.source_id = ds.id AND r.status = 'succeeded') AS runs
    FROM data_sources ds
    WHERE ds.tenant_id = ${tenantId} AND ds.connector_type NOT IN ('upload', 'pdf')
    ORDER BY ds.name`;
}

beforeAll(async () => {
  tdb = await startTestDatabase();
  await seed(tdb.admin, tdb.app.db, {
    platformAdminEmail: 'a@t.local',
    platformAdminPassword: 'admin-local-password',
    tenantUserPassword: 'tenant-local-password',
  });
  first = await runSeed();
  second = await runSeed();
}, 300_000);
afterAll(async () => {
  await tdb?.stop();
});

const totalTransactions =
  EXPECTED.typedTransactions +
  LIVE.restMovements +
  LIVE.dbMovements +
  PDF.written +
  LIVE.addedOnRerun;

describe('demo seed', () => {
  it('builds the demo tenant with the fixtures parsed through the worker code path', () => {
    expect(first.tenant.slug).toBe('demo');
    expect(first.tenant.users).toEqual(['admin@demo.local', 'viewer@demo.local']);
    expect(Object.keys(first.entityTypes).sort()).toEqual(['item', 'party', 'transaction']);
    const transactions = first.uploads.find((u) => u.entityType === 'transaction');
    expect(transactions).toMatchObject({
      skipped: false,
      rawRecords: EXPECTED.rawTransactions,
      created: EXPECTED.typedTransactions,
      merged: 0,
      rejected: EXPECTED.rejected,
    });
    expect(first.uploads.find((u) => u.entityType === 'party')).toMatchObject({
      skipped: false,
      rawRecords: EXPECTED.parties,
      created: EXPECTED.parties,
      rejected: 0,
    });
    expect(first.records).toEqual({
      party: LIVE.parties,
      item: 0,
      transaction: EXPECTED.typedTransactions + LIVE.restMovements + LIVE.dbMovements + PDF.written,
    });
    expect(first.definitions).toBe(7);
    expect(first.pages).toEqual(['overview', 'by_region']);
    expect(first.demoSource).toEqual({ rows: 300, added: 300 });
  });

  it('creates the three live sources with schedules, encrypted secrets and mapping parsers (R2.19)', async () => {
    expect(first.sources.map((s) => [s.name, s.connector, s.created])).toEqual([
      [DEMO_SOURCE_NAMES.partiesApi, 'rest_api', true],
      [DEMO_SOURCE_NAMES.movementsApi, 'rest_api', true],
      [DEMO_SOURCE_NAMES.movementsDatabase, 'postgres', true],
    ]);
    const rows = await liveSourceRows(first.tenant.id);
    expect(rows.map((r) => [r.name, r.schedule.kind, r.schedule.everyMinutes ?? null])).toEqual([
      [DEMO_SOURCE_NAMES.movementsApi, 'interval', 15],
      [DEMO_SOURCE_NAMES.movementsDatabase, 'interval', 5],
      [DEMO_SOURCE_NAMES.partiesApi, 'manual', null],
    ]);
    for (const row of rows) expect(row.parsers).toBe(1);

    // The connection string is stored as a self-describing token, never in clear (R2.6).
    const database = rows.find((r) => r.connector_type === 'postgres');
    const stored = database?.config['connectionString'];
    expect(typeof stored === 'string' && stored.startsWith('enc:v1:')).toBe(true);
    expect(stored).not.toContain('reader-password');
    expect(secretBox.decrypt(stored as string)).toBe(DATABASE_URL);
    expect(databaseConnections.every((c) => c === DATABASE_URL)).toBe(true);
    // The REST configuration carries the connector schema's defaults, as `POST /sources` stores it.
    const api = rows.find((r) => r.name === DEMO_SOURCE_NAMES.movementsApi);
    expect(api?.config).toMatchObject({
      url: `${DEMO_SERVER_URL}/api/movements`,
      recordsPath: 'items',
      idField: 'id',
      pagination: { kind: 'page', param: 'page', start: 1, sizeParam: 'size', size: 100 },
      auth: { kind: 'none' },
    });
    // The audit row of each creation holds the masked document.
    const audited = await tdb.admin<{ cs: string | null }[]>`
      SELECT after->'config'->>'connectionString' AS cs FROM audit_log
      WHERE tenant_id = ${first.tenant.id} AND action = 'sources.create'
        AND after->>'connector' = 'postgres'`;
    expect(audited).toHaveLength(1);
    expect(audited[0]?.cs).not.toContain('enc:v1:');
    expect(audited[0]?.cs).not.toContain('reader-password');
  });

  it('runs every live source once so typed records with lineage are there from the start', async () => {
    expect(first.sources.map((s) => s.run && [s.run.status, s.run.fetched, s.run.created])).toEqual(
      [
        ['succeeded', LIVE.parties, LIVE.newParties],
        ['succeeded', LIVE.restMovements, LIVE.restMovements],
        ['succeeded', LIVE.dbMovements, LIVE.dbMovements],
      ],
    );
    expect(first.sources[0]?.run?.merged).toBe(LIVE.parties - LIVE.newParties);
    const rows = await liveSourceRows(first.tenant.id);
    for (const row of rows) {
      expect(row.health).toBe('healthy');
      expect(row.last_run_at).toBeInstanceOf(Date);
    }
    // Every typed record of the REST source points back to a raw record of its run.
    const api = rows.find((r) => r.name === DEMO_SOURCE_NAMES.movementsApi);
    const [lineage] = await tdb.admin<{ records: number; raws: number }[]>`
      SELECT count(DISTINCT rs.record_id)::int AS records, count(DISTINCT rs.raw_record_id)::int AS raws
      FROM record_sources rs
      JOIN raw_records rr ON rr.id = rs.raw_record_id
      JOIN connector_runs cr ON cr.id = rr.run_id
      WHERE rr.source_id = ${api?.id ?? ''} AND cr.status = 'succeeded' AND cr.trigger = 'manual'`;
    expect(lineage).toEqual({ records: LIVE.restMovements, raws: LIVE.restMovements });
  });

  it('is idempotent: a second run creates no source twice and reruns only the database source', async () => {
    expect(second.tenant.id).toBe(first.tenant.id);
    expect(second.entityTypes).toEqual(first.entityTypes);
    expect(second.uploads.map((u) => u.skipped)).toEqual([true, true]);
    expect(second.sources.map((s) => s.sourceId)).toEqual(first.sources.map((s) => s.sourceId));
    expect(second.sources.map((s) => s.created)).toEqual([false, false, false]);
    expect(second.sources.map((s) => s.notRunBecause ?? null)).toEqual([
      'already_succeeded',
      'already_succeeded',
      null,
    ]);
    // The five rows `add_movements` added are the only new records: incremental pickup (R2.20).
    expect(second.sources[2]?.run).toMatchObject({
      status: 'succeeded',
      fetched: LIVE.addedOnRerun,
      newRawRecords: LIVE.addedOnRerun,
      created: LIVE.addedOnRerun,
      merged: 0,
      rejected: 0,
    });
    expect(second.records).toEqual({
      party: LIVE.parties,
      item: 0,
      transaction: totalTransactions,
    });

    const rows = await liveSourceRows(first.tenant.id);
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => [r.name, r.runs])).toEqual([
      [DEMO_SOURCE_NAMES.movementsApi, 1],
      [DEMO_SOURCE_NAMES.movementsDatabase, 2],
      [DEMO_SOURCE_NAMES.partiesApi, 1],
    ]);
    const counts = await countRows(first.tenant.id);
    expect(counts['data_sources']).toBe(6); // two upload sources, three live sources, one PDF source
    expect(counts['parsers']).toBe(6);
    expect(counts['connector_runs']).toBe(2 + 4 + 1);
    expect(counts['raw_records']).toBe(
      EXPECTED.rawTransactions +
        EXPECTED.parties +
        LIVE.parties +
        LIVE.restMovements +
        LIVE.dbMovements +
        LIVE.addedOnRerun +
        PDF.files,
    );
    expect(counts['records']).toBe(totalTransactions + LIVE.parties);
    expect(counts['rejected_records']).toBe(EXPECTED.rejected);
    expect(counts['review_items']).toBe(PDF.queued);
    expect(counts['config_objects']).toBe(4); // two pages, the menu and the rate table
    // One draft and one published history row per object, written once.
    expect(counts['config_object_versions']).toBe(8);
  });

  it('creates the PDF source with the AI parser and parses the statements (Spec 03, R3.26)', async () => {
    const documents = first.documents;
    expect(documents).toMatchObject({
      name: DEMO_DOCUMENTS.sourceName,
      created: true,
      uploaded: PDF.files,
      parse: {
        rawRecords: PDF.files,
        created: PDF.written,
        merged: 0,
        rejected: 0,
        queued: PDF.queued,
      },
      pendingReview: PDF.queued,
    });
    expect(documents.notParsedBecause).toBeUndefined();
    const sourceId = documents.sourceId ?? '';

    const [source] = await tdb.admin<
      { name: string; connector_type: string; health: string; config: Record<string, unknown> }[]
    >`SELECT name, connector_type, health, config FROM data_sources WHERE id = ${sourceId}`;
    expect(source).toMatchObject({ name: 'Statements', connector_type: 'pdf', health: 'healthy' });
    expect(source?.config['description']).toEqual(DEMO_DOCUMENTS.description);

    // The fixture's parser on `transaction`, with the demo threshold.
    const parsers = await tdb.admin<{ kind: string; definition: Record<string, unknown> }[]>`
      SELECT kind, definition FROM parsers WHERE source_id = ${sourceId} AND status = 'active'`;
    expect(parsers).toHaveLength(1);
    expect(parsers[0]?.kind).toBe('ai');
    expect(parsers[0]?.definition).toMatchObject({
      kind: 'ai',
      entityType: 'transaction',
      confidenceThreshold: DEMO_DOCUMENTS.confidenceThreshold,
    });

    // One raw record per statement, its file in object storage under the content hash.
    const raws = await tdb.admin<
      { external_id: string; storage_key: string; payload: Record<string, unknown> }[]
    >`SELECT external_id, storage_key, payload FROM raw_records WHERE source_id = ${sourceId} ORDER BY external_id`;
    expect(raws.map((r) => r.external_id)).toEqual([...DEMO_DOCUMENTS.files].sort());
    for (const raw of raws) {
      expect(raw.storage_key).toMatch(/\/files\/[0-9a-f]{64}\.pdf$/);
      expect(raw.payload).toMatchObject({
        contentType: 'application/pdf',
        storageKey: raw.storage_key,
      });
      const stored = await storage.get(raw.storage_key);
      expect(new TextDecoder().decode(stored.slice(0, 5))).toBe('%PDF-');
    }

    // Written records keep their lineage to the statement they came from.
    const [lineage] = await tdb.admin<{ records: number; raws: number }[]>`
      SELECT count(DISTINCT rs.record_id)::int AS records, count(DISTINCT rs.raw_record_id)::int AS raws
      FROM record_sources rs JOIN raw_records rr ON rr.id = rs.raw_record_id
      WHERE rr.source_id = ${sourceId}`;
    expect(lineage).toEqual({ records: PDF.written, raws: 2 });

    // The scanned statement's rows wait for review, ST-904 with the lowest confidence.
    const items = await tdb.admin<{ reference: string; confidence: number; status: string }[]>`
      SELECT "values"->>'reference' AS reference, confidence, status FROM review_items
      WHERE source_id = ${sourceId} ORDER BY "values"->>'reference'`;
    expect(items.map((i) => i.reference)).toEqual([
      'ST-901',
      'ST-902',
      'ST-903',
      'ST-904',
      'ST-905',
      'ST-906',
    ]);
    expect(items.every((i) => i.status === 'pending')).toBe(true);
    expect(items.find((i) => i.reference === 'ST-904')?.confidence).toBeCloseTo(0.55);

    // One model call per statement through the gateway, and the writes audited as the API does.
    expect(aiUsage.rows.map((r) => [r.purpose, r.outcome])).toEqual(
      Array.from({ length: PDF.files }, () => ['extract_records', 'ok']),
    );
    const audited = await tdb.admin<{ action: string }[]>`
      SELECT action FROM audit_log WHERE tenant_id = ${first.tenant.id}
        AND (target_id = ${sourceId} OR after->>'sourceId' = ${sourceId}
          OR target_id IN (SELECT id::text FROM parsers WHERE source_id = ${sourceId}))
      ORDER BY id`;
    expect(audited.map((a) => a.action)).toEqual([
      'sources.create',
      'parsers.create',
      'sources.files_upload',
    ]);
  });

  it('uploads, extracts and queues nothing again on a rerun (idempotent with the fake provider)', async () => {
    expect(second.documents).toMatchObject({
      sourceId: first.documents.sourceId,
      created: false,
      uploaded: 0,
      runId: null,
      parse: null,
      notParsedBecause: 'already_parsed',
      pendingReview: PDF.queued,
    });
    // No second model call; raw records, records and review items are counted in the test above.
    expect(aiUsage.rows).toHaveLength(PDF.files);
    const [runs] = await tdb.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM connector_runs WHERE source_id = ${first.documents.sourceId ?? ''}`;
    expect(runs?.n).toBe(1);
  });

  it('varies only the demo_source stand-in on a rerun, so new rows arrive (R2.20)', async () => {
    expect(second.demoSource).toEqual({ rows: 305, added: 5 });
    // The five added rows continue the reference sequence and are dated the day of the rerun.
    const added = await tdb.admin<{ reference: string; today: boolean }[]>`
      SELECT reference, occurred_at = current_date AS today
      FROM demo_source.movements WHERE id > 300 ORDER BY id`;
    expect(added.map((r) => r.reference)).toEqual([
      'DB-000301',
      'DB-000302',
      'DB-000303',
      'DB-000304',
      'DB-000305',
    ]);
    expect(added.every((r) => r.today)).toBe(true);
    // The application role can read the stand-in, as the Postgres connector will.
    const rows = await tdb.app.sql<{ reference: string }[]>`
      SELECT reference FROM demo_source.movements ORDER BY id LIMIT 1`;
    expect(rows[0]?.reference).toMatch(/^DB-\d{6}$/);
  });

  it('publishes the overview page once and keeps version 1 live after the rerun', async () => {
    const page = await tenantScope(tdb.app.db, systemContext(first.tenant.id, []), (tx) =>
      new ConfigObjectRepository(tx, first.tenant.id).byKey('page', 'overview'),
    );
    expect(page?.published?.kind).toBe('page');
    expect(page?.publishedVersion).toBe(1);
    expect(page?.draftVersion).toBe(1);
    if (page?.published?.kind !== 'page') throw new Error('overview page is not published');
    expect(page.published.widgets.map((w) => w.type)).toEqual([
      'filter_bar',
      'kpi_card',
      'kpi_card',
      'kpi_card',
      'line_chart',
      'bar_chart',
      'table',
    ]);
  });

  it('answers the dashboard queries through the semantic layer', async () => {
    const byCategory = await semanticQuery(first.tenant.id, {
      metrics: ['total_amount', 'record_count'],
      dimensions: ['transaction.category'],
      filters: [],
      orderBy: [{ ref: 'total_amount', dir: 'desc' }],
    });
    expect(byCategory).toHaveLength(5);
    expect(byCategory.map((r) => r['transaction.category']).sort()).toEqual([
      'rent',
      'services',
      'supplies',
      'travel',
      'utilities',
    ]);
    const total = byCategory.reduce((sum, r) => sum + Number(r['record_count']), 0);
    expect(total).toBe(totalTransactions);

    // The by-region page groups transactions by a field of the referenced party.
    const byRegion = await semanticQuery(first.tenant.id, {
      metrics: ['total_amount', 'average_amount'],
      dimensions: ['party.region'],
      filters: [],
    });
    expect(byRegion.map((r) => r['party.region']).sort()).toEqual([
      'east',
      'north',
      'south',
      'west',
    ]);
    for (const row of byRegion) expect(Number(row['average_amount'])).toBeGreaterThan(0);

    const byMonth = await semanticQuery(first.tenant.id, {
      metrics: ['total_amount'],
      dimensions: [],
      filters: [],
      time: {
        field: 'transaction.occurred_at',
        from: '2026-01-01',
        to: '2027-01-01',
        grain: 'month',
      },
    });
    expect(byMonth).toHaveLength(12);
  });

  it('reports in GBP, converting EUR through the published rate table (R2.22, R2.23)', async () => {
    const settings = await tenantScope(tdb.app.db, systemContext(first.tenant.id, []), (tx) =>
      readCurrencySettings(tx, first.tenant.id),
    );
    expect(settings.reportingCurrency).toBe(DEMO_REPORTING_CURRENCY);
    expect(settings.rates).toEqual({
      baseCurrency: 'GBP',
      rates: DEMO_FX_RATES.rates,
    });
    // The setting was written once, with its audit row.
    const audited = await tdb.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit_log
      WHERE tenant_id = ${first.tenant.id} AND action = 'tenant.settings.update'`;
    expect(audited[0]?.n).toBe(1);

    const query: SemanticQuery = { metrics: ['total_amount'], dimensions: [], filters: [] };
    const converted = await semanticResult(first.tenant.id, query);
    // Every amount has a rate: nothing is left out and nothing is warned about.
    expect(converted.warnings).toEqual([]);
    expect(converted.rows).toHaveLength(1);

    // Without the rate table the same total is split by currency: pounds and euros.
    const split = await semanticResult(first.tenant.id, query, {});
    const byCurrency = new Map(split.rows.map((r) => [r['currency'], Number(r['total_amount'])]));
    expect([...byCurrency.keys()].sort()).toEqual(['EUR', 'GBP']);
    const gbp = byCurrency.get('GBP') ?? 0;
    const eur = byCurrency.get('EUR') ?? 0;
    const total = Number(converted.rows[0]?.['total_amount']);
    // EUR rates lie between 0.82 and 0.88 pounds, so the converted total sits between the bounds.
    expect(total).toBeGreaterThan(gbp + eur * 0.82);
    expect(total).toBeLessThan(gbp + eur * 0.88);

    // A rate table that starts after the data leaves the earlier EUR amounts out, with a warning.
    const late = await semanticResult(first.tenant.id, query, {
      reportingCurrency: 'GBP',
      rates: {
        baseCurrency: 'GBP',
        rates: [{ currency: 'EUR', validFrom: '2026-06-01', rate: '0.85' }],
      },
    });
    expect(late.warnings.map((w) => w.currency)).toEqual(['EUR']);
    expect((late.warnings[0]?.missingFrom ?? '') < '2026-06-01').toBe(true);
    expect(Number(late.rows[0]?.['total_amount'])).toBeLessThan(total);
  });

  it('keeps the demo tenant invisible to the other seeded tenants', async () => {
    const [other] = await tdb.admin<
      { id: string }[]
    >`SELECT id FROM tenants WHERE slug = 'tenant-a'`;
    const otherId = other?.id ?? '';
    const seen = await tenantScope(tdb.app.db, systemContext(otherId, []), async (tx) => ({
      types: await new EntityTypeRepository(tx, otherId).list(),
      page: await new ConfigObjectRepository(tx, otherId).byKey('page', 'overview'),
      sources: await new DataSourceRepository(tx, otherId).list(),
    }));
    expect(seen.types).toEqual([]);
    expect(seen.page).toBeNull();
    expect(seen.sources).toEqual([]);
  });
});
