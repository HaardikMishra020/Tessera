import { and, asc, eq } from 'drizzle-orm';
import { semanticDefinitions } from '../schema/semantic';
import type { TenantTransaction } from '../tenant-scope';

export type SemanticDefinitionRow = typeof semanticDefinitions.$inferSelect;
export type SemanticDefinitionKind = SemanticDefinitionRow['kind'];

/** Dimension and metric documents of one tenant (R1.25), inside its transaction. */
export class SemanticDefinitionRepository {
  constructor(
    private readonly tx: TenantTransaction,
    private readonly tenantId: string,
  ) {}

  async list(kind?: SemanticDefinitionKind): Promise<SemanticDefinitionRow[]> {
    return this.tx
      .select()
      .from(semanticDefinitions)
      .where(kind ? eq(semanticDefinitions.kind, kind) : undefined)
      .orderBy(asc(semanticDefinitions.kind), asc(semanticDefinitions.key));
  }

  async byKey(kind: SemanticDefinitionKind, key: string): Promise<SemanticDefinitionRow | null> {
    const [row] = await this.tx
      .select()
      .from(semanticDefinitions)
      .where(and(eq(semanticDefinitions.kind, kind), eq(semanticDefinitions.key, key)))
      .limit(1);
    return row ?? null;
  }

  async insert(input: {
    kind: SemanticDefinitionKind;
    key: string;
    entityTypeId: string | null;
    definition: unknown;
  }): Promise<SemanticDefinitionRow> {
    const [row] = await this.tx
      .insert(semanticDefinitions)
      .values({ tenantId: this.tenantId, ...input })
      .returning();
    if (!row) throw new Error('insert returned no row');
    return row;
  }

  async update(
    id: string,
    expectedVersion: number,
    patch: { entityTypeId: string | null; definition: unknown },
  ): Promise<SemanticDefinitionRow | null> {
    const [row] = await this.tx
      .update(semanticDefinitions)
      .set({ ...patch, version: expectedVersion + 1, updatedAt: new Date() })
      .where(and(eq(semanticDefinitions.id, id), eq(semanticDefinitions.version, expectedVersion)))
      .returning();
    return row ?? null;
  }

  async delete(id: string): Promise<boolean> {
    const rows = await this.tx
      .delete(semanticDefinitions)
      .where(eq(semanticDefinitions.id, id))
      .returning({ id: semanticDefinitions.id });
    return rows.length > 0;
  }
}
