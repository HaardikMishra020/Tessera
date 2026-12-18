import { and, eq } from 'drizzle-orm';
import { entityTypeSchema, type EntityType } from '@tessera/schemas';
import { entityTypes } from '../schema';
import type { TenantTransaction } from '../tenant-scope';

export interface EntityTypeRow {
  id: string;
  tenantId: string;
  key: string;
  definition: EntityType;
  version: number;
  status: 'active' | 'archived';
  createdAt: Date;
  updatedAt: Date;
}

function toRow(r: typeof entityTypes.$inferSelect): EntityTypeRow {
  return {
    id: r.id,
    tenantId: r.tenantId,
    key: r.key,
    // Stored definitions were validated on write; parse again so a hand-edited row cannot poison callers.
    definition: entityTypeSchema.parse(r.definition),
    version: r.version,
    status: r.status,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/**
 * All access to entity_types goes through here (CLAUDE.md: stores are used through repositories).
 * Row-level security scopes every query to the transaction's tenant; the repository still writes
 * tenant_id explicitly so the WITH CHECK policy can refuse a mismatch.
 */
export class EntityTypeRepository {
  constructor(
    private readonly tx: TenantTransaction,
    private readonly tenantId: string,
  ) {}

  async list(includeArchived = false): Promise<EntityTypeRow[]> {
    const rows = await this.tx
      .select()
      .from(entityTypes)
      .where(includeArchived ? undefined : eq(entityTypes.status, 'active'))
      .orderBy(entityTypes.key);
    return rows.map(toRow);
  }

  async byKey(key: string): Promise<EntityTypeRow | null> {
    const [row] = await this.tx.select().from(entityTypes).where(eq(entityTypes.key, key)).limit(1);
    return row ? toRow(row) : null;
  }

  async byId(id: string): Promise<EntityTypeRow | null> {
    const [row] = await this.tx.select().from(entityTypes).where(eq(entityTypes.id, id)).limit(1);
    return row ? toRow(row) : null;
  }

  async insert(definition: EntityType): Promise<EntityTypeRow> {
    const [row] = await this.tx
      .insert(entityTypes)
      .values({
        tenantId: this.tenantId,
        key: definition.key,
        name: definition.name,
        archetype: definition.archetype ?? null,
        definition,
      })
      .returning();
    if (!row) throw new Error('insert returned no row');
    return toRow(row);
  }

  /** Optimistic update: fails when `expectedVersion` is stale. Returns the new row or null when not matched. */
  async update(
    id: string,
    expectedVersion: number,
    definition: EntityType,
  ): Promise<EntityTypeRow | null> {
    const [row] = await this.tx
      .update(entityTypes)
      .set({
        name: definition.name,
        archetype: definition.archetype ?? null,
        definition,
        version: expectedVersion + 1,
        updatedAt: new Date(),
      })
      .where(and(eq(entityTypes.id, id), eq(entityTypes.version, expectedVersion)))
      .returning();
    return row ? toRow(row) : null;
  }

  async setStatus(id: string, status: 'active' | 'archived'): Promise<void> {
    await this.tx
      .update(entityTypes)
      .set({ status, updatedAt: new Date() })
      .where(eq(entityTypes.id, id));
  }
}
