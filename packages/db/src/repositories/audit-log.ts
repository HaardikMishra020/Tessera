import { desc } from 'drizzle-orm';
import { auditLog } from '../schema';
import type { TenantTransaction } from '../tenant-scope';

/** One audit row as the API serves it; the bigint id travels as a string. */
export interface AuditLogRow {
  id: string;
  actorType: 'user' | 'platform_admin' | 'system' | 'ai';
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  before: unknown;
  after: unknown;
  correlationId: string | null;
  at: Date;
}

/**
 * Read side of the append-only audit log (R1.36: the admin console shows it). Writes go through
 * PgAuditWriter only. Row-level security limits every read to the transaction's tenant.
 */
export class AuditLogRepository {
  constructor(private readonly tx: TenantTransaction) {}

  /** Newest first. */
  async list(limit: number, offset: number): Promise<AuditLogRow[]> {
    const rows = await this.tx
      .select()
      .from(auditLog)
      .orderBy(desc(auditLog.at), desc(auditLog.id))
      .limit(limit)
      .offset(offset);
    return rows.map((r) => ({
      id: r.id.toString(),
      actorType: r.actorType,
      actorId: r.actorId,
      action: r.action,
      targetType: r.targetType,
      targetId: r.targetId,
      before: r.before,
      after: r.after,
      correlationId: r.correlationId,
      at: r.at,
    }));
  }
}
