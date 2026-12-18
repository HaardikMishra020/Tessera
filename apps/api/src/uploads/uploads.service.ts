import { Inject, Injectable } from '@nestjs/common';
import {
  createEvent,
  NotFoundError,
  ValidationError,
  type PermissionRegistry,
  type TenantContext,
} from '@tessera/core';
import {
  fetchedRecord,
  parseTabular,
  tabularKindOf,
  type ObjectStorage,
} from '@tessera/connector-sdk';
import {
  EntityTypeRepository,
  IngestionRepository,
  PgAuditWriter,
  PgOutboxAppender,
  tenantScope,
  type ConnectorRunRow,
  type DatabaseHandle,
} from '@tessera/db';
import { AuthService } from '../auth/auth.service';
import { DATABASE } from '../database/database.module';
import { JOB_QUEUE, type JobQueue } from '../queue/job-queue';
import { OBJECT_STORAGE } from '../storage/storage.module';

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export interface UploadedFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

export interface UploadResult {
  runId: string;
  sourceId: string;
  columns: string[];
  rows: number;
  rawRecordsCreated: number;
  /** True when a parser exists for this source and `upload.parse` was enqueued. */
  parsing: boolean;
}

/**
 * CSV and XLSX upload (R1.21): the file goes to object storage, every row becomes an immutable raw
 * record keyed by its content hash, and a parse job is queued when the source has a parser.
 * Re-uploading the same file creates no new raw records.
 */
@Injectable()
export class UploadsService {
  private readonly registry: PermissionRegistry;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(JOB_QUEUE) private readonly queue: JobQueue,
    @Inject(AuthService) auth: AuthService,
  ) {
    this.registry = auth.registry;
  }

  async upload(
    ctx: TenantContext,
    entityTypeKey: string,
    file: UploadedFile,
  ): Promise<UploadResult> {
    this.registry.require(ctx, 'records.upload');
    if (file.size > MAX_UPLOAD_BYTES)
      throw new ValidationError('File too large', [
        { path: 'file', message: `max ${MAX_UPLOAD_BYTES} bytes` },
      ]);
    const kind = tabularKindOf(file.originalname, file.mimetype);
    if (!kind)
      throw new ValidationError('Unsupported file type', [
        { path: 'file', message: 'upload a .csv or .xlsx file' },
      ]);

    let table;
    try {
      table = await parseTabular(new Uint8Array(file.buffer), { kind });
    } catch (e) {
      throw new ValidationError('Could not read the file', [
        { path: 'file', message: e instanceof Error ? e.message : String(e) },
      ]);
    }
    if (table.columns.length === 0)
      throw new ValidationError('The file has no header row', [
        { path: 'file', message: 'first row must hold column names' },
      ]);

    const result = await tenantScope(this.database.db, ctx, async (tx) => {
      const type = await new EntityTypeRepository(tx, ctx.tenantId).byKey(entityTypeKey);
      if (!type) throw new NotFoundError('Entity type', entityTypeKey);
      const ingestion = new IngestionRepository(tx, ctx.tenantId);
      const source = await ingestion.uploadSourceFor(type.id, type.key);
      const run = await ingestion.startRun(source.id, 'upload', {
        filename: file.originalname,
        size: file.size,
        kind,
        columns: table.columns,
        rows: table.rows.length,
      });
      const storageKey = `tenants/${ctx.tenantId}/uploads/${run.id}/${encodeURIComponent(file.originalname)}`;
      await this.storage.put(
        storageKey,
        new Uint8Array(file.buffer),
        file.mimetype || 'application/octet-stream',
      );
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
      const parser = await ingestion.activeParserFor(source.id);
      await ingestion.updateRun(run.id, {
        fetched: created,
        ...(parser ? {} : { status: 'succeeded', finishedAt: new Date() }),
        metadata: { storageKey, duplicates: items.length - created, awaitingParser: !parser },
      });
      await new PgAuditWriter(tx).write(ctx, {
        action: 'uploads.create',
        targetType: 'connector_run',
        targetId: run.id,
        after: {
          filename: file.originalname,
          rows: table.rows.length,
          rawRecordsCreated: created,
          entityTypeId: type.id,
        },
      });
      await new PgOutboxAppender(tx).append(
        createEvent(ctx, 'uploads.received', {
          runId: run.id,
          sourceId: source.id,
          entityTypeId: type.id,
          rawRecordsCreated: created,
        }),
      );
      return {
        runId: run.id,
        sourceId: source.id,
        columns: table.columns,
        rows: table.rows.length,
        rawRecordsCreated: created,
        parsing: parser !== null,
      };
    });
    // Enqueued after commit so the worker never sees a run that is not yet visible.
    if (result.parsing)
      await this.queue.enqueue(
        'upload.parse',
        { tenantId: ctx.tenantId, runId: result.runId },
        `upload.parse:${result.runId}`,
      );
    return result;
  }

  async listRuns(
    ctx: TenantContext,
    entityTypeKey: string,
    limit: number,
  ): Promise<ConnectorRunRow[]> {
    this.registry.require(ctx, 'records.upload');
    return tenantScope(this.database.db, ctx, async (tx) => {
      const type = await new EntityTypeRepository(tx, ctx.tenantId).byKey(entityTypeKey);
      if (!type) throw new NotFoundError('Entity type', entityTypeKey);
      const ingestion = new IngestionRepository(tx, ctx.tenantId);
      const source = await ingestion.uploadSourceFor(type.id, type.key);
      return ingestion.listRuns(source.id, limit);
    });
  }

  async run(ctx: TenantContext, runId: string): Promise<ConnectorRunRow> {
    this.registry.require(ctx, 'records.upload');
    const row = await tenantScope(this.database.db, ctx, (tx) =>
      new IngestionRepository(tx, ctx.tenantId).runById(runId),
    );
    if (!row) throw new NotFoundError('Upload', runId);
    return row;
  }
}
