import type { TenantContext } from './tenant-context';

export interface AuditEntry {
  /** Dotted verb, for example config.publish, users.invite, sources.credentials_update. */
  action: string;
  targetType: string;
  targetId?: string | null;
  before?: unknown;
  after?: unknown;
}

export interface AuditRecord extends AuditEntry {
  tenantId: string;
  actorType: TenantContext['actorType'];
  actorId: string | null;
  correlationId: string;
}

/**
 * Writes append-only audit rows. The Postgres implementation lives in @tessera/db and writes inside
 * the caller's tenant transaction, so an audit row never exists without its change and vice versa.
 */
export interface AuditWriter {
  write(ctx: TenantContext, entry: AuditEntry): Promise<void>;
}

export function toAuditRecord(ctx: TenantContext, entry: AuditEntry): AuditRecord {
  return {
    ...entry,
    targetId: entry.targetId ?? null,
    tenantId: ctx.tenantId,
    actorType: ctx.actorType,
    actorId: ctx.actorId,
    correlationId: ctx.correlationId,
  };
}

/** For unit tests and dry runs. */
export class InMemoryAuditWriter implements AuditWriter {
  readonly records: AuditRecord[] = [];
  async write(ctx: TenantContext, entry: AuditEntry): Promise<void> {
    this.records.push(toAuditRecord(ctx, entry));
  }
}
