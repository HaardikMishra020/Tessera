import { Inject, Injectable } from '@nestjs/common';
import {
  ConflictError,
  createEvent,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  type PermissionRegistry,
  type TenantContext,
} from '@tessera/core';
import type { ObjectStorage } from '@tessera/connector-sdk';
import {
  EntityTypeRepository,
  PgAuditWriter,
  PgOutboxAppender,
  PgRecordStore,
  ReviewItemRepository,
  tenantScope,
  type DatabaseHandle,
  type EntityTypeRow,
  type PendingReviewCount,
  type ReviewItemListRow,
  type ReviewItemRow,
  type ReviewStatus,
  type TenantTransaction,
} from '@tessera/db';
import { writeReviewedCandidate, type CandidateError, type Evidence } from '@tessera/parser-sdk';
import type { Field } from '@tessera/schemas';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service';
import { DATABASE } from '../database/database.module';
import { canonicalJson, QUERY_CACHE, type QueryCache } from '../semantic/query-cache';
import { OBJECT_STORAGE } from '../storage/storage.module';

export const REVIEW_PERMISSION = 'records.review';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const listQuery = z.object({
  status: z.enum(['pending', 'approved', 'rejected', 'all']).default('pending'),
  sourceId: z.string().regex(UUID, 'must be a uuid').optional(),
  entityType: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

const approveBody = z
  .object({
    /** The complete corrected values; omitted to approve the values as extracted. */
    values: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

const rejectBody = z
  .object({
    reason: z.string().trim().max(1000).optional(),
  })
  .strict();

/** The document an item was extracted from. `downloadPath` is relative to `/api/v1`. */
export interface ReviewDocumentView {
  rawRecordId: string;
  fileName: string | null;
  contentType: string | null;
  pageCount: number | null;
  downloadPath: string | null;
}

export interface ReviewItemView {
  id: string;
  status: ReviewStatus;
  reason: ReviewItemRow['reason'];
  reasonText: string;
  /** Field values as extracted, before normalisation (money `{amount, currency}`, references as text). */
  values: Record<string, unknown>;
  confidence: number;
  evidence: Evidence[];
  /** The first page the evidence cites; null without evidence. */
  page: number | null;
  errors: CandidateError[];
  source: { id: string; name: string; connectorType: string };
  entityType: { id: string; key: string; name: string };
  runId: string | null;
  parser: { id: string | null; version: number };
  candidateIndex: number;
  document: ReviewDocumentView;
  decidedBy: { id: string | null; email: string | null } | null;
  decidedAt: string | null;
  decisionReason: string | null;
  recordId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** One item with the target entity type's fields, for the correction form (T3.5). */
export interface ReviewItemDetail extends ReviewItemView {
  fields: Field[];
}

export interface ReviewItemPage {
  total: number;
  limit: number;
  offset: number;
  items: ReviewItemView[];
}

export interface ReviewApproval {
  item: ReviewItemView;
  record: {
    id: string;
    entityType: string;
    /** False when the values merged into an existing record with the same natural key. */
    created: boolean;
    confidence: number;
    corrected: boolean;
    data: Record<string, unknown>;
  };
}

export interface ReviewDocument {
  name: string;
  contentType: string;
  body: Uint8Array;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function documentView(item: ReviewItemListRow): ReviewDocumentView {
  const payload =
    item.document.payload !== null &&
    typeof item.document.payload === 'object' &&
    !Array.isArray(item.document.payload)
      ? (item.document.payload as Record<string, unknown>)
      : {};
  const pageCount = payload['pageCount'];
  const hasFile = str(payload['storageKey']) ?? item.document.storageKey;
  return {
    rawRecordId: item.rawRecordId,
    fileName: str(payload['fileName']) ?? item.document.externalId,
    contentType: str(payload['contentType']),
    pageCount: typeof pageCount === 'number' && Number.isInteger(pageCount) ? pageCount : null,
    downloadPath: hasFile ? `/review-items/${item.id}/document` : null,
  };
}

function view(item: ReviewItemListRow): ReviewItemView {
  return {
    id: item.id,
    status: item.status,
    reason: item.reason,
    reasonText: item.reasonText,
    values: item.values,
    confidence: item.confidence,
    evidence: item.evidence,
    page: item.page,
    errors: item.errors,
    source: item.source,
    entityType: item.entityType,
    runId: item.runId,
    parser: { id: item.parserId, version: item.parserVersion },
    candidateIndex: item.candidateIndex,
    document: documentView(item),
    decidedBy: item.decidedAt !== null ? { id: item.decidedBy, email: item.decidedByEmail } : null,
    decidedAt: item.decidedAt?.toISOString() ?? null,
    decisionReason: item.decisionReason,
    recordId: item.recordId,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  };
}

function invalid(error: z.ZodError, message: string): ValidationError {
  return new ValidationError(
    message,
    error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  );
}

/**
 * The review queue (Spec 03, R3.19 to R3.22): candidate records an AI parser held back, listed per
 * source and entity type, opened beside the document page their evidence cites, and approved
 * (possibly corrected) or rejected. Every route needs `records.review`, plus the entity type's read
 * permission when it has one; an AI actor never decides an item (ADR 0006). Approval writes through
 * the shared pipeline with lineage, an audit row and events in one transaction, then invalidates
 * the semantic result cache for the entity type.
 */
@Injectable()
export class ReviewService {
  private readonly registry: PermissionRegistry;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(QUERY_CACHE) private readonly cache: QueryCache,
    @Inject(AuthService) auth: AuthService,
  ) {
    this.registry = auth.registry;
  }

  async list(ctx: TenantContext, query: unknown): Promise<ReviewItemPage> {
    this.registry.require(ctx, REVIEW_PERMISSION);
    const parsed = listQuery.safeParse(query ?? {});
    if (!parsed.success) throw invalid(parsed.error, 'Invalid review queue filter');
    const q = parsed.data;
    return tenantScope(this.database.db, ctx, async (tx) => {
      const types = await this.readableTypes(tx, ctx);
      let entityTypeId: string | undefined;
      if (q.entityType !== undefined) {
        const type = types.find((t) => t.key === q.entityType);
        if (!type) return { total: 0, limit: q.limit, offset: q.offset, items: [] };
        entityTypeId = type.id;
      }
      const page = await new ReviewItemRepository(tx, ctx.tenantId).list(
        {
          ...(q.status !== 'all' ? { status: q.status } : {}),
          ...(q.sourceId ? { sourceId: q.sourceId } : {}),
          ...(entityTypeId ? { entityTypeId } : {}),
          entityTypeIds: types.map((t) => t.id),
        },
        { limit: q.limit, offset: q.offset },
      );
      return { total: page.total, limit: q.limit, offset: q.offset, items: page.items.map(view) };
    });
  }

  /** Pending items per source and entity type, for the admin console (R3.24). */
  async counts(ctx: TenantContext): Promise<{ total: number; counts: PendingReviewCount[] }> {
    this.registry.require(ctx, REVIEW_PERMISSION);
    return tenantScope(this.database.db, ctx, async (tx) => {
      const types = await this.readableTypes(tx, ctx);
      const counts = await new ReviewItemRepository(tx, ctx.tenantId).pendingCounts(
        types.map((t) => t.id),
      );
      return { total: counts.reduce((n, c) => n + c.pending, 0), counts };
    });
  }

  async get(ctx: TenantContext, id: string): Promise<ReviewItemDetail> {
    this.registry.require(ctx, REVIEW_PERMISSION);
    return tenantScope(this.database.db, ctx, async (tx) => {
      const { item, type } = await this.readable(tx, ctx, id);
      return { ...view(item), fields: type.definition.fields };
    });
  }

  /** The stored document the item was extracted from, for the side-by-side view (R3.20). */
  async document(ctx: TenantContext, id: string): Promise<ReviewDocument> {
    this.registry.require(ctx, REVIEW_PERMISSION);
    const found = await tenantScope(this.database.db, ctx, async (tx) => {
      const { item } = await this.readable(tx, ctx, id);
      const doc = documentView(item);
      const payload = item.document.payload as Record<string, unknown> | null;
      const key = str(payload?.['storageKey']) ?? item.document.storageKey;
      return key ? { key, doc } : null;
    });
    if (!found) throw new NotFoundError('Document of review item', id);
    const body = await this.storage.get(found.key);
    return {
      name: found.doc.fileName ?? 'document',
      contentType: found.doc.contentType ?? 'application/octet-stream',
      body,
    };
  }

  /**
   * Approve an item (R3.21): its values, or the reviewer's complete corrected values, pass the
   * shared pipeline and are written with confidence 1 when corrected and the extracted confidence
   * when not, with lineage to the raw record and parser. Invalid values leave the item pending and
   * answer 400 with one issue per field.
   */
  async approve(ctx: TenantContext, id: string, body: unknown): Promise<ReviewApproval> {
    this.authorise(ctx);
    const parsed = approveBody.safeParse(body ?? {});
    if (!parsed.success) throw invalid(parsed.error, 'Invalid approval');
    const outcome = await tenantScope(this.database.db, ctx, async (tx) => {
      const repo = new ReviewItemRepository(tx, ctx.tenantId);
      const { type } = await this.readable(tx, ctx, id);
      const item = await repo.lock(id);
      if (!item) throw new NotFoundError('Review item', id);
      if (item.status !== 'pending')
        throw new ConflictError(`Review item ${id} is already ${item.status}`, {
          status: item.status,
        });
      const submitted = parsed.data.values;
      const corrected =
        submitted !== undefined && canonicalJson(submitted) !== canonicalJson(item.values);
      const values = submitted ?? item.values;
      const confidence = corrected ? 1 : item.confidence;
      const written = await writeReviewedCandidate(
        {
          entityTypeId: item.entityTypeId,
          rawRecordId: item.rawRecordId,
          parserId: item.parserId,
          values,
          confidence,
        },
        new PgRecordStore(tx, ctx.tenantId),
      );
      if (!written.ok) return { ok: false as const, errors: written.errors };

      await repo.decide(id, {
        status: 'approved',
        decidedBy: ctx.actorId,
        recordId: written.recordId,
      });
      await new PgAuditWriter(tx).write(ctx, {
        action: 'review.approve',
        targetType: 'review_item',
        targetId: id,
        before: { status: 'pending', values: item.values, confidence: item.confidence },
        after: {
          status: 'approved',
          values,
          data: written.data,
          confidence,
          corrected,
          recordId: written.recordId,
          created: written.created,
        },
      });
      const outbox = new PgOutboxAppender(tx);
      await outbox.append(
        createEvent(ctx, 'records.written', {
          entityTypeId: item.entityTypeId,
          created: written.created ? 1 : 0,
          merged: written.created ? 0 : 1,
          reviewItemId: id,
        }),
      );
      await outbox.append(
        createEvent(ctx, 'review.item_resolved', {
          reviewItemId: id,
          status: 'approved',
          sourceId: item.sourceId,
          entityTypeId: item.entityTypeId,
          recordId: written.recordId,
          corrected,
        }),
      );
      const after = await repo.byId(id);
      if (!after) throw new NotFoundError('Review item', id);
      return {
        ok: true as const,
        approval: {
          item: view(after),
          record: {
            id: written.recordId,
            entityType: type.key,
            created: written.created,
            confidence,
            corrected,
            data: written.data,
          },
        },
      };
    });
    if (!outcome.ok)
      throw new ValidationError(
        'The values do not pass validation; the item stays pending',
        outcome.errors.map((e) => ({ path: e.field ?? '', message: e.message })),
      );
    // After the commit, as every write does (R3.22), so a concurrent query cannot cache the old rows.
    await this.cache.bump(ctx.tenantId, outcome.approval.item.entityType.id);
    return outcome.approval;
  }

  /** Reject an item with an optional reason; nothing is written to the record store. */
  async reject(ctx: TenantContext, id: string, body: unknown): Promise<ReviewItemView> {
    this.authorise(ctx);
    const parsed = rejectBody.safeParse(body ?? {});
    if (!parsed.success) throw invalid(parsed.error, 'Invalid rejection');
    const reason = parsed.data.reason ? parsed.data.reason : null;
    const rejected = await tenantScope(this.database.db, ctx, async (tx) => {
      const repo = new ReviewItemRepository(tx, ctx.tenantId);
      await this.readable(tx, ctx, id);
      const item = await repo.lock(id);
      if (!item) throw new NotFoundError('Review item', id);
      if (item.status !== 'pending')
        throw new ConflictError(`Review item ${id} is already ${item.status}`, {
          status: item.status,
        });
      await repo.decide(id, { status: 'rejected', decidedBy: ctx.actorId, reason });
      await new PgAuditWriter(tx).write(ctx, {
        action: 'review.reject',
        targetType: 'review_item',
        targetId: id,
        before: { status: 'pending', values: item.values, confidence: item.confidence },
        after: { status: 'rejected', reason },
      });
      await new PgOutboxAppender(tx).append(
        createEvent(ctx, 'review.item_resolved', {
          reviewItemId: id,
          status: 'rejected',
          sourceId: item.sourceId,
          entityTypeId: item.entityTypeId,
          recordId: null,
        }),
      );
      const after = await repo.byId(id);
      if (!after) throw new NotFoundError('Review item', id);
      return view(after);
    });
    // R3.22: approving or rejecting invalidates the entity type's cached results.
    await this.cache.bump(ctx.tenantId, rejected.entityType.id);
    return rejected;
  }

  /** `records.review`, and never an AI actor whatever permissions it carries (ADR 0006). */
  private authorise(ctx: TenantContext): void {
    if (ctx.actorType === 'ai')
      throw new ForbiddenError('Review items are never decided by AI', {
        permission: REVIEW_PERMISSION,
        tenantId: ctx.tenantId,
      });
    this.registry.require(ctx, REVIEW_PERMISSION);
  }

  /** Entity types whose records the caller may read (no read permission, or one it holds). */
  private async readableTypes(tx: TenantTransaction, ctx: TenantContext): Promise<EntityTypeRow[]> {
    const types = await new EntityTypeRepository(tx, ctx.tenantId).list(true);
    return types.filter((t) => {
      const p = t.definition.readPermission;
      return !p || (this.registry.isRegistered(p) && ctx.permissions.has(p));
    });
  }

  /** The item and its entity type, checked for the type's read permission. */
  private async readable(
    tx: TenantTransaction,
    ctx: TenantContext,
    id: string,
  ): Promise<{ item: ReviewItemListRow; type: EntityTypeRow }> {
    const item = UUID.test(id) ? await new ReviewItemRepository(tx, ctx.tenantId).byId(id) : null;
    if (!item) throw new NotFoundError('Review item', id);
    const type = await new EntityTypeRepository(tx, ctx.tenantId).byId(item.entityTypeId);
    if (!type) throw new NotFoundError('Entity type', item.entityTypeId);
    if (type.definition.readPermission) this.registry.require(ctx, type.definition.readPermission);
    return { item, type };
  }
}
