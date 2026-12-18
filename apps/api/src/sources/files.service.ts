import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  createEvent,
  NotFoundError,
  ValidationError,
  type PermissionRegistry,
  type TenantContext,
} from '@tessera/core';
import type { ConnectorFileIntake, ConnectorRegistry, ObjectStorage } from '@tessera/connector-sdk';
import {
  DataSourceRepository,
  IngestionRepository,
  PgAuditWriter,
  PgOutboxAppender,
  tenantScope,
  type DatabaseHandle,
} from '@tessera/db';
import { AuthService } from '../auth/auth.service';
import { DATABASE } from '../database/database.module';
import { JOB_QUEUE, type JobQueue } from '../queue/job-queue';
import { OBJECT_STORAGE } from '../storage/storage.module';
import { CONNECTOR_REGISTRY } from './connectors.module';

/** Most files in one request. */
export const MAX_FILES_PER_UPLOAD = 20;
/**
 * The most bytes the host keeps in memory for one file. Connectors set their own, lower, limit
 * (`files.maxBytes`); a file between the two is read whole and refused by that limit, a file past
 * this one is only counted.
 */
export const FILE_RETAIN_BYTES = 64 * 1024 * 1024;

export interface IncomingUpload {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

/** What happened to one file of an upload (R3.11): every file gets an outcome. */
export type FileOutcome =
  | {
      fileName: string;
      status: 'accepted' | 'duplicate';
      size: number;
      contentHash: string;
      storageKey: string;
    }
  | { fileName: string; status: 'rejected'; size: number; reason: string };

export interface FileUploadResult {
  /** The `upload` run, or null when every file was refused and nothing was started. */
  runId: string | null;
  sourceId: string;
  files: FileOutcome[];
  accepted: number;
  duplicates: number;
  rejected: number;
  /** True when the source has a parser and a parse job was queued for the new raw records. */
  parsing: boolean;
  /** True when the source has no parser yet (R2.11). */
  awaitingParser: boolean;
}

/** One document a file source received (`GET /sources/:id/documents`), newest first. */
export interface SourceDocumentView {
  rawRecordId: string;
  runId: string;
  fileName: string | null;
  contentType: string | null;
  size: number | null;
  pageCount: number | null;
  /** Pages with a text layer; fewer than `pageCount` marks scanned pages. */
  pagesWithText: number | null;
  receivedAt: string;
}

/** Most documents the list returns. */
export const DOCUMENT_LIST_LIMIT = 200;

function numberOr(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function textOr(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

interface Inspected {
  fileName: string;
  size: number;
  bytes: Uint8Array;
  contentType: string;
  contentHash: string;
  summary: Record<string, unknown>;
}

const MB = 1024 * 1024;
const megabytes = (n: number): string => `${Math.round((n / MB) * 10) / 10} MB`;

function extensionOf(name: string, extensions: readonly string[]): string | null {
  const lower = name.toLowerCase();
  return extensions.find((ext) => lower.endsWith(ext)) ?? null;
}

/**
 * File uploads to a source whose connector accepts files (Spec 03, R3.9 to R3.12). Each file is
 * checked by the connector; each accepted file is stored in object storage under its content hash
 * and becomes one immutable raw record, so the same content never makes a second one (R2.4). The
 * upload is a run with trigger `upload`; parsing is queued exactly as for a CSV upload.
 */
@Injectable()
export class FilesService {
  private readonly permissions: PermissionRegistry;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(JOB_QUEUE) private readonly queue: JobQueue,
    @Inject(CONNECTOR_REGISTRY) private readonly connectors: ConnectorRegistry,
    @Inject(AuthService) auth: AuthService,
  ) {
    this.permissions = auth.registry;
  }

  async upload(
    ctx: TenantContext,
    sourceId: string,
    uploads: readonly IncomingUpload[],
  ): Promise<FileUploadResult> {
    this.permissions.require(ctx, 'sources.manage');
    const source = await tenantScope(this.database.db, ctx, (tx) =>
      new DataSourceRepository(tx, ctx.tenantId).byId(sourceId),
    );
    if (!source) throw new NotFoundError('Data source', sourceId);
    const intake = this.intakeOf(source.connectorType);
    if (uploads.length === 0)
      throw new ValidationError('At least one file is required', [
        { path: 'files', message: 'attach one or more files as multipart form data' },
      ]);

    const outcomes: (FileOutcome | Inspected)[] = [];
    for (const upload of uploads) outcomes.push(await this.inspect(intake, upload));
    const accepted = outcomes.filter((o): o is Inspected => !('status' in o));
    if (accepted.length === 0) {
      // Every file was refused: nothing to store, so no run is started.
      const files = outcomes.filter((o): o is FileOutcome => 'status' in o);
      return {
        runId: null,
        sourceId: source.id,
        files,
        accepted: 0,
        duplicates: 0,
        rejected: files.length,
        parsing: false,
        awaitingParser: false,
      };
    }

    const result = await tenantScope(this.database.db, ctx, async (tx) => {
      const current = await new DataSourceRepository(tx, ctx.tenantId).byId(source.id);
      if (!current) throw new NotFoundError('Data source', sourceId);

      const ingestion = new IngestionRepository(tx, ctx.tenantId);
      const run = await ingestion.startRun(source.id, 'upload', {
        requestedBy: ctx.actorId,
        files: uploads.length,
      });
      const files: FileOutcome[] = [];
      for (const item of outcomes) {
        if ('status' in item) {
          files.push(item);
          continue;
        }
        const ext = extensionOf(item.fileName, intake.extensions) ?? '';
        const storageKey = `tenants/${ctx.tenantId}/sources/${source.id}/files/${item.contentHash}${ext}`;
        const created = await ingestion.insertRawRecords(source.id, run.id, [
          {
            externalId: item.fileName,
            contentHash: item.contentHash,
            payload: {
              ...item.summary,
              fileName: item.fileName,
              contentType: item.contentType,
              size: item.size,
              contentHash: item.contentHash,
              storageKey,
            },
            storageKey,
          },
        ]);
        // Stored only when the raw record is new; a failed write rolls the record back with it.
        if (created > 0) await this.storage.put(storageKey, item.bytes, item.contentType);
        files.push({
          fileName: item.fileName,
          status: created > 0 ? 'accepted' : 'duplicate',
          size: item.size,
          contentHash: item.contentHash,
          storageKey,
        });
      }

      const newRawRecords = files.filter((f) => f.status === 'accepted').length;
      const duplicates = files.filter((f) => f.status === 'duplicate').length;
      const rejected = files.filter((f) => f.status === 'rejected').length;
      const parser = await ingestion.activeParserFor(source.id);
      const parsing = parser !== null && newRawRecords > 0;
      const finishedAt = new Date();
      await ingestion.updateRun(run.id, {
        fetched: newRawRecords,
        // With nothing to parse the run ends here; otherwise the parse job finishes it (R2.10).
        ...(parsing ? {} : { status: 'succeeded', finishedAt }),
        metadata: {
          requestedBy: ctx.actorId,
          files: files.map((f) => ({
            fileName: f.fileName,
            status: f.status,
            ...(f.status === 'rejected' ? { reason: f.reason } : { storageKey: f.storageKey }),
          })),
          newRawRecords,
          duplicates,
          rejectedFiles: rejected,
          awaitingParser: parser === null,
        },
      });
      if (!parsing)
        await new DataSourceRepository(tx, ctx.tenantId).setHealth(
          source.id,
          'healthy',
          finishedAt,
        );
      await new PgAuditWriter(tx).write(ctx, {
        action: 'sources.files_upload',
        targetType: 'connector_run',
        targetId: run.id,
        after: { sourceId: source.id, newRawRecords, duplicates, rejectedFiles: rejected },
      });
      await new PgOutboxAppender(tx).append(
        createEvent(ctx, 'sources.files_received', {
          sourceId: source.id,
          runId: run.id,
          trigger: 'upload',
          newRawRecords,
          duplicates,
          rejectedFiles: rejected,
          awaitingParser: parser === null,
        }),
      );
      return { runId: run.id, files, parsing, awaitingParser: parser === null };
    });

    // Enqueued after commit so the worker never sees a run that is not yet visible.
    if (result.parsing)
      await this.queue.enqueue(
        'upload.parse',
        { tenantId: ctx.tenantId, runId: result.runId },
        `upload.parse:${result.runId}`,
      );
    const count = (status: FileOutcome['status']): number =>
      result.files.filter((f) => f.status === status).length;
    return {
      runId: result.runId,
      sourceId: source.id,
      files: result.files,
      accepted: count('accepted'),
      duplicates: count('duplicate'),
      rejected: count('rejected'),
      parsing: result.parsing,
      awaitingParser: result.awaitingParser,
    };
  }

  /**
   * The documents a file source holds, newest first (at most DOCUMENT_LIST_LIMIT), so the parser
   * section can preview a chosen one (R3.17, R3.23). Only the stored summary is returned, never
   * the file.
   */
  async documents(ctx: TenantContext, sourceId: string): Promise<SourceDocumentView[]> {
    this.permissions.require(ctx, 'sources.manage');
    return tenantScope(this.database.db, ctx, async (tx) => {
      const source = await new DataSourceRepository(tx, ctx.tenantId).byId(sourceId);
      if (!source) throw new NotFoundError('Data source', sourceId);
      this.intakeOf(source.connectorType);
      const rows = await new IngestionRepository(tx, ctx.tenantId).rawRecordsOfSource(source.id);
      return rows
        .slice(-DOCUMENT_LIST_LIMIT)
        .reverse()
        .map((row) => {
          const payload =
            row.payload !== null && typeof row.payload === 'object' && !Array.isArray(row.payload)
              ? (row.payload as Record<string, unknown>)
              : {};
          return {
            rawRecordId: row.id,
            runId: row.runId,
            fileName: textOr(payload['fileName']) ?? row.externalId,
            contentType: textOr(payload['contentType']),
            size: numberOr(payload['size']),
            pageCount: numberOr(payload['pageCount']),
            pagesWithText: numberOr(payload['pagesWithText']),
            receivedAt: row.fetchedAt.toISOString(),
          };
        });
    });
  }

  private intakeOf(connectorType: string): ConnectorFileIntake {
    const intake = this.connectors.has(connectorType)
      ? this.connectors.get(connectorType).files
      : undefined;
    if (!intake)
      throw new ValidationError(`Sources of connector "${connectorType}" do not accept files`, [
        { path: 'sourceId', message: 'upload files to a source whose connector accepts them' },
      ]);
    return intake;
  }

  /** The connector's verdict on one file, or a refusal the host can give without reading it. */
  private async inspect(
    intake: ConnectorFileIntake,
    upload: IncomingUpload,
  ): Promise<FileOutcome | Inspected> {
    const fileName = upload.originalname;
    const reject = (reason: string): FileOutcome => ({
      fileName,
      status: 'rejected',
      size: upload.size,
      reason,
    });
    if (extensionOf(fileName, intake.extensions) === null)
      return reject(`Only ${intake.extensions.join(', ')} files are accepted.`);
    if (upload.size > intake.maxBytes)
      return reject(`The file is larger than the ${megabytes(intake.maxBytes)} limit.`);
    const bytes = new Uint8Array(upload.buffer);
    const verdict = await intake.inspect({ name: fileName, contentType: upload.mimetype, bytes });
    if (!verdict.ok) return reject(verdict.reason);
    return {
      fileName,
      size: upload.size,
      bytes,
      contentType: verdict.contentType,
      contentHash: createHash('sha256').update(bytes).digest('hex'),
      summary: verdict.summary,
    };
  }
}
