import { Inject, Injectable } from '@nestjs/common';
import type { ObjectStorage } from '@tessera/connector-sdk';
import {
  ConflictError,
  createEvent,
  NotFoundError,
  ValidationError,
  type AiGateway,
  type PermissionRegistry,
  type TenantContext,
} from '@tessera/core';
import {
  DataSourceRepository,
  EntityTypeRepository,
  IngestionRepository,
  PgAuditWriter,
  PgOutboxAppender,
  PgRecordStore,
  tenantScope,
  type DatabaseHandle,
  type DataSourceRow,
  type EntityTypeRow,
  type ParserRow,
  type RawRecordRow,
  type TenantTransaction,
} from '@tessera/db';
import {
  AiParseError,
  documentOf,
  extractDocument,
  MappingParser,
  missingColumns,
  writeAiCandidates,
  writeCandidates,
  type CandidateRecord,
  type NormaliseLocale,
} from '@tessera/parser-sdk';
import {
  aiParserSchema,
  mappingParserSchema,
  parserDefinitionSchema,
  type AiParser as AiParserDefinition,
  type MappingParser as MappingDefinition,
  type ParserDefinition,
} from '@tessera/schemas';
import { AI_GATEWAY } from '../ai/ai.module';
import { AuthService } from '../auth/auth.service';
import { DATABASE } from '../database/database.module';
import { JOB_QUEUE, type JobQueue } from '../queue/job-queue';
import { OBJECT_STORAGE } from '../storage/storage.module';
import { isAiBody, previewCandidates, validateAiDefinition, type AiPreview } from './ai-preview';

export const PREVIEW_ROWS = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  entityTypeId: string;
  definition: ParserDefinition;
  updatedAt: string;
}

function toView(row: ParserRow): ParserView {
  return {
    id: row.id,
    kind: row.kind,
    version: row.version,
    status: row.status,
    entityTypeId: row.entityTypeId,
    definition: parserDefinitionSchema.parse(row.definition),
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

/** The entity type a Spec 01 upload source feeds, held in its configuration. */
function uploadEntityTypeId(source: DataSourceRow): string | null {
  if (source.connectorType !== 'upload') return null;
  const config = source.config as { entityTypeId?: unknown } | null;
  return typeof config?.entityTypeId === 'string' ? config.entityTypeId : null;
}

/**
 * The mapping parser of a data source (R1.22 to R1.24, generalised by Spec 02 R2.10 from "the
 * upload source of an entity type" to any source). Saving validates the definition against the
 * entity type it targets, bumps the parser version, and returns a preview of the latest run's
 * first rows mapped and validated; nothing is written until a replay or the next run goes through
 * the worker. The Spec 01 entity-type routes resolve the entity type's upload source and delegate.
 */
@Injectable()
export class ParsersService {
  private readonly registry: PermissionRegistry;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(JOB_QUEUE) private readonly queue: JobQueue,
    @Inject(AuthService) auth: AuthService,
    @Inject(AI_GATEWAY) private readonly gateway: AiGateway,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {
    this.registry = auth.registry;
  }

  get(ctx: TenantContext, entityTypeKey: string): Promise<ParserView | null> {
    this.registry.require(ctx, 'sources.manage');
    return tenantScope(this.database.db, ctx, async (tx) => {
      const { source } = await this.uploadSourceOf(tx, ctx, entityTypeKey);
      return this.currentParser(tx, ctx, source.id);
    });
  }

  getBySource(ctx: TenantContext, sourceId: string): Promise<ParserView | null> {
    this.registry.require(ctx, 'sources.manage');
    return tenantScope(this.database.db, ctx, async (tx) => {
      await this.sourceOrThrow(tx, ctx, sourceId);
      return this.currentParser(tx, ctx, sourceId);
    });
  }

  save(
    ctx: TenantContext,
    entityTypeKey: string,
    body: unknown,
    expectedVersion: number | null,
  ): Promise<{ parser: ParserView; preview: MappingPreview }> {
    this.registry.require(ctx, 'sources.manage');
    return tenantScope(this.database.db, ctx, async (tx) => {
      const { type, source } = await this.uploadSourceOf(tx, ctx, entityTypeKey);
      const definition = this.validate(type, body);
      const saved = await this.saveFor(tx, ctx, source, type, definition, expectedVersion);
      return {
        parser: saved.parser,
        preview: await this.previewWith(tx, ctx, type, source.id, definition, null),
      };
    });
  }

  saveBySource(
    ctx: TenantContext,
    sourceId: string,
    body: unknown,
    expectedVersion: number | null,
  ): Promise<{ parser: ParserView; preview: MappingPreview | null }> {
    this.registry.require(ctx, 'sources.manage');
    return tenantScope(this.database.db, ctx, async (tx) => {
      const source = await this.sourceOrThrow(tx, ctx, sourceId);
      const type = await this.targetTypeOf(tx, ctx, source, body);
      // An AI parser is saved without a preview: previewing calls the model (R3.17), which only
      // happens when the administrator asks for it on a chosen document.
      if (isAiBody(body)) {
        const definition = validateAiDefinition(type, body);
        const saved = await this.saveFor(tx, ctx, source, type, definition, expectedVersion);
        return { parser: saved.parser, preview: null };
      }
      const definition = this.validate(type, body);
      const saved = await this.saveFor(tx, ctx, source, type, definition, expectedVersion);
      return {
        parser: saved.parser,
        preview: await this.previewWith(tx, ctx, type, source.id, definition, null),
      };
    });
  }

  /**
   * Saves a mapping parser for a source inside the caller's transaction, with the validation,
   * version bump, audit row and event of `saveBySource`: for the approval of an AI mapping proposal,
   * which writes in one transaction with its other objects (Spec 06, R6.16, R6.18). No preview is
   * computed: the approver saw it on the proposal. Records change only on a replay or the next run.
   */
  async saveMappingIn(
    tx: TenantTransaction,
    ctx: TenantContext,
    sourceId: string,
    body: unknown,
  ): Promise<ParserView> {
    this.registry.require(ctx, 'sources.manage');
    if (isAiBody(body))
      throw new ValidationError('Only a mapping parser is saved this way', [
        { path: 'kind', message: 'expected a mapping parser' },
      ]);
    const source = await this.sourceOrThrow(tx, ctx, sourceId);
    const type = await this.targetTypeOf(tx, ctx, source, body);
    const definition = this.validate(type, body);
    return (await this.saveFor(tx, ctx, source, type, definition, null)).parser;
  }

  /** Map and validate without saving (R1.23). `runId` picks a run; default is the latest with raw records. */
  preview(
    ctx: TenantContext,
    entityTypeKey: string,
    body: unknown,
    runId: string | null,
  ): Promise<MappingPreview> {
    this.registry.require(ctx, 'sources.manage');
    return tenantScope(this.database.db, ctx, async (tx) => {
      const { type, source } = await this.uploadSourceOf(tx, ctx, entityTypeKey);
      return this.previewWith(tx, ctx, type, source.id, this.validate(type, body), runId);
    });
  }

  previewBySource(
    ctx: TenantContext,
    sourceId: string,
    body: unknown,
    runId: string | null,
  ): Promise<MappingPreview | AiPreview> {
    this.registry.require(ctx, 'sources.manage');
    const b = body as { kind?: unknown; rawRecordId?: unknown } | null;
    if (
      isAiBody(body) ||
      (b !== null && typeof b === 'object' && b.kind === undefined && 'rawRecordId' in b)
    )
      return this.previewAi(ctx, sourceId, body);
    return this.previewMappingBySource(ctx, sourceId, body, runId);
  }

  /** A mapping parser preview over a source's samples, writing nothing (used by the assistant too). */
  previewMappingBySource(
    ctx: TenantContext,
    sourceId: string,
    body: unknown,
    runId: string | null,
  ): Promise<MappingPreview> {
    this.registry.require(ctx, 'sources.manage');
    return tenantScope(this.database.db, ctx, async (tx) => {
      const source = await this.sourceOrThrow(tx, ctx, sourceId);
      const type = await this.targetTypeOf(tx, ctx, source, body);
      return this.previewWith(tx, ctx, type, sourceId, this.validate(type, body), runId);
    });
  }

  /**
   * Re-run every raw record of a run (or of its whole source) through the current parser version
   * (R1.24). When `sourceId` is given the run must belong to that source.
   */
  async replay(
    ctx: TenantContext,
    runId: string,
    wholeSource: boolean,
    sourceId?: string,
  ): Promise<{ replayRunId: string; parserId: string; parserVersion: number }> {
    this.registry.require(ctx, 'sources.manage');
    const result = await tenantScope(this.database.db, ctx, async (tx) => {
      const ingestion = new IngestionRepository(tx, ctx.tenantId);
      const run = await ingestion.runById(runId);
      if (!run || (sourceId !== undefined && run.sourceId !== sourceId))
        throw new NotFoundError('Run', runId);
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

  private async currentParser(
    tx: TenantTransaction,
    ctx: TenantContext,
    sourceId: string,
  ): Promise<ParserView | null> {
    const row = await new IngestionRepository(tx, ctx.tenantId).activeParserFor(sourceId);
    return row ? toView(row) : null;
  }

  private async saveFor(
    tx: TenantTransaction,
    ctx: TenantContext,
    source: DataSourceRow,
    type: EntityTypeRow,
    definition: ParserDefinition,
    expectedVersion: number | null,
  ): Promise<{ parser: ParserView }> {
    const ingestion = new IngestionRepository(tx, ctx.tenantId);
    const current = await ingestion.activeParserFor(source.id);
    let row: ParserRow;
    if (current) {
      if (current.entityTypeId !== type.id)
        throw new ValidationError('A source feeds one entity type', [
          { path: 'entityType', message: 'the existing parser targets another entity type' },
        ]);
      if (current.kind !== definition.kind)
        throw new ValidationError('A parser keeps its kind', [
          { path: 'kind', message: `this source's parser is of kind ${current.kind}` },
        ]);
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
        kind: definition.kind,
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
    return { parser: toView(row) };
  }

  /**
   * Run an AI parser on one raw record of the source without writing (R3.17): the body is either
   * an AI parser definition being edited, or `{ rawRecordId }` alone for the saved parser. The
   * default document is the first raw record of the latest run that received files. The model
   * call happens outside any transaction; validation runs as a dry run of the shared pipeline.
   */
  private async previewAi(ctx: TenantContext, sourceId: string, body: unknown): Promise<AiPreview> {
    const { rawRecordId, ...definitionBody } = (body ?? {}) as Record<string, unknown>;
    const plan = await tenantScope(this.database.db, ctx, async (tx) => {
      const source = await this.sourceOrThrow(tx, ctx, sourceId);
      const ingestion = new IngestionRepository(tx, ctx.tenantId);
      const current = await ingestion.activeParserFor(sourceId);
      let type: EntityTypeRow;
      let definition: AiParserDefinition;
      if (isAiBody(body)) {
        type = await this.targetTypeOf(tx, ctx, source, definitionBody);
        definition = validateAiDefinition(type, definitionBody);
      } else {
        if (!current || current.kind !== 'ai')
          throw new ValidationError('This source has no AI parser to preview', [
            { path: 'kind', message: 'send an AI parser definition to preview' },
          ]);
        const found = await new EntityTypeRepository(tx, ctx.tenantId).byId(current.entityTypeId);
        if (!found) throw new NotFoundError('Entity type', current.entityTypeId);
        type = found;
        definition = aiParserSchema.parse(current.definition);
      }
      const raw = await this.previewRawRecord(tx, ctx, sourceId, rawRecordId);
      let doc;
      try {
        doc = documentOf(raw);
      } catch (e) {
        if (e instanceof AiParseError)
          throw new ValidationError(e.message, [{ path: 'rawRecordId', message: e.message }]);
        throw e;
      }
      const sameParser = current?.kind === 'ai' && current.entityTypeId === type.id;
      return {
        type,
        definition,
        raw,
        doc,
        parserId: sameParser ? current.id : 'preview',
        parserVersion: sameParser ? current.version : 0,
      };
    });
    const bytes = await this.storage.get(plan.doc.storageKey);
    const extraction = await extractDocument(this.gateway, ctx, {
      entityType: plan.type.definition,
      definition: plan.definition,
      parserId: plan.parserId,
      parserVersion: plan.parserVersion,
      bytes,
    });
    const report = await tenantScope(this.database.db, ctx, (tx) =>
      writeAiCandidates(
        {
          extractions: [{ rawRecordId: plan.raw.id, extraction }],
          entityTypeId: plan.type.id,
          parserId: plan.parserId,
          parserVersion: plan.parserVersion,
          confidenceThreshold: plan.definition.confidenceThreshold,
          dryRun: true,
        },
        new PgRecordStore(tx, ctx.tenantId),
      ),
    );
    const candidates = previewCandidates(report.accepted, report.held);
    return {
      kind: 'ai',
      rawRecordId: plan.raw.id,
      fileName: plan.doc.fileName,
      provider: extraction.provider,
      model: extraction.model,
      unreadablePages: extraction.unreadablePages,
      candidates,
      summary: {
        candidates: candidates.length,
        wouldWrite: report.accepted.length,
        wouldQueue: report.queued,
      },
    };
  }

  /** The chosen raw record of a source, or the first one of its latest run that received any. */
  private async previewRawRecord(
    tx: TenantTransaction,
    ctx: TenantContext,
    sourceId: string,
    rawRecordId: unknown,
  ): Promise<RawRecordRow> {
    const ingestion = new IngestionRepository(tx, ctx.tenantId);
    if (rawRecordId !== undefined && rawRecordId !== null) {
      if (typeof rawRecordId !== 'string' || !UUID.test(rawRecordId))
        throw new ValidationError('Invalid raw record id', [
          { path: 'rawRecordId', message: 'must be a raw record id' },
        ]);
      const raw = await ingestion.rawRecordById(rawRecordId);
      if (!raw || raw.sourceId !== sourceId) throw new NotFoundError('Raw record', rawRecordId);
      return raw;
    }
    for (const run of await ingestion.listRuns(sourceId, 50)) {
      if (run.trigger === 'replay') continue;
      const [first] = await ingestion.rawRecordsOfRun(run.id);
      if (first) return first;
    }
    throw new ValidationError('This source has no document to preview yet', [
      { path: 'rawRecordId', message: 'upload a document first' },
    ]);
  }

  private async sourceOrThrow(
    tx: TenantTransaction,
    ctx: TenantContext,
    sourceId: string,
  ): Promise<DataSourceRow> {
    const source = await new DataSourceRepository(tx, ctx.tenantId).byId(sourceId);
    if (!source) throw new NotFoundError('Data source', sourceId);
    return source;
  }

  /** The Spec 01 shape: an entity type's one upload source, created on first use. */
  private async uploadSourceOf(
    tx: TenantTransaction,
    ctx: TenantContext,
    entityTypeKey: string,
  ): Promise<{ type: EntityTypeRow; source: DataSourceRow }> {
    const type = await new EntityTypeRepository(tx, ctx.tenantId).byKey(entityTypeKey);
    if (!type) throw new NotFoundError('Entity type', entityTypeKey);
    const source = await new IngestionRepository(tx, ctx.tenantId).uploadSourceFor(
      type.id,
      type.key,
    );
    return { type, source };
  }

  /**
   * Which entity type a mapping for this source targets: fixed for an upload source, otherwise
   * the `entityType` key the mapping names.
   */
  private async targetTypeOf(
    tx: TenantTransaction,
    ctx: TenantContext,
    source: DataSourceRow,
    body: unknown,
  ): Promise<EntityTypeRow> {
    const types = new EntityTypeRepository(tx, ctx.tenantId);
    const fixed = uploadEntityTypeId(source);
    if (fixed) {
      const type = await types.byId(fixed);
      if (!type) throw new NotFoundError('Entity type', fixed);
      return type;
    }
    const key = (body as { entityType?: unknown } | null)?.entityType;
    if (typeof key !== 'string')
      throw new ValidationError('Invalid mapping', [
        { path: 'entityType', message: 'the entity type key the mapping targets is required' },
      ]);
    const type = await types.byKey(key);
    if (!type)
      throw new ValidationError('Mapping targets an unknown entity type', [
        { path: 'entityType', message: `no entity type ${key}` },
      ]);
    return type;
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
    tx: TenantTransaction,
    ctx: TenantContext,
    type: EntityTypeRow,
    sourceId: string,
    definition: MappingDefinition,
    runId: string | null,
  ): Promise<MappingPreview> {
    const ingestion = new IngestionRepository(tx, ctx.tenantId);
    // Default to the latest run that fetched something: a replay run holds no raw records of its own.
    const previewRunId =
      runId ??
      (await ingestion.listRuns(sourceId, 50)).find(
        (r) => r.trigger !== 'replay' && r.status !== 'skipped',
      )?.id ??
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
