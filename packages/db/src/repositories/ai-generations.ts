import { and, desc, eq, inArray, type SQL } from 'drizzle-orm';
import { aiGenerations } from '../schema/ai';
import type { TenantTransaction } from '../tenant-scope';

export type AiGenerationRow = typeof aiGenerations.$inferSelect;
export type AiGenerationKind = AiGenerationRow['kind'];
export type AiGenerationStatus = AiGenerationRow['status'];

export interface AiGenerationInsert {
  /** Chosen by the caller before the model call, so the gateway's usage row can carry it as run id. */
  id: string;
  kind: AiGenerationKind;
  purpose: AiGenerationRow['purpose'];
  instruction: string;
  sourceId: string | null;
  entityType: string | null;
  contextSummary: unknown;
  output: unknown;
  validation: unknown;
  status: AiGenerationStatus;
  errorCode: string | null;
  provider: AiGenerationRow['provider'];
  model: string | null;
  attempts: number;
  usageId: string | null;
  requestedBy: string | null;
  requesterType: AiGenerationRow['requesterType'];
}

/** What the approval queue may change on a proposal (T6.5). */
export interface AiGenerationPatch {
  status?: AiGenerationStatus;
  output?: unknown;
  validation?: unknown;
  reviewedBy?: string | null;
  reviewedAt?: Date | null;
  reason?: string | null;
  createdObjects?: unknown;
}

/**
 * Configuration proposals of one tenant (migration 0013; Spec 06, R6.13), inside its transaction.
 * Rows are never deleted: approved and rejected proposals stay readable for audit (R6.17).
 */
export class AiGenerationRepository {
  constructor(
    private readonly tx: TenantTransaction,
    private readonly tenantId: string,
  ) {}

  async insert(input: AiGenerationInsert): Promise<AiGenerationRow> {
    const [row] = await this.tx
      .insert(aiGenerations)
      .values({
        id: input.id,
        tenantId: this.tenantId,
        kind: input.kind,
        purpose: input.purpose,
        instruction: input.instruction,
        sourceId: input.sourceId,
        entityType: input.entityType,
        contextSummary: input.contextSummary,
        output: input.output ?? null,
        validation: input.validation,
        status: input.status,
        errorCode: input.errorCode,
        provider: input.provider,
        model: input.model,
        attempts: input.attempts,
        usageId: input.usageId,
        requestedBy: input.requestedBy,
        requesterType: input.requesterType,
      })
      .returning();
    if (!row) throw new Error('insert returned no row');
    return row;
  }

  async byId(id: string): Promise<AiGenerationRow | null> {
    const [row] = await this.tx
      .select()
      .from(aiGenerations)
      .where(eq(aiGenerations.id, id))
      .limit(1);
    return row ?? null;
  }

  /** Newest first, optionally one status or kind. */
  async list(
    filter: { status?: AiGenerationStatus; kind?: AiGenerationKind; limit?: number } = {},
  ): Promise<AiGenerationRow[]> {
    const conditions: SQL[] = [];
    if (filter.status) conditions.push(eq(aiGenerations.status, filter.status));
    if (filter.kind) conditions.push(eq(aiGenerations.kind, filter.kind));
    return this.tx
      .select()
      .from(aiGenerations)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(aiGenerations.createdAt))
      .limit(filter.limit ?? 100);
  }

  /**
   * The proposal, locked until the transaction ends: the approval queue reads it this way so two
   * reviewers acting at once see each other's decision instead of both applying theirs (T6.5).
   */
  async byIdForUpdate(id: string): Promise<AiGenerationRow | null> {
    const [row] = await this.tx
      .select()
      .from(aiGenerations)
      .where(eq(aiGenerations.id, id))
      .limit(1)
      .for('update');
    return row ?? null;
  }

  /**
   * Applies the patch; with `fromStatuses`, only while the proposal still has one of them, so a
   * stale review changes nothing and returns null.
   */
  async update(
    id: string,
    patch: AiGenerationPatch,
    fromStatuses?: readonly AiGenerationStatus[],
  ): Promise<AiGenerationRow | null> {
    const conditions: SQL[] = [eq(aiGenerations.tenantId, this.tenantId), eq(aiGenerations.id, id)];
    if (fromStatuses) conditions.push(inArray(aiGenerations.status, [...fromStatuses]));
    const [row] = await this.tx
      .update(aiGenerations)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(...conditions))
      .returning();
    return row ?? null;
  }
}
