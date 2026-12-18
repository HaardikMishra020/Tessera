import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  canonicalJson,
  fetchedRecord,
  parseTabular,
  type ObjectStorage,
} from '@tessera/connector-sdk';
import { createEvent, hashPassword, systemContext, type TenantContext } from '@tessera/core';
import {
  dimensionSchema,
  mappingParserSchema,
  menuSchema,
  metricSchema,
  pageSchema,
  type ConfigObject,
  type EntityType,
  type SemanticQueryInput,
} from '@tessera/schemas';
import type { Sql } from 'postgres';
import { PgAuditWriter } from './audit-writer';
import type { Database } from './client';
import {
  DEMO_DIMENSIONS,
  DEMO_MENU,
  DEMO_METRICS,
  DEMO_PAGES,
  DEMO_TENANT,
  DEMO_UPLOADS,
  DEMO_USERS,
  demoEntityTypes,
  type DemoUpload,
} from './demo/documents';
import { ensureDemoSource, type DemoSourceOutcome, type DemoSourceRow } from './demo/demo-source';
import { PgOutboxAppender } from './outbox-store';
import { ConfigObjectRepository, type ConfigObjectKind } from './repositories/config-objects';
import { EntityTypeRepository, type EntityTypeRow } from './repositories/entity-types';
import { IngestionRepository, type ConnectorRunRow } from './repositories/ingestion';
import { PgRecordStore } from './repositories/records';
import { SemanticDefinitionRepository } from './repositories/semantic-definitions';
import { tenantScope, type TenantTransaction } from './tenant-scope';
import { provisionTenant } from './tenants';

export {
  DEMO_TENANT,
  DEMO_USERS,
  DEMO_PAGES,
  DEMO_MENU,
  DEMO_DIMENSIONS,
  DEMO_METRICS,
} from './demo/documents';
export { DEMO_SOURCE_SCHEMA_SQL } from './demo/demo-source';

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
  /** Validates each page widget before publishing; omitted means schema validation only. */
  validateWidget?: WidgetValidator;
  /** The `demo_source` stand-in: rows added on every rerun so new records appear (R2.20). */
  demoSource?: { newRowsOnRerun?: number };
  log?: (line: string) => void;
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

  // 3. Semantic definitions, pages and the menu, all published.
  const { definitions, pages } = await tenantScope(app, ctx, async (tx) => ({
    definitions: await ensureDefinitions(tx, ctx, pending.types, log),
    pages: await ensurePublishedConfig(tx, ctx, options.validateWidget, log),
  }));

  // 4. The stand-in external database, through the maintenance connection.
  const dbRows = await readDemoSourceRows(options.fixturesDir);
  const demoSource = await ensureDemoSource(
    admin,
    dbRows,
    options.demoSource?.newRowsOnRerun ?? DEFAULT_NEW_ROWS_ON_RERUN,
  );
  log(`demo_source.movements: ${demoSource.rows} rows (${demoSource.added} added this run)`);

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
  };
}

/** Live sources (Google Sheets, REST stand-in, Postgres stand-in) with mappings and schedules. */
export async function seedDemoSources(
  ctx: TenantContext,
  log: (line: string) => void,
): Promise<void> {
  // TODO(T2.10 part 2): create the three data sources through the sources service once T2.3
  // (data sources API and schedules) and T2.4 (`connector.run`) land, then run each once so the
  // records and run history are in place when the demo starts.
  log(`sources for tenant ${ctx.tenantId} arrive with T2.3 (T2.10 part 2)`);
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

  const definition = mappingParserSchema.parse(upload.mapping);
  assertMappingFits(
    type.definition,
    definition.columns.map((c) => c.target),
  );
  const parser = await ingestion.activeParserFor(source.id);
  if (!parser) {
    const row = await ingestion.insertParser({
      kind: 'mapping',
      entityTypeId: type.id,
      sourceId: source.id,
      definition,
    });
    await audit.write(ctx, {
      action: 'parsers.create',
      targetType: 'parser',
      targetId: row.id,
      after: definition,
    });
    await outbox.append(
      createEvent(ctx, 'parsers.changed', {
        parserId: row.id,
        sourceId: source.id,
        entityTypeId: type.id,
        version: row.version,
      }),
    );
    log(`parser for ${type.key} uploads created`);
  } else if (!same(parser.definition, definition)) {
    const row = await ingestion.updateParser(parser.id, parser.version, definition);
    if (!row) throw new Error(`seedDemo: parser of ${type.key} changed concurrently`);
    await audit.write(ctx, {
      action: 'parsers.update',
      targetType: 'parser',
      targetId: row.id,
      before: parser.definition,
      after: definition,
    });
    await outbox.append(
      createEvent(ctx, 'parsers.changed', {
        parserId: row.id,
        sourceId: source.id,
        entityTypeId: type.id,
        version: row.version,
      }),
    );
    log(`parser for ${type.key} uploads updated`);
  }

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
