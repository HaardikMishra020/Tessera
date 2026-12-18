import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  canonicalJson,
  type ConnectorFileIntake,
  type ConnectorRegistry,
  type ObjectStorage,
} from '@tessera/connector-sdk';
import { createEvent, type TenantContext } from '@tessera/core';
import { aiParserSchema, MANUAL_SCHEDULE, type AiParser } from '@tessera/schemas';
import { PgAuditWriter } from '../audit-writer';
import type { Database } from '../client';
import { PgOutboxAppender } from '../outbox-store';
import type { EntityTypeRow } from '../repositories/entity-types';
import { IngestionRepository, type DataSourceRow } from '../repositories/ingestion';
import { ReviewItemRepository } from '../repositories/review-items';
import { DataSourceRepository } from '../repositories/sources';
import { tenantScope, type TenantTransaction } from '../tenant-scope';

/**
 * The demo tenant's PDF source (Spec 03, R3.26): a `pdf` source with the AI parser of
 * `fixtures/demo/pdf/ai-parser.json` on `transaction`, holding the three demo statements. Data and
 * the seed's equivalent of `POST /sources`, `PUT /sources/:id/parser` and `POST /sources/:id/files`
 * (`apps/api/src/sources/files.service.ts`): the same repositories, audit rows and events, the
 * files checked by the connector's own `files.inspect` and stored under their content hash.
 */
export const DEMO_DOCUMENTS = {
  sourceName: 'Statements',
  connector: 'pdf',
  description: 'Account statements as PDF files; an AI parser reads their movements tables.',
  /** Under the fixtures directory. */
  dir: ['demo', 'pdf'],
  parserFile: 'ai-parser.json',
  /** Upload order: the one-page statement, the two-page one, the scanned one. */
  files: ['statement-2026-11.pdf', 'statement-2026-10.pdf', 'statement-2026-09-scanned.pdf'],
  /**
   * The demo raises the fixture parser's 0.8 to 0.95 so the scanned statement's rows (0.9 with
   * the recorded fake output, ST-904 at 0.55) wait for review: the queue is never empty and the
   * gate has items to approve, correct and reject. The instruction, which the recorded outputs
   * key on, is unchanged.
   */
  confidenceThreshold: 0.95,
} as const;

export type DemoDocumentsSkip =
  /** Every file was already held and its upload run had succeeded. */
  | 'already_parsed'
  /** The `pdf` connector module is not in `TESSERA_MODULES`. */
  | 'connector_missing'
  /** The configured AI provider cannot run (for example its key is missing). */
  | 'ai_unavailable'
  /** The parse ran and failed; the run is marked failed with the error. */
  | 'parse_failed';

export interface DemoDocumentsParse {
  rawRecords: number;
  created: number;
  merged: number;
  rejected: number;
  queued: number;
}

export interface DemoDocumentsOutcome {
  /** Null only when the connector is missing and nothing was created. */
  sourceId: string | null;
  name: string;
  /** False when the source already existed. */
  created: boolean;
  /** Files stored as new raw records by this run of the seed (0 on a rerun). */
  uploaded: number;
  /** The upload run parsed (or attempted) by this run of the seed, if any. */
  runId: string | null;
  parse: DemoDocumentsParse | null;
  notParsedBecause?: DemoDocumentsSkip;
  /** Why, in words, when the documents were not parsed. */
  message?: string;
  /** Review items of the source still pending after the seed. */
  pendingReview: number;
}

export interface DemoDocumentsOptions {
  fixturesDir: string;
  storage: ObjectStorage;
  connectors: ConnectorRegistry;
}

/** What the transactional step leaves for the parse, which runs outside it as the worker's does. */
export interface PreparedDemoDocuments {
  outcome: DemoDocumentsOutcome;
  /** The upload run to parse now; null when there is nothing to parse. */
  runToParse: string | null;
}

/** The demo AI parser: the fixture's definition with the demo threshold. */
export async function demoAiParser(fixturesDir: string): Promise<AiParser> {
  const text = await readFile(
    join(fixturesDir, ...DEMO_DOCUMENTS.dir, DEMO_DOCUMENTS.parserFile),
    'utf8',
  );
  const parsed: unknown = JSON.parse(text);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error(`${DEMO_DOCUMENTS.parserFile} must hold an AI parser definition`);
  return aiParserSchema.parse({
    ...parsed,
    confidenceThreshold: DEMO_DOCUMENTS.confidenceThreshold,
  });
}

function same(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

/**
 * Creates the PDF source and its AI parser when missing (or brings the parser back to the demo
 * definition), and uploads the demo statements the source does not hold yet. Returns the run the
 * caller parses: the new upload run, or an earlier upload run that never succeeded (a seed run
 * without credentials leaves one failed, and the next seed retries it).
 */
export async function prepareDemoDocuments(
  tx: TenantTransaction,
  ctx: TenantContext,
  types: ReadonlyMap<string, EntityTypeRow>,
  options: DemoDocumentsOptions,
  log: (line: string) => void,
): Promise<PreparedDemoDocuments> {
  const name = DEMO_DOCUMENTS.sourceName;
  const intake = options.connectors.has(DEMO_DOCUMENTS.connector)
    ? options.connectors.get(DEMO_DOCUMENTS.connector).files
    : undefined;
  if (!intake) {
    const message = `connector "${DEMO_DOCUMENTS.connector}" is not registered; add @tessera/connector-pdf to TESSERA_MODULES to seed the PDF source`;
    log(`documents ${name}: skipped, ${message}`);
    return {
      outcome: {
        sourceId: null,
        name,
        created: false,
        uploaded: 0,
        runId: null,
        parse: null,
        notParsedBecause: 'connector_missing',
        message,
        pendingReview: 0,
      },
      runToParse: null,
    };
  }

  const parser = await demoAiParser(options.fixturesDir);
  const type = types.get(parser.entityType);
  if (!type) throw new Error(`seedDemo: entity type ${parser.entityType} missing`);

  const { row: source, created } = await ensurePdfSource(tx, ctx, options.connectors, log);
  await ensureAiParser(tx, ctx, type, source.id, parser, log);

  const ingestion = new IngestionRepository(tx, ctx.tenantId);
  const held = new Set((await ingestion.rawRecordsOfSource(source.id)).map((r) => r.contentHash));
  const files: { name: string; bytes: Uint8Array; contentHash: string }[] = [];
  for (const file of DEMO_DOCUMENTS.files) {
    const bytes = new Uint8Array(
      await readFile(join(options.fixturesDir, ...DEMO_DOCUMENTS.dir, file)),
    );
    const contentHash = createHash('sha256').update(bytes).digest('hex');
    if (!held.has(contentHash)) files.push({ name: file, bytes, contentHash });
  }

  const base = { sourceId: source.id, name, created, parse: null, pendingReview: 0 };
  if (files.length > 0) {
    const { runId, uploaded } = await uploadFiles(tx, ctx, source, intake, files, options, log);
    return { outcome: { ...base, uploaded, runId }, runToParse: uploaded > 0 ? runId : null };
  }
  const runs = await ingestion.listRuns(source.id, 100);
  const unfinished = runs.find((r) => r.trigger === 'upload' && r.status !== 'succeeded');
  if (unfinished) {
    log(`documents ${name}: upload run ${unfinished.id} is ${unfinished.status}; parsing it again`);
    return { outcome: { ...base, uploaded: 0, runId: unfinished.id }, runToParse: unfinished.id };
  }
  log(`documents ${name}: every statement already held and parsed, skipped`);
  return {
    outcome: { ...base, uploaded: 0, runId: null, notParsedBecause: 'already_parsed' },
    runToParse: null,
  };
}

/** The PDF source by name and connector, or created as `POST /sources` creates it. */
async function ensurePdfSource(
  tx: TenantTransaction,
  ctx: TenantContext,
  connectors: ConnectorRegistry,
  log: (line: string) => void,
): Promise<{ row: DataSourceRow; created: boolean }> {
  const repo = new DataSourceRepository(tx, ctx.tenantId);
  const existing = (await repo.list()).find(
    (s) => s.name === DEMO_DOCUMENTS.sourceName && s.connectorType === DEMO_DOCUMENTS.connector,
  );
  if (existing) return { row: existing, created: false };
  const def = connectors.get(DEMO_DOCUMENTS.connector);
  const config = def.configSchema.parse({ description: DEMO_DOCUMENTS.description });
  const row = await repo.insert({
    connectorType: def.key,
    name: DEMO_DOCUMENTS.sourceName,
    stream: 'default',
    config,
    schedule: MANUAL_SCHEDULE,
  });
  await new PgAuditWriter(tx).write(ctx, {
    action: 'sources.create',
    targetType: 'data_source',
    targetId: row.id,
    after: {
      name: row.name,
      connector: row.connectorType,
      stream: row.stream,
      config,
      schedule: MANUAL_SCHEDULE,
      status: row.status,
    },
  });
  await new PgOutboxAppender(tx).append(
    createEvent(ctx, 'sources.changed', {
      sourceId: row.id,
      connector: row.connectorType,
      change: 'created',
      schedule: MANUAL_SCHEDULE,
      status: row.status,
    }),
  );
  log(`source ${row.name} (${def.key}) created`);
  return { row, created: true };
}

/** The source's AI parser, saved as `PUT /sources/:id/parser` saves it. */
async function ensureAiParser(
  tx: TenantTransaction,
  ctx: TenantContext,
  type: EntityTypeRow,
  sourceId: string,
  definition: AiParser,
  log: (line: string) => void,
): Promise<void> {
  const ingestion = new IngestionRepository(tx, ctx.tenantId);
  const current = await ingestion.activeParserFor(sourceId);
  if (current && current.kind === 'ai' && same(current.definition, definition)) return;
  if (current && current.kind !== 'ai')
    throw new Error(
      `seedDemo: source ${DEMO_DOCUMENTS.sourceName} has a ${current.kind} parser; delete the source so the seed recreates it`,
    );
  const row = current
    ? await ingestion.updateParser(current.id, current.version, definition)
    : await ingestion.insertParser({ kind: 'ai', entityTypeId: type.id, sourceId, definition });
  if (!row)
    throw new Error(`seedDemo: parser of ${DEMO_DOCUMENTS.sourceName} changed concurrently`);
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
      sourceId,
      entityTypeId: type.id,
      version: row.version,
    }),
  );
  log(`AI parser for ${DEMO_DOCUMENTS.sourceName} ${current ? 'updated' : 'created'}`);
}

/**
 * One upload run with a raw record per accepted file, as `FilesService.upload` writes it: the
 * connector inspects each file, the file is stored under its content hash, the run is left
 * running for the parse, and the upload is audited and announced.
 */
async function uploadFiles(
  tx: TenantTransaction,
  ctx: TenantContext,
  source: DataSourceRow,
  intake: ConnectorFileIntake,
  files: readonly { name: string; bytes: Uint8Array; contentHash: string }[],
  options: DemoDocumentsOptions,
  log: (line: string) => void,
): Promise<{ runId: string; uploaded: number }> {
  const ingestion = new IngestionRepository(tx, ctx.tenantId);
  const run = await ingestion.startRun(source.id, 'upload', {
    requestedBy: ctx.actorId,
    files: files.length,
  });
  const outcomes: Record<string, unknown>[] = [];
  let uploaded = 0;
  for (const file of files) {
    const verdict = await intake.inspect({
      name: file.name,
      contentType: 'application/pdf',
      bytes: file.bytes,
    });
    if (!verdict.ok) {
      log(`documents ${source.name}: ${file.name} refused by the connector: ${verdict.reason}`);
      outcomes.push({ fileName: file.name, status: 'rejected', reason: verdict.reason });
      continue;
    }
    const storageKey = `tenants/${ctx.tenantId}/sources/${source.id}/files/${file.contentHash}.pdf`;
    const created = await ingestion.insertRawRecords(source.id, run.id, [
      {
        externalId: file.name,
        contentHash: file.contentHash,
        payload: {
          ...verdict.summary,
          fileName: file.name,
          contentType: verdict.contentType,
          size: file.bytes.byteLength,
          contentHash: file.contentHash,
          storageKey,
        },
        storageKey,
      },
    ]);
    if (created > 0) await options.storage.put(storageKey, file.bytes, verdict.contentType);
    uploaded += created;
    outcomes.push({
      fileName: file.name,
      status: created > 0 ? 'accepted' : 'duplicate',
      storageKey,
    });
  }
  const duplicates = outcomes.filter((o) => o['status'] === 'duplicate').length;
  const rejected = outcomes.filter((o) => o['status'] === 'rejected').length;
  const finishedAt = new Date();
  await ingestion.updateRun(run.id, {
    fetched: uploaded,
    ...(uploaded > 0 ? {} : { status: 'succeeded', finishedAt }),
    metadata: {
      requestedBy: ctx.actorId,
      files: outcomes,
      newRawRecords: uploaded,
      duplicates,
      rejectedFiles: rejected,
      awaitingParser: false,
    },
  });
  await new PgAuditWriter(tx).write(ctx, {
    action: 'sources.files_upload',
    targetType: 'connector_run',
    targetId: run.id,
    after: { sourceId: source.id, newRawRecords: uploaded, duplicates, rejectedFiles: rejected },
  });
  await new PgOutboxAppender(tx).append(
    createEvent(ctx, 'sources.files_received', {
      sourceId: source.id,
      runId: run.id,
      trigger: 'upload',
      newRawRecords: uploaded,
      duplicates,
      rejectedFiles: rejected,
      awaitingParser: false,
    }),
  );
  log(`documents ${source.name}: ${uploaded} of ${files.length} statements stored (run ${run.id})`);
  return { runId: run.id, uploaded };
}

/**
 * Records a parse that did not happen or failed on its run, outside the failed transaction, as the
 * worker's `markRunFailed` does: the run is `failed` with the reason and the source `failing`.
 */
export async function markDemoDocumentsRunFailed(
  app: Database,
  ctx: TenantContext,
  sourceId: string,
  runId: string,
  message: string,
): Promise<void> {
  await tenantScope(app, ctx, async (tx) => {
    const finishedAt = new Date();
    await new IngestionRepository(tx, ctx.tenantId).updateRun(runId, {
      status: 'failed',
      finishedAt,
      error: message.slice(0, 2000),
    });
    await new DataSourceRepository(tx, ctx.tenantId).setHealth(sourceId, 'failing', finishedAt);
  });
}

/** Pending review items of the source (R3.24). */
export async function pendingReviewOf(
  app: Database,
  ctx: TenantContext,
  sourceId: string,
): Promise<number> {
  return tenantScope(app, ctx, async (tx) =>
    (await new ReviewItemRepository(tx, ctx.tenantId).pendingCounts())
      .filter((c) => c.sourceId === sourceId)
      .reduce((sum, c) => sum + c.pending, 0),
  );
}
