import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { CandidateError, Evidence, HeldCandidate, HoldReason } from '@tessera/parser-sdk';
import { dataSources, entityTypes, rawRecords, reviewItems, users } from '../schema';
import type { TenantTransaction } from '../tenant-scope';

export type ReviewStatus = 'pending' | 'approved' | 'rejected';

export interface ReviewItemRow {
  id: string;
  tenantId: string;
  sourceId: string;
  runId: string | null;
  rawRecordId: string;
  entityTypeId: string;
  parserId: string | null;
  parserVersion: number;
  candidateIndex: number;
  values: Record<string, unknown>;
  confidence: number;
  evidence: Evidence[];
  page: number | null;
  reason: HoldReason;
  reasonText: string;
  errors: CandidateError[];
  status: ReviewStatus;
  decidedBy: string | null;
  decidedAt: Date | null;
  decisionReason: string | null;
  recordId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** A review item with the names a queue screen shows beside it. */
export interface ReviewItemListRow extends ReviewItemRow {
  source: { id: string; name: string; connectorType: string };
  entityType: { id: string; key: string; name: string };
  document: { externalId: string | null; payload: unknown; storageKey: string | null };
  decidedByEmail: string | null;
}

export interface ReviewItemFilter {
  status?: ReviewStatus;
  sourceId?: string;
  entityTypeId?: string;
  /** Only items of these entity types (the ones the reader may read); empty means none. */
  entityTypeIds?: readonly string[];
}

/** Pending items per source and entity type, for the admin console's counts (R3.24). */
export interface PendingReviewCount {
  sourceId: string;
  sourceName: string;
  entityTypeId: string;
  entityTypeKey: string;
  pending: number;
}

/** What the write step hands over for one held candidate. */
export interface ReviewItemQueueInput {
  sourceId: string;
  runId: string | null;
  held: HeldCandidate;
}

function asArray<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v as T[]) : [];
}

function toRow(r: typeof reviewItems.$inferSelect): ReviewItemRow {
  return {
    id: r.id,
    tenantId: r.tenantId,
    sourceId: r.sourceId,
    runId: r.runId,
    rawRecordId: r.rawRecordId,
    entityTypeId: r.entityTypeId,
    parserId: r.parserId,
    parserVersion: r.parserVersion,
    candidateIndex: r.candidateIndex,
    values:
      r.values !== null && typeof r.values === 'object' && !Array.isArray(r.values)
        ? (r.values as Record<string, unknown>)
        : {},
    confidence: r.confidence,
    evidence: asArray<Evidence>(r.evidence),
    page: r.page,
    reason: r.reason,
    reasonText: r.reasonText,
    errors: asArray<CandidateError>(r.errors),
    status: r.status,
    decidedBy: r.decidedBy,
    decidedAt: r.decidedAt,
    decisionReason: r.decisionReason,
    recordId: r.recordId,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/**
 * The review queue of one tenant (Spec 03, R3.19 to R3.21), inside its transaction. Items are
 * queued by the AI parser's write step and decided once; the application role cannot delete them.
 */
export class ReviewItemRepository {
  constructor(
    private readonly tx: TenantTransaction,
    private readonly tenantId: string,
  ) {}

  /**
   * Queue held candidates. A candidate already queued for the same raw record, parser, parser
   * version and index (a replay reusing the stored extraction) is skipped, whatever its status.
   * Returns the items created now.
   */
  async queue(inputs: readonly ReviewItemQueueInput[]): Promise<ReviewItemRow[]> {
    if (inputs.length === 0) return [];
    const rows = await this.tx
      .insert(reviewItems)
      .values(
        inputs.map(({ sourceId, runId, held }) => ({
          tenantId: this.tenantId,
          sourceId,
          runId,
          rawRecordId: held.rawRecordId,
          entityTypeId: held.entityTypeId,
          parserId: held.parserId,
          parserVersion: held.parserVersion,
          candidateIndex: held.index,
          values: held.values,
          confidence: held.confidence,
          evidence: held.evidence,
          page: held.page,
          reason: held.reason,
          reasonText: held.reasonText,
          errors: held.errors,
        })),
      )
      .onConflictDoNothing()
      .returning();
    return rows.map(toRow);
  }

  private where(filter: ReviewItemFilter): SQL | undefined {
    const parts: SQL[] = [];
    if (filter.status) parts.push(eq(reviewItems.status, filter.status));
    if (filter.sourceId) parts.push(eq(reviewItems.sourceId, filter.sourceId));
    if (filter.entityTypeId) parts.push(eq(reviewItems.entityTypeId, filter.entityTypeId));
    if (filter.entityTypeIds) {
      if (filter.entityTypeIds.length === 0) parts.push(sql`false`);
      else parts.push(inArray(reviewItems.entityTypeId, [...filter.entityTypeIds]));
    }
    return parts.length > 0 ? and(...parts) : undefined;
  }

  private selectWithNames() {
    return this.tx
      .select({
        item: reviewItems,
        sourceName: dataSources.name,
        connectorType: dataSources.connectorType,
        entityTypeKey: entityTypes.key,
        entityTypeName: entityTypes.name,
        externalId: rawRecords.externalId,
        payload: rawRecords.payload,
        storageKey: rawRecords.storageKey,
        decidedByEmail: users.email,
      })
      .from(reviewItems)
      .innerJoin(dataSources, eq(dataSources.id, reviewItems.sourceId))
      .innerJoin(entityTypes, eq(entityTypes.id, reviewItems.entityTypeId))
      .innerJoin(rawRecords, eq(rawRecords.id, reviewItems.rawRecordId))
      .leftJoin(users, eq(users.id, reviewItems.decidedBy));
  }

  /** Items matching the filter, newest first, with the total for paging. */
  async list(
    filter: ReviewItemFilter,
    page: { limit: number; offset: number },
  ): Promise<{ total: number; items: ReviewItemListRow[] }> {
    const where = this.where(filter);
    const [count] = await this.tx
      .select({ n: sql<number>`count(*)::int` })
      .from(reviewItems)
      .where(where);
    const rows = await this.selectWithNames()
      .where(where)
      .orderBy(desc(reviewItems.createdAt), reviewItems.rawRecordId, reviewItems.candidateIndex)
      .limit(page.limit)
      .offset(page.offset);
    return { total: count?.n ?? 0, items: rows.map(withNames) };
  }

  async byId(id: string): Promise<ReviewItemListRow | null> {
    const [row] = await this.selectWithNames().where(eq(reviewItems.id, id)).limit(1);
    return row ? withNames(row) : null;
  }

  /** The item, locked until the transaction ends, so two reviewers cannot decide it twice. */
  async lock(id: string): Promise<ReviewItemRow | null> {
    const [row] = await this.tx
      .select()
      .from(reviewItems)
      .where(eq(reviewItems.id, id))
      .limit(1)
      .for('update');
    return row ? toRow(row) : null;
  }

  /** Record the decision on a pending item; null when it is no longer pending. */
  async decide(
    id: string,
    decision:
      | { status: 'approved'; decidedBy: string | null; recordId: string }
      | { status: 'rejected'; decidedBy: string | null; reason: string | null },
  ): Promise<ReviewItemRow | null> {
    const now = new Date();
    const [row] = await this.tx
      .update(reviewItems)
      .set({
        status: decision.status,
        decidedBy: decision.decidedBy,
        decidedAt: now,
        updatedAt: now,
        ...(decision.status === 'approved'
          ? { recordId: decision.recordId }
          : { decisionReason: decision.reason }),
      })
      .where(and(eq(reviewItems.id, id), eq(reviewItems.status, 'pending')))
      .returning();
    return row ? toRow(row) : null;
  }

  /** Pending items per source and entity type (R3.24). */
  async pendingCounts(entityTypeIds?: readonly string[]): Promise<PendingReviewCount[]> {
    const rows = await this.tx
      .select({
        sourceId: reviewItems.sourceId,
        sourceName: dataSources.name,
        entityTypeId: reviewItems.entityTypeId,
        entityTypeKey: entityTypes.key,
        pending: sql<number>`count(*)::int`,
      })
      .from(reviewItems)
      .innerJoin(dataSources, eq(dataSources.id, reviewItems.sourceId))
      .innerJoin(entityTypes, eq(entityTypes.id, reviewItems.entityTypeId))
      .where(this.where({ status: 'pending', ...(entityTypeIds ? { entityTypeIds } : {}) }))
      .groupBy(reviewItems.sourceId, dataSources.name, reviewItems.entityTypeId, entityTypes.key)
      .orderBy(dataSources.name, entityTypes.key);
    return rows;
  }
}

function withNames(r: {
  item: typeof reviewItems.$inferSelect;
  sourceName: string;
  connectorType: string;
  entityTypeKey: string;
  entityTypeName: string;
  externalId: string | null;
  payload: unknown;
  storageKey: string | null;
  decidedByEmail: string | null;
}): ReviewItemListRow {
  return {
    ...toRow(r.item),
    source: { id: r.item.sourceId, name: r.sourceName, connectorType: r.connectorType },
    entityType: { id: r.item.entityTypeId, key: r.entityTypeKey, name: r.entityTypeName },
    document: { externalId: r.externalId, payload: r.payload, storageKey: r.storageKey },
    decidedByEmail: r.decidedByEmail,
  };
}
