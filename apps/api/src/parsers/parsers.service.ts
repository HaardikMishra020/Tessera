import { Inject, Injectable } from '@nestjs/common';
import {
  ConflictError,
  createEvent,
  NotFoundError,
  ValidationError,
  type PermissionRegistry,
  type TenantContext,
} from '@tessera/core';
import {
  EntityTypeRepository,
  IngestionRepository,
  PgAuditWriter,
  PgOutboxAppender,
  PgRecordStore,
  tenantScope,
  type DatabaseHandle,
  type EntityTypeRow,
  type ParserRow,
  type RawRecordRow,
} from '@tessera/db';
import {
  MappingParser,
  missingColumns,
  writeCandidates,
  type CandidateRecord,
  type NormaliseLocale,
} from '@tessera/parser-sdk';
import { mappingParserSchema, type MappingParser as MappingDefinition } from '@tessera/schemas';
import { AuthService } from '../auth/auth.service';
import { DATABASE } from '../database/database.module';
import { JOB_QUEUE, type JobQueue } from '../queue/job-queue';

export const PREVIEW_ROWS = 50;

export interface PreviewRow {
  rawRecordId: string;
  externalId: string | null;
  source: Record<string, unknown>;
  data: Record<string, unknown>;
  errors: { field: string | null; message: string }[];
}

export interface MappingPreview {
  runId: string | null;
  rows: PreviewRow[];
  /** Dry-run counts over the previewed rows: what a parse would create, merge and reject. */
  summary: { wouldCreate: number; wouldReject: number; previewed: number };
  missingColumns: string[];
}

export interface ParserView {
  id: string;
  kind: ParserRow['kind'];
  version: number;
  status: ParserRow['status'];
  definition: MappingDefinition;
  updatedAt: string;
}

function toView(row: ParserRow): ParserView {
  return {
    id: row.id,
    kind: row.kind,
    version: row.version,
    status: row.status,
    definition: mappingParserSchema.parse(row.definition),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function localeOf(d: MappingDefinition): NormaliseLocale {
  return {
    decimal: d.locale.decimal,
    dateFormat: d.locale.dateFormat,
    timezone: d.locale.timezone,
    currency: d.locale.currency,
  };
}

/**
 * The mapping parser of an entity type's upload source (R1.22 to R1.24). Saving validates the
 * definition against the entity type, bumps the parser version, and returns a preview of the
 * latest upload's first rows mapped and validated; nothing is written until a replay or the next
 * upload runs through the worker.
 */
@Injectable()
export class ParsersService {
  private readonly registry: PermissionRegistry;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(JOB_QUEUE) private readonly queue: JobQueue,
    @Inject(AuthService) auth: AuthService,
  ) {
    this.registry = auth.registry;
  }

  async get(ctx: TenantContext, entityTypeKey: string): Promise<ParserView | null> {
    this.registry.require(ctx, 'sources.manage');
    return tenantScope(this.database.db, ctx, async (tx) => {
      const { source } = await this.sourceOf(tx, ctx, entityTypeKey);
      const row = await new IngestionRepository(tx, ctx.tenantId).activeParserFor(source.id);
      return row ? toView(row) : null;
    });
  }

  async save(
    ctx: TenantContext,
    entityTypeKey: string,
    body: unknown,
    expectedVersion: number | null,
  ): Promise<{ parser: ParserView; preview: MappingPreview }> {
    this.registry.require(ctx, 'sources.manage');
    return tenantScope(this.database.db, ctx, async (tx) => {
      const { type, source } = await this.sourceOf(tx, ctx, entityTypeKey);
      const definition = this.validate(type, body);
      const ingestion = new IngestionRepository(tx, ctx.tenantId);
      const current = await ingestion.activeParserFor(source.id);
      let row: ParserRow;
      if (current) {
        if (expectedVersion !== null && expectedVersion !== current.version) {
          throw new ConflictError('The mapping was changed by someone else', {
            currentVersion: current.version,
          });
        }
        const updated = await ingestion.updateParser(current.id, current.version, definition);
        if (!updated) throw new ConflictError('The mapping was changed by someone else');
        row = updated;
      } else {
        row = await ingestion.insertParser({
          kind: 'mapping',
          entityTypeId: type.id,
          sourceId: source.id,
          definition,
        });
      }
      await new PgAuditWriter(tx).write(ctx, {
        action: current ? 'parsers.update' : 'parsers.create',
        targetType: 'parser',
        targetId: row.id,
        before: current?.definition ?? null,
        after: definition,
      });
      await new PgOutboxAppender(tx).append(
        createEvent(ctx, 'parsers.changed', {
          parserId: row.id,
          sourceId: source.id,
          entityTypeId: type.id,
          version: row.version,
        }),
      );
      const preview = await this.previewWith(tx, ctx, type, source.id, definition, null);
      return { parser: toView(row), preview };
    });
  }

  /** Map and validate without saving (R1.23). `runId` picks an upload; default is the latest. */
  async preview(
    ctx: TenantContext,
    entityTypeKey: string,
    body: unknown,
    runId: string | null,
  ): Promise<MappingPreview> {
    this.registry.require(ctx, 'sources.manage');
    return tenantScope(this.database.db, ctx, async (tx) => {
      const { type, source } = await this.sourceOf(tx, ctx, entityTypeKey);
      return this.previewWith(tx, ctx, type, source.id, this.validate(type, body), runId);
    });
  }

  /** Re-run every raw record of an upload through the current parser version (R1.24). */
  async replay(
    ctx: TenantContext,
    runId: string,
    wholeSource: boolean,
  ): Promise<{ replayRunId: string; parserId: string; parserVersion: number }> {
    this.registry.require(ctx, 'sources.manage');
    const result = await tenantScope(this.database.db, ctx, async (tx) => {
      const ingestion = new IngestionRepository(tx, ctx.tenantId);
      const run = await ingestion.runById(runId);
      if (!run) throw new NotFoundError('Upload', runId);
      const parser = await ingestion.activeParserFor(run.sourceId);
      if (!parser)
        throw new ValidationError('This source has no parser to replay with', [
          { path: 'parser', message: 'save a mapping first' },
        ]);
      const replayRun = await ingestion.startRun(run.sourceId, 'replay', {
        replays: run.id,
        wholeSource,
        parserId: parser.id,
        parserVersion: parser.version,
      });
      await new PgAuditWriter(tx).write(ctx, {
        action: 'records.replay',
        targetType: 'connector_run',
        targetId: replayRun.id,
        after: { replays: run.id, parserId: parser.id, parserVersion: parser.version },
      });
      return {
        replayRunId: replayRun.id,
        parserId: parser.id,
        parserVersion: parser.version,
        sourceRunId: run.id,
      };
    });
    await this.queue.enqueue(
      'records.replay',
      {
        tenantId: ctx.tenantId,
        runId: result.replayRunId,
        parserId: result.parserId,
        sourceRunId: result.sourceRunId,
        wholeSource,
      },
      `records.replay:${result.replayRunId}`,
    );
    return {
      replayRunId: result.replayRunId,
      parserId: result.parserId,
      parserVersion: result.parserVersion,
    };
  }

  private async sourceOf(
    tx: Parameters<Parameters<typeof tenantScope>[2]>[0],
    ctx: TenantContext,
    entityTypeKey: string,
  ): Promise<{ type: EntityTypeRow; source: { id: string } }> {
    const type = await new EntityTypeRepository(tx, ctx.tenantId).byKey(entityTypeKey);
    if (!type) throw new NotFoundError('Entity type', entityTypeKey);
    const source = await new IngestionRepository(tx, ctx.tenantId).uploadSourceFor(
      type.id,
      type.key,
    );
    return { type, source };
  }

  private validate(type: EntityTypeRow, body: unknown): MappingDefinition {
    const parsed = mappingParserSchema.safeParse(body);
    if (!parsed.success)
      throw new ValidationError(
        'Invalid mapping',
        parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    const issues: { path: string; message: string }[] = [];
    if (parsed.data.entityType !== type.key)
      issues.push({ path: 'entityType', message: `must be ${type.key}` });
    const fields = new Set(type.definition.fields.map((f) => f.key));
    parsed.data.columns.forEach((c, i) => {
      if (!fields.has(c.target))
        issues.push({
          path: `columns.${i}.target`,
          message: `${type.key} has no field ${c.target}`,
        });
    });
    if (issues.length > 0)
      throw new ValidationError('Mapping does not fit the entity type', issues);
    return parsed.data;
  }

  private async previewWith(
    tx: Parameters<Parameters<typeof tenantScope>[2]>[0],
    ctx: TenantContext,
    type: EntityTypeRow,
    sourceId: string,
    definition: MappingDefinition,
    runId: string | null,
  ): Promise<MappingPreview> {
    const ingestion = new IngestionRepository(tx, ctx.tenantId);
    // Default to the latest upload: a replay run holds no raw records of its own.
    const previewRunId =
      runId ??
      (await ingestion.listRuns(sourceId, 50)).find((r) => r.trigger === 'upload')?.id ??
      null;
    const all: RawRecordRow[] = previewRunId ? await ingestion.rawRecordsOfRun(previewRunId) : [];
    const raws = all.slice(0, PREVIEW_ROWS);
    const parser = new MappingParser({ entityTypeId: type.id, definition });
    const columns = new Set<string>();
    const candidates: (CandidateRecord & {
      source: Record<string, unknown>;
      externalId: string | null;
    })[] = [];
    for (const raw of raws) {
      const [c] = await parser.parse({
        id: raw.id,
        payload: raw.payload,
        externalId: raw.externalId,
      });
      const source = (raw.payload ?? {}) as Record<string, unknown>;
      Object.keys(source).forEach((k) => columns.add(k));
      if (c) candidates.push({ ...c, source, externalId: raw.externalId });
    }
    const report = await writeCandidates(candidates, new PgRecordStore(tx, ctx.tenantId), {
      dryRun: true,
      locale: localeOf(definition),
    });
    const errorsByRaw = new Map(report.rejections.map((r) => [r.candidate.rawRecordId, r.errors]));
    const rows: PreviewRow[] = candidates.map((c) => ({
      rawRecordId: c.rawRecordId ?? '',
      externalId: c.externalId,
      source: c.source,
      data: Object.fromEntries(
        Object.entries(c.data).filter(
          ([, v]) => !(v && typeof v === 'object' && '__transformError' in v),
        ),
      ),
      errors: errorsByRaw.get(c.rawRecordId) ?? [],
    }));
    return {
      runId: previewRunId,
      rows,
      summary: {
        wouldCreate: report.created,
        wouldReject: report.rejected,
        previewed: rows.length,
      },
      missingColumns: raws.length > 0 ? missingColumns(definition, [...columns]) : [],
    };
  }
}
