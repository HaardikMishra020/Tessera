import { createEvent, systemContext } from '@tessera/core';
import {
  IngestionRepository,
  PgOutboxAppender,
  PgRecordStore,
  tenantScope,
  type Database,
  type ParserRow,
} from '@tessera/db';
import {
  writeCandidates,
  type CandidateRecord,
  type Parser,
  type WriteReport,
} from '@tessera/parser-sdk';
import type { NormaliseLocale } from '@tessera/parser-sdk';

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
}

/**
 * `upload.parse` and `records.replay`: run every raw record of a run (or a whole source) through
 * the parser into the write pipeline, and record the counts on the run (R1.21, R1.24). Everything
 * happens inside one tenant transaction, so a failing job leaves the run marked failed and the
 * records untouched.
 */
export async function processParseJob(job: ParseJob, deps: ParseDeps): Promise<ParseJobResult> {
  const ctx = systemContext(job.tenantId, []);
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
        parserId: null,
        writtenEntityTypeIds: [],
        skipped: 'no_parser',
      };
    }
    const { parser, locale } = deps.parserFactory(parserRow);
    const raws = job.wholeSource
      ? await ingestion.rawRecordsOfSource(run.sourceId)
      : await ingestion.rawRecordsOfRun(job.sourceRunId ?? run.id);
    try {
      const candidates: CandidateRecord[] = [];
      for (const raw of raws) {
        const produced = await parser.parse({
          id: raw.id,
          payload: raw.payload,
          externalId: raw.externalId,
        });
        for (const c of produced) candidates.push({ ...c, rawRecordId: raw.id });
      }
      if (job.wholeSource) {
        for (const r of raws) await ingestion.clearRejectionsForRun(r.runId);
      } else {
        await ingestion.clearRejectionsForRun(job.sourceRunId ?? run.id);
      }
      const report = await writeCandidates(candidates, new PgRecordStore(tx, job.tenantId), {
        locale,
        parserId: parserRow.id,
        runId: run.id,
      });
      // Same event the API's direct write publishes, inside the same transaction as the records.
      const writtenEntityTypeIds =
        report.created + report.merged > 0
          ? [...new Set(candidates.map((c) => c.entityTypeId))]
          : [];
      const outbox = new PgOutboxAppender(tx);
      for (const entityTypeId of writtenEntityTypeIds) {
        await outbox.append(
          createEvent(ctx, 'records.written', {
            entityTypeId,
            created: report.created,
            merged: report.merged,
            runId: run.id,
          }),
        );
      }
      await ingestion.updateRun(run.id, {
        status: 'succeeded',
        finishedAt: new Date(),
        fetched: raws.length,
        written: report.created,
        merged: report.merged,
        rejected: report.rejected,
        error: null,
        metadata: {
          awaitingParser: false,
          parserId: parserRow.id,
          parserVersion: parserRow.version,
        },
      });
      return {
        rawRecords: raws.length,
        created: report.created,
        merged: report.merged,
        rejected: report.rejected,
        parserId: parserRow.id,
        writtenEntityTypeIds,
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

/** Record a failed job on its run, outside the failed transaction. */
export async function markRunFailed(
  db: Database,
  tenantId: string,
  runId: string,
  message: string,
): Promise<void> {
  const ctx = systemContext(tenantId, []);
  await tenantScope(db, ctx, (tx) =>
    new IngestionRepository(tx, tenantId).updateRun(runId, {
      status: 'failed',
      finishedAt: new Date(),
      error: message.slice(0, 2000),
    }),
  );
}
