import type { EntityType } from '@tessera/schemas';
import type { PreparedRecord, RecordStore, RejectedCandidate } from '../src/pipeline';

/** In-memory RecordStore with the same merge semantics as the Postgres implementation. */
export class MemoryRecordStore implements RecordStore {
  readonly types = new Map<string, EntityType>();
  readonly records = new Map<string, PreparedRecord & { id: string; lineage: string[] }>();
  readonly rejected: RejectedCandidate[] = [];
  private counter = 0;

  addType(id: string, definition: EntityType): void {
    this.types.set(id, definition);
  }
  async entityTypeById(id: string): Promise<EntityType | null> {
    return this.types.get(id) ?? null;
  }
  async entityTypeByKey(key: string): Promise<{ id: string; definition: EntityType } | null> {
    for (const [id, definition] of this.types)
      if (definition.key === key) return { id, definition };
    return null;
  }
  async recordIdByNaturalKey(entityTypeId: string, hash: string): Promise<string | null> {
    return this.records.get(`${entityTypeId}:${hash}`)?.id ?? null;
  }
  async upsert(prepared: PreparedRecord[]): Promise<{ created: number; merged: number }> {
    let created = 0;
    let merged = 0;
    for (const p of prepared) {
      const key = `${p.entityTypeId}:${p.naturalKeyHash}`;
      const existing = this.records.get(key);
      if (existing) {
        existing.data = { ...existing.data, ...p.data };
        if (p.rawRecordId) existing.lineage.push(p.rawRecordId);
        merged += 1;
      } else {
        this.counter += 1;
        this.records.set(key, {
          ...p,
          id: `00000000-0000-4000-8000-${String(this.counter).padStart(12, '0')}`,
          lineage: p.rawRecordId ? [p.rawRecordId] : [],
        });
        created += 1;
      }
    }
    return { created, merged };
  }
  async reject(rejections: RejectedCandidate[]): Promise<void> {
    this.rejected.push(...rejections);
  }
}
