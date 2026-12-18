import { and, asc, eq } from 'drizzle-orm';
import { tenantModules } from '../schema/modules';
import type { TenantTransaction } from '../tenant-scope';

export interface TenantModuleRow {
  tenantId: string;
  moduleKey: string;
  enabled: boolean;
  version: string;
  settings: Record<string, unknown>;
  enabledBy: string | null;
  enabledAt: Date | null;
  disabledBy: string | null;
  disabledAt: Date | null;
  /** Set by the first enable, which seeded the module's drafts; later enables seed nothing. */
  seededAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

function toRow(r: typeof tenantModules.$inferSelect): TenantModuleRow {
  return {
    tenantId: r.tenantId,
    moduleKey: r.moduleKey,
    enabled: r.enabled,
    version: r.version,
    settings:
      r.settings !== null && typeof r.settings === 'object' && !Array.isArray(r.settings)
        ? (r.settings as Record<string, unknown>)
        : {},
    enabledBy: r.enabledBy,
    enabledAt: r.enabledAt,
    disabledBy: r.disabledBy,
    disabledAt: r.disabledAt,
    seededAt: r.seededAt,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/**
 * The tenant's module rows (migration 0012; Spec 06, R6.1), inside its transaction. Which module
 * may be enabled, what enabling seeds and who may do it is decided by the API's modules service.
 */
export class TenantModuleRepository {
  constructor(
    private readonly tx: TenantTransaction,
    private readonly tenantId: string,
  ) {}

  async list(): Promise<TenantModuleRow[]> {
    const rows = await this.tx.select().from(tenantModules).orderBy(asc(tenantModules.moduleKey));
    return rows.map(toRow);
  }

  /** The row locked for update, so two concurrent enables of one module serialise. */
  async byKeyForUpdate(moduleKey: string): Promise<TenantModuleRow | null> {
    const [row] = await this.tx
      .select()
      .from(tenantModules)
      .where(eq(tenantModules.moduleKey, moduleKey))
      .limit(1)
      .for('update');
    return row ? toRow(row) : null;
  }

  /** Inserts or switches the row on, recording who enabled which version. */
  async enable(input: {
    moduleKey: string;
    version: string;
    actorId: string | null;
  }): Promise<TenantModuleRow> {
    const now = new Date();
    const [row] = await this.tx
      .insert(tenantModules)
      .values({
        tenantId: this.tenantId,
        moduleKey: input.moduleKey,
        enabled: true,
        version: input.version,
        enabledBy: input.actorId,
        enabledAt: now,
      })
      .onConflictDoUpdate({
        target: [tenantModules.tenantId, tenantModules.moduleKey],
        set: {
          enabled: true,
          version: input.version,
          enabledBy: input.actorId,
          enabledAt: now,
          updatedAt: now,
        },
      })
      .returning();
    if (!row) throw new Error('upsert returned no row');
    return toRow(row);
  }

  async disable(moduleKey: string, actorId: string | null): Promise<TenantModuleRow | null> {
    const now = new Date();
    const [row] = await this.tx
      .update(tenantModules)
      .set({ enabled: false, disabledBy: actorId, disabledAt: now, updatedAt: now })
      .where(and(eq(tenantModules.tenantId, this.tenantId), eq(tenantModules.moduleKey, moduleKey)))
      .returning();
    return row ? toRow(row) : null;
  }

  async markSeeded(moduleKey: string): Promise<void> {
    const now = new Date();
    await this.tx
      .update(tenantModules)
      .set({ seededAt: now, updatedAt: now })
      .where(
        and(eq(tenantModules.tenantId, this.tenantId), eq(tenantModules.moduleKey, moduleKey)),
      );
  }
}
