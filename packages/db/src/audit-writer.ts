import type { AuditEntry, AuditWriter, TenantContext } from '@tessera/core';
import { toAuditRecord } from '@tessera/core';
import { auditLog } from './schema';
import type { TenantTransaction } from './tenant-scope';

/**
 * Writes audit rows inside the caller's tenant transaction, so a change and its audit row commit
 * or roll back together. Row-level security makes the row visible to that tenant only.
 */
export class PgAuditWriter implements AuditWriter {
  constructor(private readonly tx: TenantTransaction) {}

  async write(ctx: TenantContext, entry: AuditEntry): Promise<void> {
    const r = toAuditRecord(ctx, entry);
    await this.tx.insert(auditLog).values({
      tenantId: r.tenantId,
      actorType: r.actorType,
      actorId: r.actorId,
      action: r.action,
      targetType: r.targetType,
      targetId: r.targetId,
      before: r.before ?? null,
      after: r.after ?? null,
      correlationId: r.correlationId,
    });
  }
}
