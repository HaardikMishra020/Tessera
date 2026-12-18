import type { ConnectorRegistry } from '@tessera/connector-sdk';
import { createEvent, decryptFields, systemContext, type SecretBox } from '@tessera/core';
import {
  DataSourceRepository,
  IngestionRepository,
  PgOutboxAppender,
  tenantScope,
  type ConnectorRunRow,
  type Database,
} from '@tessera/db';
import type { SourceHealth } from '@tessera/schemas';
import type { AiParseDeps } from './ai-extraction';
import { parseRawRecords, type ParserFactory } from './upload-parse';

/** `connector.run` job data (mirrors `JobPayloads['connector.run']` in the API). */
export interface ConnectorRunJob {
  tenantId: string;
  sourceId: string;
  /** Present for manual runs (the API created the run row); absent for the scheduler's jobs. */
  runId?: string;
  trigger: 'schedule' | 'manual' | 'event';
}

export interface ConnectorRunDeps {
  db: Database;
  registry: ConnectorRegistry;
  secretBox: SecretBox;
  parserFactory: ParserFactory;
  /** The AI gateway and document store, for sources with an AI parser (Spec 03). */
  ai?: AiParseDeps;
}

export interface ConnectorRunResult {
  runId: string | null;
  status: 'succeeded' | 'skipped';
  /** Why a run was skipped: another run of the source was running, or the source is gone. */
  reason?: 'already_running' | 'source_missing' | 'run_not_running';
  pages: number;
  fetched: number;
  newRawRecords: number;
  created: number;
  merged: number;
  rejected: number;
  health: SourceHealth;
  /** Entity types that gained or changed records; the caller invalidates their cached results. */
  writtenEntityTypeIds: string[];
  awaitingParser: boolean;
}

const skipped = (
  runId: string | null,
  reason: NonNullable<ConnectorRunResult['reason']>,
): ConnectorRunResult => ({
  runId,
  status: 'skipped',
  reason,
  pages: 0,
  fetched: 0,
  newRawRecords: 0,
  created: 0,
  merged: 0,
  rejected: 0,
  health: 'unknown',
  writtenEntityTypeIds: [],
  awaitingParser: false,
});

/**
 * `connector.run` (R2.4, R2.8 to R2.11): fetch every page the connector yields for the source's
 * stream from its stored checkpoint, keep the new raw records (identical content is skipped by the
 * content-hash constraint), store the checkpoint reached, then parse the run's raw records with the
 * source's active parser exactly as an upload is parsed, and record counts and health.
 *
 * Transaction boundary: one tenant transaction per run. A failure anywhere (a connector error on
 * page three, a parser error) rolls back every raw record and typed record of the run, so the
 * source is left exactly as the previous successful run left it, and the checkpoint is never
 * advanced past data that was not kept. The run row is then marked failed outside that
 * transaction (`markConnectorRunFailed`). Per-page commits would keep partial pages at the cost of
 * a checkpoint that can disagree with the parsed records; they can be introduced later for very
 * large sources without changing this function's contract.
 *
 * Secrets are decrypted here, in memory, for the duration of the run, and never logged (R2.6).
 */
export async function processConnectorRun(
  job: ConnectorRunJob,
  deps: ConnectorRunDeps,
): Promise<ConnectorRunResult> {
  const ctx = systemContext(job.tenantId, []);
  let runId: string | null = job.runId ?? null;
  try {
    return await tenantScope(deps.db, ctx, async (tx) => {
      const sources = new DataSourceRepository(tx, job.tenantId);
      const ingestion = new IngestionRepository(tx, job.tenantId);
      const source = await sources.byId(job.sourceId);
      if (!source) return skipped(runId, 'source_missing');

      let run: ConnectorRunRow | null = null;
      if (job.runId) {
        run = await ingestion.runById(job.runId);
        if (!run) throw new Error(`run ${job.runId} not found for source ${job.sourceId}`);
        // A retried job for a run that already finished (failed or skipped) does nothing more.
        if (run.status !== 'running') return skipped(run.id, 'run_not_running');
      }

      // Two runs of one source never overlap (R2.8). The scheduler may fire while a manual run is
      // still going, or vice versa: the newcomer is recorded as skipped and nothing is fetched.
      const running = await sources.runningRunFor(source.id);
      if (running && running.id !== run?.id) {
        const reason = `skipped: run ${running.id} is still running`;
        const recorded =
          run ?? (await ingestion.startRun(source.id, job.trigger, { skippedFor: running.id }));
        await ingestion.updateRun(recorded.id, {
          status: 'skipped',
          finishedAt: new Date(),
          error: reason,
          metadata: { skippedFor: running.id },
        });
        return skipped(recorded.id, 'already_running');
      }
      const current = run ?? (await ingestion.startRun(source.id, job.trigger, {}));
      runId = current.id;

      const connector = deps.registry.get(source.connectorType);
      const config = decryptFields(source.config, connector.secretFields, deps.secretBox);

      let pages = 0;
      let fetched = 0;
      let newRawRecords = 0;
      let checkpoint: unknown = source.checkpoint;
      for await (const page of connector.fetch(config, source.stream, source.checkpoint)) {
        pages += 1;
        fetched += page.records.length;
        newRawRecords += await ingestion.insertRawRecords(
          source.id,
          current.id,
          page.records.map((r) => ({
            externalId: r.externalId,
            contentHash: r.contentHash,
            payload: r.payload,
          })),
        );
        checkpoint = page.checkpoint;
        if (page.done) break;
      }
      await sources.setCheckpoint(source.id, checkpoint);

      const parserRow = await ingestion.activeParserFor(source.id);
      const raws = await ingestion.rawRecordsOfRun(current.id);
      const report = parserRow
        ? await parseRawRecords(
            tx,
            ctx,
            { run: current, parserRow, raws, clearRejectionsOf: [current.id] },
            deps.parserFactory,
            deps.ai,
          )
        : {
            created: 0,
            merged: 0,
            rejected: 0,
            queued: 0,
            writtenEntityTypeIds: [],
            metadata: {},
          };
      const health: SourceHealth = report.rejected > 0 ? 'warning' : 'healthy';
      const finishedAt = new Date();
      await ingestion.updateRun(current.id, {
        status: 'succeeded',
        finishedAt,
        fetched,
        written: report.created,
        merged: report.merged,
        rejected: report.rejected,
        error: null,
        metadata: {
          ...report.metadata,
          pages,
          newRawRecords,
          duplicates: fetched - newRawRecords,
          awaitingParser: parserRow === null,
          parserId: parserRow?.id ?? null,
          parserVersion: parserRow?.version ?? null,
          checkpoint,
        },
      });
      await sources.setHealth(source.id, health, finishedAt);
      await new PgOutboxAppender(tx).append(
        createEvent(ctx, 'sources.run_finished', {
          sourceId: source.id,
          runId: current.id,
          trigger: current.trigger,
          status: 'succeeded',
          fetched,
          newRawRecords,
          written: report.created,
          merged: report.merged,
          rejected: report.rejected,
          health,
          awaitingParser: parserRow === null,
        }),
      );
      return {
        runId: current.id,
        status: 'succeeded',
        pages,
        fetched,
        newRawRecords,
        created: report.created,
        merged: report.merged,
        rejected: report.rejected,
        health,
        writtenEntityTypeIds: report.writtenEntityTypeIds,
        awaitingParser: parserRow === null,
      };
    });
  } catch (e) {
    // The transaction has rolled back; the caller records the failure with markConnectorRunFailed.
    throw new ConnectorRunError(job.sourceId, runId, e instanceof Error ? e.message : String(e), {
      cause: e,
    });
  }
}

export class ConnectorRunError extends Error {
  constructor(
    readonly sourceId: string,
    /** Null when the failure happened before a run row existed (the scheduler's jobs). */
    readonly runId: string | null,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'ConnectorRunError';
  }
}

/**
 * Record a failed connector run outside the failed transaction (R2.9): the run is marked failed
 * with the message (a run row is created first when the scheduler's job failed before it made
 * one), the source's health becomes `failing`, and `sources.run_finished` is announced.
 */
export async function markConnectorRunFailed(
  db: Database,
  job: ConnectorRunJob,
  error: ConnectorRunError,
): Promise<void> {
  const ctx = systemContext(job.tenantId, []);
  await tenantScope(db, ctx, async (tx) => {
    const sources = new DataSourceRepository(tx, job.tenantId);
    const ingestion = new IngestionRepository(tx, job.tenantId);
    const source = await sources.byId(job.sourceId);
    if (!source) return;
    const run =
      (error.runId ? await ingestion.runById(error.runId) : null) ??
      (await ingestion.startRun(source.id, job.trigger, {}));
    const finishedAt = new Date();
    await ingestion.updateRun(run.id, {
      status: 'failed',
      finishedAt,
      error: error.message.slice(0, 2000),
    });
    await sources.setHealth(source.id, 'failing', finishedAt);
    await new PgOutboxAppender(tx).append(
      createEvent(ctx, 'sources.run_finished', {
        sourceId: source.id,
        runId: run.id,
        trigger: run.trigger,
        status: 'failed',
        health: 'failing',
        error: error.message.slice(0, 500),
      }),
    );
  });
}
