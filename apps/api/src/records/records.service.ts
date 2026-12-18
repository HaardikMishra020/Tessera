import { Inject, Injectable } from '@nestjs/common';
import {
  createEvent,
  NotFoundError,
  ValidationError,
  type PermissionRegistry,
  type TenantContext,
} from '@tessera/core';
import {
  EntityTypeRepository,
  PgAuditWriter,
  PgOutboxAppender,
  PgRecordStore,
  tenantScope,
  type DatabaseHandle,
} from '@tessera/db';
import { writeCandidates, type CandidateRecord, type WriteReport } from '@tessera/parser-sdk';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service';
import { DATABASE } from '../database/database.module';
import { QUERY_CACHE, type QueryCache } from '../semantic/query-cache';

const candidatesBody = z.object({
  records: z.array(z.record(z.string(), z.unknown())).min(1).max(5000),
  confidence: z.number().min(0).max(1).default(1),
});

export interface RecordPage {
  total: number;
  items: {
    id: string;
    data: Record<string, unknown>;
    confidence: number;
    validFrom: string | null;
    updatedAt: string;
  }[];
}

/**
 * Typed records of an entity type (R1.18 to R1.20). Direct writes exist for the API connector and
 * for tests; uploads and parsers reach the same `writeCandidates` pipeline through the worker.
 */
@Injectable()
export class RecordsService {
  private readonly registry: PermissionRegistry;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(AuthService) auth: AuthService,
    @Inject(QUERY_CACHE) private readonly cache: QueryCache,
  ) {
    this.registry = auth.registry;
  }

  async list(
    ctx: TenantContext,
    entityTypeKey: string,
    limit: number,
    offset: number,
  ): Promise<RecordPage> {
    this.registry.require(ctx, 'semantic.query');
    return tenantScope(this.database.db, ctx, async (tx) => {
      const type = await new EntityTypeRepository(tx, ctx.tenantId).byKey(entityTypeKey);
      if (!type) throw new NotFoundError('Entity type', entityTypeKey);
      if (type.definition.readPermission)
        this.registry.require(ctx, type.definition.readPermission);
      const store = new PgRecordStore(tx, ctx.tenantId);
      const [total, rows] = await Promise.all([
        store.count(type.id),
        store.list(type.id, limit, offset),
      ]);
      return {
        total,
        items: rows.map((r) => ({
          id: r.id,
          data: r.data,
          confidence: r.confidence,
          validFrom: r.validFrom?.toISOString() ?? null,
          updatedAt: r.updatedAt.toISOString(),
        })),
      };
    });
  }

  async listRejected(ctx: TenantContext, entityTypeKey: string, limit: number): Promise<unknown[]> {
    this.registry.require(ctx, 'sources.manage');
    return tenantScope(this.database.db, ctx, async (tx) => {
      const type = await new EntityTypeRepository(tx, ctx.tenantId).byKey(entityTypeKey);
      if (!type) throw new NotFoundError('Entity type', entityTypeKey);
      return new PgRecordStore(tx, ctx.tenantId).listRejected(type.id, limit);
    });
  }

  /** Write candidate records directly (no raw record, no parser). */
  async write(
    ctx: TenantContext,
    entityTypeKey: string,
    body: unknown,
  ): Promise<Omit<WriteReport, 'rejections'> & { rejections: WriteReport['rejections'] }> {
    this.registry.require(ctx, 'records.upload');
    const parsed = candidatesBody.safeParse(body);
    if (!parsed.success) {
      throw new ValidationError(
        'Invalid body',
        parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    }
    const { type, report } = await tenantScope(this.database.db, ctx, async (tx) => {
      const type = await new EntityTypeRepository(tx, ctx.tenantId).byKey(entityTypeKey);
      if (!type) throw new NotFoundError('Entity type', entityTypeKey);
      const candidates: CandidateRecord[] = parsed.data.records.map((data) => ({
        entityTypeId: type.id,
        data,
        confidence: parsed.data.confidence,
        rawRecordId: null,
      }));
      const report = await writeCandidates(candidates, new PgRecordStore(tx, ctx.tenantId));
      await new PgAuditWriter(tx).write(ctx, {
        action: 'records.write',
        targetType: 'entity_type',
        targetId: type.id,
        after: { created: report.created, merged: report.merged, rejected: report.rejected },
      });
      if (report.created + report.merged > 0) {
        await new PgOutboxAppender(tx).append(
          createEvent(ctx, 'records.written', {
            entityTypeId: type.id,
            created: report.created,
            merged: report.merged,
          }),
        );
      }
      return { type, report };
    });
    // After the commit, so a concurrent query cannot cache rows the transaction later rolls back.
    if (report.created + report.merged > 0) await this.cache.bump(ctx.tenantId, type.id);
    return report;
  }
}
