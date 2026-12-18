import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  canonicalJson,
  fetchedRecord,
  parseTabular,
  type ConnectorRegistry,
  type ObjectStorage,
} from '@tessera/connector-sdk';
import {
  createEvent,
  encryptFields,
  hashPassword,
  maskFields,
  systemContext,
  type SecretBox,
  type TenantContext,
} from '@tessera/core';
import {
  dimensionSchema,
  fxRatesSchema,
  mappingParserSchema,
  menuSchema,
  metricSchema,
  pageSchema,
  type ConfigObject,
  type EntityType,
  type MappingParserInput,
  type Schedule,
  type SemanticQueryInput,
  type SourceHealth,
} from '@tessera/schemas';
import type { Sql } from 'postgres';
import { PgAuditWriter } from './audit-writer';
import type { Database } from './client';
import {
  DEMO_DIMENSIONS,
  DEMO_FX_RATES,
  DEMO_MENU,
  DEMO_METRICS,
  DEMO_PAGES,
  DEMO_REPORTING_CURRENCY,
  DEMO_TENANT,
  DEMO_UPLOADS,
  DEMO_USERS,
  demoEntityTypes,
  type DemoUpload,
} from './demo/documents';
import { ensureDemoSource, type DemoSourceOutcome, type DemoSourceRow } from './demo/demo-source';
import {
  markDemoDocumentsRunFailed,
  pendingReviewOf,
  prepareDemoDocuments,
  type DemoDocumentsOutcome,
} from './demo/pdf-source';
import { demoLiveSources, type DemoLiveSource, type DemoSourceEnv } from './demo/sources';
import { PgOutboxAppender } from './outbox-store';
import { ConfigObjectRepository, type ConfigObjectKind } from './repositories/config-objects';
import { EntityTypeRepository, type EntityTypeRow } from './repositories/entity-types';
import {
  IngestionRepository,
  type ConnectorRunRow,
  type DataSourceRow,
} from './repositories/ingestion';
import { PgRecordStore } from './repositories/records';
import { SemanticDefinitionRepository } from './repositories/semantic-definitions';
import { DataSourceRepository } from './repositories/sources';
import { TenantSettingsRepository } from './repositories/tenant-settings';
import { tenantScope, type TenantTransaction } from './tenant-scope';
import { provisionTenant } from './tenants';

export {
  DEMO_FX_RATES,
  DEMO_REPORTING_CURRENCY,
  DEMO_TENANT,
  DEMO_USERS,
  DEMO_PAGES,
  DEMO_MENU,
  DEMO_DIMENSIONS,
  DEMO_METRICS,
} from './demo/documents';
export { DEMO_SOURCE_SCHEMA_SQL } from './demo/demo-source';
export {
  DEMO_DOCUMENTS,
  demoAiParser,
  type DemoDocumentsOutcome,
  type DemoDocumentsParse,
  type DemoDocumentsSkip,
} from './demo/pdf-source';
export {
  DEMO_SOURCE_NAMES,
  demoLiveSources,
  type DemoLiveSource,
  type DemoSourceEnv,
} from './demo/sources';

/** One live source run now, synchronously: the worker's `processConnectorRun` behind a callback. */
export interface ConnectorRunRequest {
  tenantId: string;
  sourceId: string;
  trigger: 'manual';
}

export interface ConnectorRunReport {
  runId: string | null;
  /** `failed` is reported by the callback after it recorded the failure, as the worker does. */
  status: 'succeeded' | 'skipped' | 'failed';
  fetched: number;
  newRawRecords: number;
  created: number;
  merged: number;
  rejected: number;
  health: SourceHealth;
  error?: string;
}

export type ConnectorRunner = (job: ConnectorRunRequest) => Promise<ConnectorRunReport>;

/** A parse of one upload run, synchronously: the worker's `processParseJob` behind a callback. */
export interface ParseRunRequest {
  tenantId: string;
  runId: string;
}

export interface ParseRunReport {
  rawRecords: number;
  created: number;
  merged: number;
  rejected: number;
  /** AI parsers: candidates held for review instead of written (Spec 03, R3.16). */
  queued?: number;
}

export type ParseRunner = (job: ParseRunRequest) => Promise<ParseRunReport>;

/** Widget option and query validation, as the config API performs it (`@tessera/widgets/schemas`). */
export type WidgetValidator = (
  type: string,
  options: unknown,
  query: SemanticQueryInput | undefined,
) => { path: string; message: string }[];

export interface DemoSeedOptions {
  /** Password for admin@demo.local and viewer@demo.local (`SEED_TENANT_USER_PASSWORD`). */
  tenantUserPassword: string;
  /** The repository's `fixtures/` directory. */
  fixturesDir: string;
  /** Where the uploaded CSV files are stored, as the uploads API stores them. */
  storage: ObjectStorage;
  /**
   * Parses one upload run. The worker owns the parse step (`apps/worker/src/processors`), and a
   * package cannot import an app, so the caller passes it in; the test and `scripts/demo-seed.ts`
   * both hand over `processParseJob` with the worker's parser factory.
   */
  parseRun: ParseRunner;
  /**
   * Spec 03 (R3.26): set when the configured AI provider cannot run (for example
   * `AI_PROVIDER=groq` without `GROQ_API_KEY`). The demo statements are still uploaded to the PDF
   * source, but not parsed: the upload run is marked failed with this message and the rest of the
   * demo is seeded as usual; the next seed with credentials parses it. Otherwise `parseRun` must
   * be able to run an AI parser (the hosts hand it the AI gateway).
   */
  aiUnavailable?: string;
  /** Validates each page widget before publishing; omitted means schema validation only. */
  validateWidget?: WidgetValidator;
  /** The `demo_source` stand-in: rows added on every rerun so new records appear (R2.20). */
  demoSource?: { newRowsOnRerun?: number };
  /**
   * The connectors the live sources use (`rest_api`, `postgres`, `google_sheets` when a sheet is
   * configured). Each configuration is validated by the connector's own schema and its secret
   * fields are encrypted with `secretBox` before the row is written, as `POST /sources` does.
   * Hosts hand over the registry `loadConnectorRegistry` built from `TESSERA_MODULES`.
   */
  connectors: ConnectorRegistry;
  secretBox: SecretBox;
  /** Where the stand-ins are (R2.20) and the optional Google Sheet (R2.19). */
  sources: DemoSourceEnv;
  /**
   * Runs one live source now, so the demo starts with records from every source instead of
   * waiting for the scheduler. The worker owns the run (`processConnectorRun`), so the caller
   * passes it in like `parseRun`. Omitted: the sources are created and wait for "Run now".
   */
  runConnector?: ConnectorRunner;
  log?: (line: string) => void;
}

export interface DemoLiveSourceOutcome {
  sourceId: string;
  name: string;
  connector: string;
  schedule: Schedule;
  entityType: string;
  /** False when a source of this name and connector already existed and was left as it was. */
  created: boolean;
  /** Null when the source was not run by this seed; `notRunBecause` says why. */
  run: ConnectorRunReport | null;
  notRunBecause?: 'no_runner' | 'already_succeeded';
}

export interface DemoUploadOutcome {
  entityType: string;
  file: string;
  runId: string;
  /** True when a succeeded upload of this file already existed and nothing was redone. */
  skipped: boolean;
  rawRecords: number;
  created: number;
  merged: number;
  rejected: number;
}

export interface DemoSeedResult {
  tenant: { id: string; slug: string; users: string[] };
  /** Entity type key to id. */
  entityTypes: Record<string, string>;
  uploads: DemoUploadOutcome[];
  /** Typed records per entity type key. */
  records: Record<string, number>;
  definitions: number;
  /** Published page keys. */
  pages: string[];
  demoSource: DemoSourceOutcome;
  /** The live sources, in run order. */
  sources: DemoLiveSourceOutcome[];
  /** The PDF source with the AI parser and its statements (Spec 03, R3.26). */
  documents: DemoDocumentsOutcome;
}

const DEFAULT_NEW_ROWS_ON_RERUN = 5;

function same(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

/**
 * Builds the `demo` tenant (Spec 02, R2.19): roles and users, the archetype entity types, the two
 * Spec 01 CSV fixtures uploaded and parsed through the worker's code path, the semantic
 * definitions, two published pages and the menu, and the `demo_source` stand-in schema.
 * Idempotent: a rerun finds every object in place and changes nothing but the stand-in rows.
 *
 * Writes go through the same repositories the API uses, inside `tenantScope`, with the audit rows
 * and outbox events the corresponding service writes, under the system actor the platform seed
 * uses. The only hand-written SQL is the `demo_source` schema, which is not platform data.
 */
export async function seedDemo(
  admin: Sql,
  app: Database,
  options: DemoSeedOptions,
): Promise<DemoSeedResult> {
  const log = options.log ?? (() => undefined);
  const passwordHash = await hashPassword(options.tenantUserPassword);
  const tenant = await provisionTenant(app, {
    slug: DEMO_TENANT.slug,
    name: DEMO_TENANT.name,
    users: DEMO_USERS.map((u) => ({ email: u.email, passwordHash, roleName: u.roleName })),
  });
  log(
    `tenant ${tenant.slug} ${tenant.created ? 'created' : 'refreshed'}: ${tenant.users.map((u) => u.email).join(', ')}`,
  );
  const ctx = systemContext(tenant.id, []);

  // 1. Entity types, upload sources with their mapping parsers, and the raw records of each file.
  const pending = await tenantScope(app, ctx, async (tx) => {
    const types = await ensureEntityTypes(tx, ctx, log);
    const uploads: { upload: DemoUpload; run: ConnectorRunRow; skipped: boolean }[] = [];
    for (const upload of DEMO_UPLOADS) {
      const type = types.get(upload.entityType);
      if (!type) throw new Error(`seedDemo: entity type ${upload.entityType} missing`);
      uploads.push(await ensureUpload(tx, ctx, type, upload, options, log));
    }
    return { types, uploads };
  });

  // 2. Parse outside the seed's transaction: the parser runs in its own tenant scope, as the worker does.
  const uploads: DemoUploadOutcome[] = [];
  for (const { upload, run, skipped } of pending.uploads) {
    const outcome = { entityType: upload.entityType, file: upload.file, runId: run.id, skipped };
    if (skipped) {
      uploads.push({
        ...outcome,
        rawRecords: run.fetched,
        created: run.written,
        merged: run.merged,
        rejected: run.rejected,
      });
      log(`upload ${upload.file}: already parsed (run ${run.id}), skipped`);
      continue;
    }
    const report = await options.parseRun({ tenantId: tenant.id, runId: run.id });
    uploads.push({ ...outcome, ...report });
    log(
      `upload ${upload.file}: raw ${report.rawRecords}, created ${report.created}, merged ${report.merged}, rejected ${report.rejected}`,
    );
  }

  // 3. Semantic definitions, pages, the menu and the rate table, all published; the reporting currency.
  const { definitions, pages } = await tenantScope(app, ctx, async (tx) => ({
    definitions: await ensureDefinitions(tx, ctx, pending.types, log),
    pages: await ensurePublishedConfig(tx, ctx, options.validateWidget, log),
    currency: await ensureReportingCurrency(tx, ctx, log),
  }));

  // 4. The stand-in external database, through the maintenance connection.
  const dbRows = await readDemoSourceRows(options.fixturesDir);
  const demoSource = await ensureDemoSource(
    admin,
    dbRows,
    options.demoSource?.newRowsOnRerun ?? DEFAULT_NEW_ROWS_ON_RERUN,
  );
  log(`demo_source.movements: ${demoSource.rows} rows (${demoSource.added} added this run)`);

  // 5. The live sources with their mapping parsers and schedules, after the stand-in exists.
  const liveSources = await tenantScope(app, ctx, (tx) =>
    seedDemoSources(tx, ctx, pending.types, options, log),
  );

  // 6. Run each live source once, outside the seed's transaction, as the worker would (R2.19).
  const sources: DemoLiveSourceOutcome[] = [];
  for (const { source, row, created, hasSucceededRun } of liveSources) {
    const outcome: DemoLiveSourceOutcome = {
      sourceId: row.id,
      name: row.name,
      connector: row.connectorType,
      schedule: source.schedule,
      entityType: source.entityType,
      created,
      run: null,
    };
    if (!options.runConnector) {
      outcome.notRunBecause = 'no_runner';
    } else if (hasSucceededRun && !source.runOnRerun) {
      outcome.notRunBecause = 'already_succeeded';
      log(`source ${row.name}: already ran, skipped`);
    } else {
      const report = await options.runConnector({
        tenantId: tenant.id,
        sourceId: row.id,
        trigger: 'manual',
      });
      outcome.run = report;
      log(
        `source ${row.name}: ${report.status}, fetched ${report.fetched}, new raw ${report.newRawRecords}, created ${report.created}, merged ${report.merged}, rejected ${report.rejected}, health ${report.health}${report.error ? ` (${report.error})` : ''}`,
      );
    }
    sources.push(outcome);
  }

  // 7. The PDF source and its statements, last, so a provider without credentials skips only this.
  const documents = await seedDemoDocuments(app, ctx, pending.types, options, log);

  const records = await tenantScope(app, ctx, async (tx) => {
    const store = new PgRecordStore(tx, tenant.id);
    const counts: Record<string, number> = {};
    for (const [key, type] of pending.types) counts[key] = await store.count(type.id);
    return counts;
  });

  return {
    tenant: { id: tenant.id, slug: tenant.slug, users: tenant.users.map((u) => u.email) },
    entityTypes: Object.fromEntries([...pending.types].map(([key, type]) => [key, type.id])),
    uploads,
    records,
    definitions,
    pages,
    demoSource,
    sources,
    documents,
  };
}

/**
 * The PDF source (Spec 03, R3.26): created and uploaded inside a tenant scope, then parsed outside
 * it through `parseRun`, as the worker's `upload.parse` would. A provider that cannot run (no
 * credentials) never fails the seed: the run is marked failed with a clear message and the next
 * seed retries it.
 */
async function seedDemoDocuments(
  app: Database,
  ctx: TenantContext,
  types: ReadonlyMap<string, EntityTypeRow>,
  options: DemoSeedOptions,
  log: (line: string) => void,
): Promise<DemoDocumentsOutcome> {
  const prepared = await tenantScope(app, ctx, (tx) =>
    prepareDemoDocuments(
      tx,
      ctx,
      types,
      {
        fixturesDir: options.fixturesDir,
        storage: options.storage,
        connectors: options.connectors,
      },
      log,
    ),
  );
  const outcome = prepared.outcome;
  const sourceId = outcome.sourceId;
  if (!sourceId) return outcome;
  const runId = prepared.runToParse;
  if (runId) {
    const skipBecause = options.aiUnavailable;
    if (skipBecause) {
      const message = `not parsed: ${skipBecause}`;
      await markDemoDocumentsRunFailed(app, ctx, sourceId, runId, message);
      outcome.notParsedBecause = 'ai_unavailable';
      outcome.message = skipBecause;
      log(
        `documents ${outcome.name}: ${message}. The statements are stored; run pnpm demo:seed again once the provider can run.`,
      );
    } else {
      try {
        const report = await options.parseRun({ tenantId: ctx.tenantId, runId });
        outcome.parse = {
          rawRecords: report.rawRecords,
          created: report.created,
          merged: report.merged,
          rejected: report.rejected,
          queued: report.queued ?? 0,
        };
        log(
          `documents ${outcome.name}: raw ${report.rawRecords}, created ${report.created}, merged ${report.merged}, queued for review ${report.queued ?? 0}, rejected ${report.rejected}`,
        );
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        await markDemoDocumentsRunFailed(app, ctx, sourceId, runId, message);
        outcome.notParsedBecause = 'parse_failed';
        outcome.message = message;
        log(
          `documents ${outcome.name}: the AI parse failed and was skipped (${message}). The rest of the demo is seeded; fix the provider settings and run pnpm demo:seed again.`,
        );
      }
    }
  }
  outcome.pendingReview = await pendingReviewOf(app, ctx, sourceId);
  return outcome;
}

interface LiveSourceRow {
  source: DemoLiveSource;
  row: DataSourceRow;
  created: boolean;
  /** Whether a run of the source already succeeded, so a rerun of the seed need not run it again. */
  hasSucceededRun: boolean;
}

/**
 * The live sources (R2.19): one row per `demoLiveSources` entry, found by name and connector or
 * created as `POST /sources` would create it: configuration validated by the connector's schema,
 * secret fields encrypted, audit row `sources.create` and event `sources.changed` in the same
 * transaction. The mapping parser is saved on the source like the uploads' parsers. An existing
 * source is left as it is, so a schedule changed during a rehearsal survives a reseed; the seed
 * never writes a checkpoint or a health: those come from the runs.
 */
async function seedDemoSources(
  tx: TenantTransaction,
  ctx: TenantContext,
  types: ReadonlyMap<string, EntityTypeRow>,
  options: DemoSeedOptions,
  log: (line: string) => void,
): Promise<LiveSourceRow[]> {
  const repo = new DataSourceRepository(tx, ctx.tenantId);
  const ingestion = new IngestionRepository(tx, ctx.tenantId);
  const audit = new PgAuditWriter(tx);
  const outbox = new PgOutboxAppender(tx);
  const existing = await repo.list();
  const result: LiveSourceRow[] = [];
  for (const source of demoLiveSources(options.sources)) {
    const type = types.get(source.entityType);
    if (!type) throw new Error(`seedDemo: entity type ${source.entityType} missing`);
    if (!options.connectors.has(source.connector))
      throw new Error(
        `seedDemo: connector "${source.connector}" is not registered; add its module to TESSERA_MODULES`,
      );
    const def = options.connectors.get(source.connector);

    let row = existing.find((s) => s.name === source.name && s.connectorType === source.connector);
    const created = !row;
    if (!row) {
      const parsed = def.configSchema.safeParse(source.config);
      if (!parsed.success)
        throw new Error(
          `seedDemo: configuration of ${source.name} is invalid for connector ${def.key}: ${parsed.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ')}`,
        );
      row = await repo.insert({
        connectorType: def.key,
        name: source.name,
        stream: source.stream,
        config: encryptFields(parsed.data, def.secretFields, options.secretBox),
        schedule: source.schedule,
      });
      // The audit row holds the masked document, never a secret (mirrors SourcesService.auditable).
      await audit.write(ctx, {
        action: 'sources.create',
        targetType: 'data_source',
        targetId: row.id,
        after: {
          name: row.name,
          connector: row.connectorType,
          stream: row.stream,
          config: maskFields(row.config, def.secretFields),
          schedule: source.schedule,
          status: row.status,
        },
      });
      await outbox.append(
        createEvent(ctx, 'sources.changed', {
          sourceId: row.id,
          connector: row.connectorType,
          change: 'created',
          schedule: source.schedule,
          status: row.status,
        }),
      );
      log(
        `source ${source.name} (${def.key}) created, schedule ${describeSchedule(source.schedule)}`,
      );
    }
    await ensureMappingParser(tx, ctx, type, row.id, source.mapping, source.name, log);
    const runs = await ingestion.listRuns(row.id, 100);
    result.push({
      source,
      row,
      created,
      hasSucceededRun: runs.some((r) => r.status === 'succeeded'),
    });
  }
  return result;
}

function describeSchedule(schedule: Schedule): string {
  switch (schedule.kind) {
    case 'manual':
      return 'manual';
    case 'interval':
      return `every ${schedule.everyMinutes} minutes`;
    case 'cron':
      return `cron ${schedule.expression} (${schedule.timezone})`;
  }
}

async function ensureEntityTypes(
  tx: TenantTransaction,
  ctx: TenantContext,
  log: (line: string) => void,
): Promise<Map<string, EntityTypeRow>> {
  const repo = new EntityTypeRepository(tx, ctx.tenantId);
  const audit = new PgAuditWriter(tx);
  const outbox = new PgOutboxAppender(tx);
  const result = new Map<string, EntityTypeRow>();
  for (const definition of demoEntityTypes()) {
    const current = await repo.byKey(definition.key);
    let row: EntityTypeRow;
    if (!current) {
      row = await repo.insert(definition);
      await audit.write(ctx, {
        action: 'entity_types.create',
        targetType: 'entity_type',
        targetId: row.id,
        after: definition,
      });
      log(`entity type ${definition.key} created`);
    } else if (!same(current.definition, definition)) {
      const updated = await repo.update(current.id, current.version, definition);
      if (!updated) throw new Error(`seedDemo: entity type ${definition.key} changed concurrently`);
      row = updated;
      await audit.write(ctx, {
        action: 'entity_types.update',
        targetType: 'entity_type',
        targetId: row.id,
        before: current.definition,
        after: definition,
      });
      log(`entity type ${definition.key} updated to the demo definition`);
    } else {
      result.set(definition.key, current);
      continue;
    }
    await outbox.append(
      createEvent(ctx, 'entity_types.changed', {
        entityTypeId: row.id,
        key: row.key,
        version: row.version,
      }),
    );
    result.set(definition.key, row);
  }
  return result;
}

/**
 * The upload source of the entity type with the mapping parser saved on it, and an upload run
 * holding the file's rows as raw records, exactly as `POST /entity-types/:key/uploads` writes
 * them. A succeeded run of the same file is left alone; an unfinished one is parsed again.
 */
async function ensureUpload(
  tx: TenantTransaction,
  ctx: TenantContext,
  type: EntityTypeRow,
  upload: DemoUpload,
  options: DemoSeedOptions,
  log: (line: string) => void,
): Promise<{ upload: DemoUpload; run: ConnectorRunRow; skipped: boolean }> {
  const ingestion = new IngestionRepository(tx, ctx.tenantId);
  const audit = new PgAuditWriter(tx);
  const outbox = new PgOutboxAppender(tx);
  const source = await ingestion.uploadSourceFor(type.id, type.key);
  await ensureMappingParser(tx, ctx, type, source.id, upload.mapping, `${type.key} uploads`, log);

  const runs = await ingestion.listRuns(source.id, 100);
  const existing = runs.find(
    (r) => r.trigger === 'upload' && metadataOf(r)['filename'] === upload.file,
  );
  if (existing) return { upload, run: existing, skipped: existing.status === 'succeeded' };

  const bytes = new Uint8Array(await readFile(join(options.fixturesDir, upload.file)));
  const table = await parseTabular(bytes, { kind: 'csv' });
  const run = await ingestion.startRun(source.id, 'upload', {
    filename: upload.file,
    size: bytes.byteLength,
    kind: 'csv',
    columns: table.columns,
    rows: table.rows.length,
  });
  const storageKey = `tenants/${ctx.tenantId}/uploads/${run.id}/${encodeURIComponent(upload.file)}`;
  await options.storage.put(storageKey, bytes, 'text/csv');
  const items = table.rows.map((row) => {
    const fetched = fetchedRecord(row.cells, null);
    return {
      externalId: `row:${row.line}`,
      contentHash: fetched.contentHash,
      payload: row.cells,
      storageKey,
    };
  });
  const created = await ingestion.insertRawRecords(source.id, run.id, items);
  await ingestion.updateRun(run.id, {
    fetched: created,
    metadata: { storageKey, duplicates: items.length - created, awaitingParser: false },
  });
  await audit.write(ctx, {
    action: 'uploads.create',
    targetType: 'connector_run',
    targetId: run.id,
    after: {
      filename: upload.file,
      rows: table.rows.length,
      rawRecordsCreated: created,
      entityTypeId: type.id,
    },
  });
  await outbox.append(
    createEvent(ctx, 'uploads.received', {
      runId: run.id,
      sourceId: source.id,
      entityTypeId: type.id,
      rawRecordsCreated: created,
    }),
  );
  log(
    `upload ${upload.file}: ${table.rows.length} rows, ${created} raw records (${items.length - created} duplicates)`,
  );
  return { upload, run, skipped: false };
}

/**
 * The active mapping parser of a source, created or brought to the demo definition the way
 * `PUT /sources/:id/parser` saves it, with its audit row and `parsers.changed` event.
 */
async function ensureMappingParser(
  tx: TenantTransaction,
  ctx: TenantContext,
  type: EntityTypeRow,
  sourceId: string,
  mapping: MappingParserInput,
  label: string,
  log: (line: string) => void,
): Promise<void> {
  const ingestion = new IngestionRepository(tx, ctx.tenantId);
  const audit = new PgAuditWriter(tx);
  const outbox = new PgOutboxAppender(tx);
  const definition = mappingParserSchema.parse(mapping);
  assertMappingFits(
    type.definition,
    definition.columns.map((c) => c.target),
  );
  const parser = await ingestion.activeParserFor(sourceId);
  if (parser && same(parser.definition, definition)) return;
  const row = parser
    ? await ingestion.updateParser(parser.id, parser.version, definition)
    : await ingestion.insertParser({
        kind: 'mapping',
        entityTypeId: type.id,
        sourceId,
        definition,
      });
  if (!row) throw new Error(`seedDemo: parser of ${label} changed concurrently`);
  await audit.write(ctx, {
    action: parser ? 'parsers.update' : 'parsers.create',
    targetType: 'parser',
    targetId: row.id,
    before: parser?.definition ?? null,
    after: definition,
  });
  await outbox.append(
    createEvent(ctx, 'parsers.changed', {
      parserId: row.id,
      sourceId,
      entityTypeId: type.id,
      version: row.version,
    }),
  );
  log(`parser for ${label} ${parser ? 'updated' : 'created'}`);
}

function metadataOf(run: ConnectorRunRow): Record<string, unknown> {
  return run.metadata && typeof run.metadata === 'object'
    ? (run.metadata as Record<string, unknown>)
    : {};
}

function assertMappingFits(type: EntityType, targets: readonly string[]): void {
  const fields = new Set(type.fields.map((f) => f.key));
  const unknown = targets.filter((t) => !fields.has(t));
  if (unknown.length > 0)
    throw new Error(
      `seedDemo: mapping for ${type.key} names fields it does not have: ${unknown.join(', ')}`,
    );
}

async function ensureDefinitions(
  tx: TenantTransaction,
  ctx: TenantContext,
  types: ReadonlyMap<string, EntityTypeRow>,
  log: (line: string) => void,
): Promise<number> {
  const repo = new SemanticDefinitionRepository(tx, ctx.tenantId);
  const audit = new PgAuditWriter(tx);
  const outbox = new PgOutboxAppender(tx);
  const wanted: {
    kind: 'dimension' | 'metric';
    definition: { key: string; entityType?: string };
  }[] = [
    ...DEMO_DIMENSIONS.map((d) => ({
      kind: 'dimension' as const,
      definition: dimensionSchema.parse(d),
    })),
    ...DEMO_METRICS.map((m) => ({ kind: 'metric' as const, definition: metricSchema.parse(m) })),
  ];
  for (const { kind, definition } of wanted) {
    const entityTypeId = definition.entityType
      ? (types.get(definition.entityType)?.id ?? null)
      : null;
    if (definition.entityType && !entityTypeId)
      throw new Error(
        `seedDemo: ${kind} ${definition.key} names unknown entity type ${definition.entityType}`,
      );
    const current = await repo.byKey(kind, definition.key);
    if (current && same(current.definition, definition) && current.entityTypeId === entityTypeId)
      continue;
    const row = current
      ? await repo.update(current.id, current.version, { entityTypeId, definition })
      : await repo.insert({ kind, key: definition.key, entityTypeId, definition });
    if (!row) throw new Error(`seedDemo: ${kind} ${definition.key} changed concurrently`);
    await audit.write(ctx, {
      action: current ? 'semantic.update' : 'semantic.create',
      targetType: `semantic_${kind}`,
      targetId: row.id,
      before: current?.definition ?? null,
      after: definition,
    });
    await outbox.append(
      createEvent(ctx, 'semantic.changed', { kind, key: definition.key, version: row.version }),
    );
    log(`${kind} ${definition.key} ${current ? 'updated' : 'created'}`);
  }
  return wanted.length;
}

async function ensurePublishedConfig(
  tx: TenantTransaction,
  ctx: TenantContext,
  validateWidget: WidgetValidator | undefined,
  log: (line: string) => void,
): Promise<string[]> {
  const repo = new ConfigObjectRepository(tx, ctx.tenantId);
  const published: string[] = [];
  for (const input of DEMO_PAGES) {
    const page = pageSchema.parse(input);
    if (validateWidget) {
      const issues = page.widgets.flatMap((w, i) =>
        validateWidget(w.type, w.options, w.query).map((issue) => ({
          ...issue,
          path: `widgets.${i}.${issue.path}`,
        })),
      );
      if (issues.length > 0)
        throw new Error(
          `seedDemo: page ${page.key} is invalid: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`,
        );
    }
    await publishConfig(tx, ctx, repo, 'page', page.key, page.title ?? page.key, page, log);
    published.push(page.key);
  }
  const menu = menuSchema.parse(DEMO_MENU);
  await publishConfig(tx, ctx, repo, 'menu', menu.key, menu.key, menu, log);
  return published;
}

/**
 * R2.22: the demo reports in GBP and converts EUR through a published rate table. The setting is
 * written with an audit row and only when it differs, so a rerun changes nothing.
 */
async function ensureReportingCurrency(
  tx: TenantTransaction,
  ctx: TenantContext,
  log: (line: string) => void,
): Promise<string> {
  const rates = fxRatesSchema.parse(DEMO_FX_RATES);
  await publishConfig(
    tx,
    ctx,
    new ConfigObjectRepository(tx, ctx.tenantId),
    'fx_rates',
    rates.key,
    rates.name,
    rates,
    log,
  );
  const settings = new TenantSettingsRepository(tx, ctx.tenantId);
  const before = await settings.get();
  if (before.reportingCurrency !== DEMO_REPORTING_CURRENCY) {
    const after = await settings.update({ reportingCurrency: DEMO_REPORTING_CURRENCY });
    await new PgAuditWriter(tx).write(ctx, {
      action: 'tenant.settings.update',
      targetType: 'tenant',
      targetId: ctx.tenantId,
      before,
      after,
    });
    log(`reporting currency set to ${DEMO_REPORTING_CURRENCY}`);
  }
  return DEMO_REPORTING_CURRENCY;
}

/** Save and publish one document the way `ConfigService.save` then `publish` do; no-op when already live. */
async function publishConfig(
  tx: TenantTransaction,
  ctx: TenantContext,
  repo: ConfigObjectRepository,
  kind: ConfigObjectKind,
  key: string,
  name: string,
  document: ConfigObject,
  log: (line: string) => void,
): Promise<void> {
  const audit = new PgAuditWriter(tx);
  const outbox = new PgOutboxAppender(tx);
  const current = await repo.byKey(kind, key);
  if (current && same(current.draft, document) && current.publishedVersion === current.draftVersion)
    return;

  const saved = current
    ? await repo.updateDraft(current.id, current.draftVersion, { name, draft: document })
    : await repo.insert({ kind, key, name, draft: document });
  if (!saved) throw new Error(`seedDemo: ${kind} ${key} changed concurrently`);
  await repo.appendVersion({
    objectId: saved.id,
    version: saved.draftVersion,
    state: 'draft',
    document,
    actorType: ctx.actorType,
    actorId: ctx.actorId,
  });
  await audit.write(ctx, {
    action: 'config.save',
    targetType: 'config_object',
    targetId: saved.id,
    before: current?.draft ?? null,
    after: document,
  });
  await outbox.append(
    createEvent(ctx, 'config.changed', {
      objectId: saved.id,
      kind,
      key,
      draftVersion: saved.draftVersion,
    }),
  );

  const live = await repo.publish(saved.id, saved.draftVersion);
  if (!live) throw new Error(`seedDemo: ${kind} ${key} changed concurrently`);
  await repo.appendVersion({
    objectId: live.id,
    version: live.draftVersion,
    state: 'published',
    document,
    actorType: ctx.actorType,
    actorId: ctx.actorId,
  });
  await audit.write(ctx, {
    action: 'config.publish',
    targetType: 'config_object',
    targetId: live.id,
    before: current?.published ?? null,
    after: live.published,
  });
  await outbox.append(
    createEvent(ctx, 'config.published', {
      objectId: live.id,
      kind,
      key,
      publishedVersion: live.publishedVersion,
    }),
  );
  log(`${kind} ${key} published as version ${live.publishedVersion}`);
}

async function readDemoSourceRows(fixturesDir: string): Promise<DemoSourceRow[]> {
  const text = await readFile(join(fixturesDir, 'demo', 'db-movements.json'), 'utf8');
  const parsed: unknown = JSON.parse(text);
  if (!Array.isArray(parsed)) throw new Error('fixtures/demo/db-movements.json must hold an array');
  return parsed.map((row: unknown, i) => {
    const r = row as Partial<Record<keyof DemoSourceRow, unknown>>;
    if (
      typeof r.reference !== 'string' ||
      typeof r.occurred_at !== 'string' ||
      typeof r.amount !== 'number' ||
      typeof r.currency !== 'string' ||
      typeof r.counterparty !== 'string' ||
      typeof r.category !== 'string'
    )
      throw new Error(`fixtures/demo/db-movements.json: row ${i} has an unexpected shape`);
    return {
      reference: r.reference,
      occurred_at: r.occurred_at,
      amount: r.amount,
      currency: r.currency,
      counterparty: r.counterparty,
      category: r.category,
    };
  });
}
