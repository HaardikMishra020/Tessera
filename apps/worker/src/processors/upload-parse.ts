import { createEvent, systemContext, type TenantContext } from '@tessera/core';
import {
  DataSourceRepository,
  IngestionRepository,
  PgOutboxAppender,
  PgRecordStore,
  tenantScope,
  type ConnectorRunRow,
  type Database,
  type ParserRow,
  type RawRecordRow,
  type TenantTransaction,
} from '@tessera/db';
import {
  writeCandidates,
  type CandidateRecord,
  type Parser,
  type WriteReport,
} from '@tessera/parser-sdk';
import type { NormaliseLocale } from '@tessera/parser-sdk';
import type { SourceHealth } from '@tessera/schemas';
import {
  aiParserContext,
  parseWithAi,
  prepareExtractions,
  storedExtractions,
  type AiParseDeps,
  type PreparedExtraction,
} from './ai-extraction';

export interface ParseJob {
  tenantId: string;
  runId: string;
  /** Replay only: the parser version to use; otherwise the source's active parser. */
  parserId?: string;
  /** Replay only: the upload run whose raw records are replayed; counts go on `runId`. */
  sourceRunId?: string;
  /** Replay only: run through every raw record of the source, not just one upload's. */
  wholeSource?: boolean;
}

export interface ParseJobResult extends Omit<WriteReport, 'rejections'> {
  rawRecords: number;
  /** AI parsers: candidates held for review instead of written (Spec 03 R3.16). */
  queued: number;
  parserId: string | null;
  /** Entity types that gained or changed records; the caller invalidates their cached results. */
  writtenEntityTypeIds: string[];
  skipped?: 'no_parser';
}

/** Builds a Parser (and the locale its values are written in) from a stored parsers row. */
export type ParserFactory = (row: ParserRow) => { parser: Parser; locale: NormaliseLocale };

export interface ParseDeps {
  db: Database;
  parserFactory: ParserFactory;
  /** The AI gateway and document store; required only by sources with an AI parser (Spec 03). */
  ai?: AiParseDeps;
}

export interface ParseStepInput {
  /** The run that records the counts and that lineage and rejections point at. */
  run: ConnectorRunRow;
  parserRow: ParserRow;
  /** The raw records to parse, in arrival order. */
  raws: readonly RawRecordRow[];
  /** Runs whose earlier rejections of these raw records are cleared before fresh ones are written. */
  clearRejectionsOf: readonly string[];
  /** AI parsers: extractions made before the transaction opened, by raw record id. */
  prepared?: ReadonlyMap<string, PreparedExtraction>;
}

export interface ParseStepResult extends Omit<WriteReport, 'rejections'> {
  writtenEntityTypeIds: string[];
  /** Candidates held for review (AI parsers); 0 for mapping parsers. */
  queued: number;
  /** Merged into the run's metadata by the caller (AI parsers: extractions and held candidates). */
  metadata: Record<string, unknown>;
}

/**
 * The parse step shared by `upload.parse`, `records.replay` and `connector.run` (R1.21, R1.24,
 * R2.10): run the raw records through the parser into the write pipeline inside the caller's
 * tenant transaction and announce `records.written` per entity type in that same transaction.
 * The caller records the counts on its run, because what "fetched" means differs per job.
 */
export async function parseRawRecords(
  tx: TenantTransaction,
  ctx: TenantContext,
  input: ParseStepInput,
  parserFactory: ParserFactory,
  ai?: AiParseDeps,
): Promise<ParseStepResult> {
  const ingestion = new IngestionRepository(tx, ctx.tenantId);
  if (input.parserRow.kind === 'ai') {
    for (const runId of new Set(input.clearRejectionsOf))
      await ingestion.clearRejectionsForRun(runId);
    return parseWithAi(
      tx,
      ctx,
      {
        runId: input.run.id,
        sourceId: input.run.sourceId,
        parserRow: input.parserRow,
        raws: input.raws,
        ...(input.prepared ? { prepared: input.prepared } : {}),
      },
      ai,
    );
  }
  const { parser, locale } = parserFactory(input.parserRow);
  const candidates: CandidateRecord[] = [];
  for (const raw of input.raws) {
    const produced = await parser.parse({
      id: raw.id,
      payload: raw.payload,
      externalId: raw.externalId,
    });
    for (const c of produced) candidates.push({ ...c, rawRecordId: raw.id });
  }
  for (const runId of new Set(input.clearRejectionsOf))
    await ingestion.clearRejectionsForRun(runId);
  const report = await writeCandidates(candidates, new PgRecordStore(tx, ctx.tenantId), {
    locale,
    parserId: input.parserRow.id,
    runId: input.run.id,
  });
  // Same event the API's direct write publishes, inside the same transaction as the records.
  const writtenEntityTypeIds =
    report.created + report.merged > 0 ? [...new Set(candidates.map((c) => c.entityTypeId))] : [];
  const outbox = new PgOutboxAppender(tx);
  for (const entityTypeId of writtenEntityTypeIds) {
    await outbox.append(
      createEvent(ctx, 'records.written', {
        entityTypeId,
        created: report.created,
        merged: report.merged,
        runId: input.run.id,
      }),
    );
  }
  return {
    created: report.created,
    merged: report.merged,
    rejected: report.rejected,
    writtenEntityTypeIds,
    queued: 0,
    metadata: {},
  };
}

/** The raw records a job parses: one upload's (or replayed run's), or a whole source's. */
async function rawRecordsOf(
  ingestion: IngestionRepository,
  job: ParseJob,
  run: ConnectorRunRow,
): Promise<RawRecordRow[]> {
  return job.wholeSource
    ? ingestion.rawRecordsOfSource(run.sourceId)
    : ingestion.rawRecordsOfRun(job.sourceRunId ?? run.id);
}

/**
 * AI parsers only: make the model calls before the write transaction opens, so a long extraction
 * never holds a transaction (and its connection) open. Extractions this parser version already
 * made are reused without a call (R3.18). Returns undefined for other parser kinds.
 */
async function prepareAiJob(
  job: ParseJob,
  deps: ParseDeps,
  ctx: TenantContext,
): Promise<ReadonlyMap<string, PreparedExtraction> | undefined> {
  const ai = deps.ai;
  if (!ai) return undefined;
  const plan = await tenantScope(deps.db, ctx, async (tx) => {
    const ingestion = new IngestionRepository(tx, job.tenantId);
    const run = await ingestion.runById(job.runId);
    if (!run) return null;
    const parserRow = job.parserId
      ? await ingestion.parserById(job.parserId)
      : await ingestion.activeParserFor(run.sourceId);
    if (!parserRow || parserRow.kind !== 'ai') return null;
    const raws = await rawRecordsOf(ingestion, job, run);
    return {
      run,
      parserRow,
      raws,
      parser: await aiParserContext(tx, ctx, parserRow),
      stored: await storedExtractions(tx, ctx, run.sourceId, parserRow, raws),
    };
  });
  if (!plan) return undefined;
  try {
    return await prepareExtractions(
      ctx,
      ai,
      plan.parserRow,
      plan.parser,
      plan.raws,
      plan.stored,
      plan.run.id,
    );
  } catch (e) {
    throw new ParseJobError(plan.run.id, e instanceof Error ? e.message : String(e), { cause: e });
  }
}

/**
 * `upload.parse` and `records.replay`: run every raw record of a run (or a whole source) through
 * the parser into the write pipeline, and record the counts on the run (R1.21, R1.24). Everything
 * is written inside one tenant transaction, so a failing job leaves the run marked failed and the
 * records untouched. The source's health follows the outcome as after a connector run (R2.9).
 */
export async function processParseJob(job: ParseJob, deps: ParseDeps): Promise<ParseJobResult> {
  const ctx = systemContext(job.tenantId, []);
  const prepared = await prepareAiJob(job, deps, ctx);
  return tenantScope(deps.db, ctx, async (tx) => {
    const ingestion = new IngestionRepository(tx, job.tenantId);
    const run = await ingestion.runById(job.runId);
    if (!run) throw new Error(`run ${job.runId} not found in tenant ${job.tenantId}`);
    const parserRow = job.parserId
      ? await ingestion.parserById(job.parserId)
      : await ingestion.activeParserFor(run.sourceId);
    if (!parserRow) {
      await ingestion.updateRun(run.id, {
        status: 'succeeded',
        finishedAt: new Date(),
        metadata: { awaitingParser: true },
      });
      return {
        rawRecords: 0,
        created: 0,
        merged: 0,
        rejected: 0,
        queued: 0,
        parserId: null,
        writtenEntityTypeIds: [],
        skipped: 'no_parser',
      };
    }
    const raws = await rawRecordsOf(ingestion, job, run);
    try {
      const report = await parseRawRecords(
        tx,
        ctx,
        {
          run,
          parserRow,
          raws,
          clearRejectionsOf: job.wholeSource
            ? raws.map((r) => r.runId)
            : [job.sourceRunId ?? run.id],
          ...(prepared ? { prepared } : {}),
        },
        deps.parserFactory,
        deps.ai,
      );
      const finishedAt = new Date();
      await ingestion.updateRun(run.id, {
        status: 'succeeded',
        finishedAt,
        fetched: raws.length,
        written: report.created,
        merged: report.merged,
        rejected: report.rejected,
        error: null,
        metadata: {
          ...report.metadata,
          awaitingParser: false,
          parserId: parserRow.id,
          parserVersion: parserRow.version,
        },
      });
      const health: SourceHealth = report.rejected > 0 ? 'warning' : 'healthy';
      await new DataSourceRepository(tx, job.tenantId).setHealth(run.sourceId, health, finishedAt);
      return {
        rawRecords: raws.length,
        created: report.created,
        merged: report.merged,
        rejected: report.rejected,
        queued: report.queued,
        parserId: parserRow.id,
        writtenEntityTypeIds: report.writtenEntityTypeIds,
      };
    } catch (e) {
      // Mark the failure in a way that survives the rollback of this transaction: rethrow after
      // the caller's transaction ends; the BullMQ worker writes the failure status separately.
      throw new ParseJobError(run.id, e instanceof Error ? e.message : String(e), { cause: e });
    }
  });
}

export class ParseJobError extends Error {
  constructor(
    readonly runId: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'ParseJobError';
  }
}

/** Record a failed job on its run, outside the failed transaction; the source becomes `failing`. */
export async function markRunFailed(
  db: Database,
  tenantId: string,
  runId: string,
  message: string,
): Promise<void> {
  const ctx = systemContext(tenantId, []);
  await tenantScope(db, ctx, async (tx) => {
    const ingestion = new IngestionRepository(tx, tenantId);
    const finishedAt = new Date();
    await ingestion.updateRun(runId, {
      status: 'failed',
      finishedAt,
      error: message.slice(0, 2000),
    });
    const run = await ingestion.runById(runId);
    if (run)
      await new DataSourceRepository(tx, tenantId).setHealth(run.sourceId, 'failing', finishedAt);
  });
}
