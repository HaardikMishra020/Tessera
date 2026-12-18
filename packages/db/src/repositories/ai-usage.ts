import { and, desc, eq, gte, lt, sql } from 'drizzle-orm';
import type { AiUsageEntry, AiUsageStore, TenantContext } from '@tessera/core';
import { aiUsage, tenants } from '../schema';
import { tenantScope, type TenantScopeRunner, type TenantTransaction } from '../tenant-scope';

export type AiUsageRow = Omit<typeof aiUsage.$inferSelect, 'costUsd'> & { costUsd: number | null };

/** The first instant of the UTC calendar month that contains `now`. */
export function monthStartUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/**
 * The `ai_usage` rows of one tenant (Spec 03, R3.5, R3.6), inside its transaction. Rows are
 * append-only: the application role has no UPDATE or DELETE on the table.
 */
export class AiUsageRepository {
  constructor(
    private readonly tx: TenantTransaction,
    private readonly tenantId: string,
  ) {}

  async insert(entry: AiUsageEntry): Promise<AiUsageRow> {
    const [row] = await this.tx
      .insert(aiUsage)
      .values({
        tenantId: this.tenantId,
        purpose: entry.purpose,
        provider: entry.provider,
        model: entry.model,
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens,
        cacheReadTokens: entry.cacheReadTokens,
        cacheWriteTokens: entry.cacheWriteTokens,
        costUsd: entry.costUsd === null ? null : entry.costUsd.toFixed(6),
        durationMs: Math.max(0, Math.round(entry.durationMs)),
        attempts: entry.attempts,
        outcome: entry.outcome,
        detail: entry.detail,
        runId: entry.runId,
      })
      .returning();
    if (!row) throw new Error('insert returned no row');
    return toRow(row);
  }

  /**
   * The newest row a call with this run id wrote. A configuration proposal passes its own id as
   * run id (Spec 06, R6.13), so this finds the usage row a generation request caused.
   */
  async byRunId(runId: string): Promise<AiUsageRow | null> {
    const [row] = await this.tx
      .select()
      .from(aiUsage)
      .where(eq(aiUsage.runId, runId))
      .orderBy(desc(aiUsage.createdAt))
      .limit(1);
    return row ? toRow(row) : null;
  }

  /** Rows created in `[from, to)`, newest first. */
  async list(range: { from: Date; to: Date }): Promise<AiUsageRow[]> {
    const rows = await this.tx
      .select()
      .from(aiUsage)
      .where(and(gte(aiUsage.createdAt, range.from), lt(aiUsage.createdAt, range.to)))
      .orderBy(desc(aiUsage.createdAt));
    return rows.map(toRow);
  }

  /** Every token processed since the start of the current UTC month (the R3.6 measure). */
  async monthToDateTokens(now: Date = new Date()): Promise<number> {
    const [row] = await this.tx
      .select({
        total: sql<string>`coalesce(sum(${aiUsage.inputTokens} + ${aiUsage.outputTokens} + ${aiUsage.cacheReadTokens} + ${aiUsage.cacheWriteTokens}), 0)`,
      })
      .from(aiUsage)
      .where(gte(aiUsage.createdAt, monthStartUtc(now)));
    return Number(row?.total ?? 0);
  }

  /**
   * The tenant setting `ai.monthlyTokenLimit` (nested `{ "ai": { "monthlyTokenLimit": n } }` or the
   * flat key `"ai.monthlyTokenLimit"`); null when unset or not a non-negative whole number.
   */
  async monthlyTokenLimit(): Promise<number | null> {
    const [row] = await this.tx
      .select({ settings: tenants.settings })
      .from(tenants)
      .where(eq(tenants.id, this.tenantId))
      .limit(1);
    const settings = (row?.settings ?? {}) as Record<string, unknown>;
    const nested = settings['ai'];
    const value =
      nested !== null && typeof nested === 'object' && !Array.isArray(nested)
        ? (nested as Record<string, unknown>)['monthlyTokenLimit']
        : settings['ai.monthlyTokenLimit'];
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
  }
}

function toRow(row: typeof aiUsage.$inferSelect): AiUsageRow {
  return { ...row, costUsd: row.costUsd === null ? null : Number(row.costUsd) };
}

/**
 * The gateway's `AiUsageStore` over Postgres. Each method opens its own tenant scope, so the
 * gateway never holds a transaction open while the model works.
 */
export class PgAiUsageStore implements AiUsageStore {
  constructor(private readonly db: TenantScopeRunner) {}

  monthToDate(ctx: TenantContext): Promise<{ usedTokens: number; tenantLimit: number | null }> {
    return tenantScope(this.db, ctx, async (tx) => {
      const repo = new AiUsageRepository(tx, ctx.tenantId);
      return {
        usedTokens: await repo.monthToDateTokens(),
        tenantLimit: await repo.monthlyTokenLimit(),
      };
    });
  }

  async record(ctx: TenantContext, entry: AiUsageEntry): Promise<void> {
    await tenantScope(this.db, ctx, (tx) => new AiUsageRepository(tx, ctx.tenantId).insert(entry));
  }
}
