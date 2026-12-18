import { resolve } from 'node:path';
import { MemoryObjectStorage } from '@tessera/connector-sdk';
import { systemContext } from '@tessera/core';
import {
  ConfigObjectRepository,
  EntityTypeRepository,
  executeCompiled,
  seedDemo,
  SemanticDefinitionRepository,
  tenantScope,
  type DemoSeedResult,
  type ParseRunner,
} from '@tessera/db';
import { seed, startTestDatabase, type TestDatabase } from '@tessera/db/testing';
import { dimensionSchema, metricSchema } from '@tessera/schemas';
import {
  buildModel,
  compile,
  postgresJsonbDialect,
  type MetricDef,
  type SemanticModelDefinition,
  type SemanticQuery,
} from '@tessera/semantic';
import { validateWidget } from '@tessera/widgets/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parserFactory } from '../src/parsers';
import { processParseJob } from '../src/processors/upload-parse';

/**
 * The demo seed (Spec 02, T2.10) against a disposable database: the tenant, records, definitions
 * and pages land through the worker's own parse step, a second run changes nothing but the
 * `demo_source` stand-in rows, and the published pages' queries answer through the semantic layer.
 */
const ROOT = resolve(import.meta.dirname, '../../..');

/** Fixture facts the Spec 01 gate established for transactions-500.csv and parties.csv. */
const EXPECTED = { rawTransactions: 520, typedTransactions: 512, rejected: 8, parties: 6 };

let tdb: TestDatabase;
let first: DemoSeedResult;
let second: DemoSeedResult;

const PLATFORM_TABLES = [
  'entity_types',
  'data_sources',
  'connector_runs',
  'raw_records',
  'parsers',
  'records',
  'record_sources',
  'rejected_records',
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

async function runSeed(): Promise<DemoSeedResult> {
  const parseRun: ParseRunner = (job) => processParseJob(job, { db: tdb.app.db, parserFactory });
  return seedDemo(tdb.admin, tdb.app.db, {
    tenantUserPassword: 'tenant-local-password',
    fixturesDir: resolve(ROOT, 'fixtures'),
    storage: new MemoryObjectStorage(),
    parseRun,
    validateWidget,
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

async function semanticQuery(
  tenantId: string,
  query: SemanticQuery,
): Promise<Record<string, unknown>[]> {
  const model = buildModel(await modelDefinition(tenantId));
  const compiled = compile(query, model, postgresJsonbDialect);
  return tenantScope(tdb.app.db, systemContext(tenantId, []), (tx) =>
    executeCompiled(tx, compiled.sql, compiled.params),
  );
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
      party: EXPECTED.parties,
      item: 0,
      transaction: EXPECTED.typedTransactions,
    });
    expect(first.definitions).toBe(7);
    expect(first.pages).toEqual(['overview', 'by_region']);
    expect(first.demoSource).toEqual({ rows: 300, added: 300 });
  });

  it('is idempotent: a second run leaves every platform table as it was', async () => {
    expect(second.tenant.id).toBe(first.tenant.id);
    expect(second.entityTypes).toEqual(first.entityTypes);
    expect(second.uploads.map((u) => u.skipped)).toEqual([true, true]);
    expect(second.records).toEqual(first.records);
    expect(await countRows(first.tenant.id)).toEqual(await countRows(second.tenant.id));
    const counts = await countRows(first.tenant.id);
    expect(counts['raw_records']).toBe(EXPECTED.rawTransactions + EXPECTED.parties);
    expect(counts['records']).toBe(EXPECTED.typedTransactions + EXPECTED.parties);
    expect(counts['rejected_records']).toBe(EXPECTED.rejected);
    expect(counts['connector_runs']).toBe(2);
    expect(counts['config_objects']).toBe(3);
    // One draft and one published history row per object, written once.
    expect(counts['config_object_versions']).toBe(6);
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
    expect(total).toBe(EXPECTED.typedTransactions);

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

  it('keeps the demo tenant invisible to the other seeded tenants', async () => {
    const [other] = await tdb.admin<
      { id: string }[]
    >`SELECT id FROM tenants WHERE slug = 'tenant-a'`;
    const otherId = other?.id ?? '';
    const seen = await tenantScope(tdb.app.db, systemContext(otherId, []), async (tx) => ({
      types: await new EntityTypeRepository(tx, otherId).list(),
      page: await new ConfigObjectRepository(tx, otherId).byKey('page', 'overview'),
    }));
    expect(seen.types).toEqual([]);
    expect(seen.page).toBeNull();
  });
});
