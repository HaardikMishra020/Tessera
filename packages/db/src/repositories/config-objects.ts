import { and, asc, desc, eq } from 'drizzle-orm';
import type { ActorType } from '@tessera/core';
import { configObjectSchema, type ConfigObject } from '@tessera/schemas';
import { configObjects, configObjectVersions } from '../schema/config-objects';
import type { TenantTransaction } from '../tenant-scope';

export type ConfigObjectKind = ConfigObject['kind'];
export type ConfigVersionState = (typeof configObjectVersions.$inferSelect)['state'];

export interface ConfigObjectRow {
  id: string;
  tenantId: string;
  kind: ConfigObjectKind;
  key: string;
  name: string;
  draft: ConfigObject;
  draftVersion: number;
  published: ConfigObject | null;
  publishedVersion: number | null;
  /** The module that seeded the object; null for objects the tenant created itself. */
  moduleKey: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ConfigObjectVersionRow {
  id: string;
  objectId: string;
  version: number;
  state: ConfigVersionState;
  document: ConfigObject;
  /** For a rollback: the version whose document was restored. */
  sourceVersion: number | null;
  actorType: ActorType;
  /** The acting user; for an AI version (`actorType` 'ai'), the user who approved the proposal. */
  actorId: string | null;
  /** The AI proposal an approval created this version from (migration 0015); null otherwise. */
  generationId: string | null;
  createdAt: Date;
}

function toRow(r: typeof configObjects.$inferSelect): ConfigObjectRow {
  return {
    id: r.id,
    tenantId: r.tenantId,
    key: r.key,
    kind: r.kind,
    name: r.name,
    // Stored documents were validated on write; parse again so a hand-edited row cannot poison callers.
    draft: configObjectSchema.parse(r.draft),
    draftVersion: r.draftVersion,
    published: r.published === null ? null : configObjectSchema.parse(r.published),
    publishedVersion: r.publishedVersion,
    moduleKey: r.moduleKey,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function toVersionRow(r: typeof configObjectVersions.$inferSelect): ConfigObjectVersionRow {
  return {
    id: r.id,
    objectId: r.objectId,
    version: r.version,
    state: r.state,
    document: configObjectSchema.parse(r.document),
    sourceVersion: r.sourceVersion,
    actorType: r.actorType,
    actorId: r.actorId,
    generationId: r.generationId,
    createdAt: r.createdAt,
  };
}

/**
 * All access to config_objects and config_object_versions (R1.30) goes through here. The
 * repository only moves documents between columns; which transition is allowed, who may make
 * it and what it means is decided by the service that owns the object kind.
 */
export class ConfigObjectRepository {
  constructor(
    private readonly tx: TenantTransaction,
    private readonly tenantId: string,
  ) {}

  async list(kind?: ConfigObjectKind): Promise<ConfigObjectRow[]> {
    const rows = await this.tx
      .select()
      .from(configObjects)
      .where(kind ? eq(configObjects.kind, kind) : undefined)
      .orderBy(asc(configObjects.kind), asc(configObjects.key));
    return rows.map(toRow);
  }

  async byKey(kind: ConfigObjectKind, key: string): Promise<ConfigObjectRow | null> {
    const [row] = await this.tx
      .select()
      .from(configObjects)
      .where(and(eq(configObjects.kind, kind), eq(configObjects.key, key)))
      .limit(1);
    return row ? toRow(row) : null;
  }

  /** A new object starts as draft version 1 with nothing published. `moduleKey` marks a module's seed. */
  async insert(input: {
    kind: ConfigObjectKind;
    key: string;
    name: string;
    draft: ConfigObject;
    moduleKey?: string | null;
  }): Promise<ConfigObjectRow> {
    const [row] = await this.tx
      .insert(configObjects)
      .values({ tenantId: this.tenantId, ...input })
      .returning();
    if (!row) throw new Error('insert returned no row');
    return toRow(row);
  }

  /** Optimistic draft save: bumps draft_version. Returns null when `expectedVersion` is stale. */
  async updateDraft(
    id: string,
    expectedVersion: number,
    patch: { name: string; draft: ConfigObject },
  ): Promise<ConfigObjectRow | null> {
    const [row] = await this.tx
      .update(configObjects)
      .set({ ...patch, draftVersion: expectedVersion + 1, updatedAt: new Date() })
      .where(and(eq(configObjects.id, id), eq(configObjects.draftVersion, expectedVersion)))
      .returning();
    return row ? toRow(row) : null;
  }

  /** Copies the draft into the published columns. Returns null when the draft moved meanwhile. */
  async publish(id: string, draftVersion: number): Promise<ConfigObjectRow | null> {
    const [row] = await this.tx
      .update(configObjects)
      .set({
        published: configObjects.draft,
        publishedVersion: draftVersion,
        updatedAt: new Date(),
      })
      .where(and(eq(configObjects.id, id), eq(configObjects.draftVersion, draftVersion)))
      .returning();
    return row ? toRow(row) : null;
  }

  /**
   * Makes `document` both the draft and the published version under a new version number
   * (`expectedVersion` + 1). Used by rollback. Returns null when `expectedVersion` is stale.
   */
  async replace(
    id: string,
    expectedVersion: number,
    patch: { name: string; document: ConfigObject },
  ): Promise<ConfigObjectRow | null> {
    const next = expectedVersion + 1;
    const [row] = await this.tx
      .update(configObjects)
      .set({
        name: patch.name,
        draft: patch.document,
        draftVersion: next,
        published: patch.document,
        publishedVersion: next,
        updatedAt: new Date(),
      })
      .where(and(eq(configObjects.id, id), eq(configObjects.draftVersion, expectedVersion)))
      .returning();
    return row ? toRow(row) : null;
  }

  async delete(id: string): Promise<boolean> {
    const rows = await this.tx
      .delete(configObjects)
      .where(eq(configObjects.id, id))
      .returning({ id: configObjects.id });
    return rows.length > 0;
  }

  async appendVersion(input: {
    objectId: string;
    version: number;
    state: ConfigVersionState;
    document: ConfigObject;
    sourceVersion?: number;
    actorType: ActorType;
    actorId: string | null;
    /** Only for an AI actor: the proposal the version comes from. */
    generationId?: string | null;
  }): Promise<ConfigObjectVersionRow> {
    const [row] = await this.tx
      .insert(configObjectVersions)
      .values({
        tenantId: this.tenantId,
        objectId: input.objectId,
        version: input.version,
        state: input.state,
        document: input.document,
        sourceVersion: input.sourceVersion ?? null,
        actorType: input.actorType,
        actorId: input.actorId,
        generationId: input.generationId ?? null,
      })
      .returning();
    if (!row) throw new Error('insert returned no row');
    return toVersionRow(row);
  }

  /** Newest first. */
  async history(objectId: string): Promise<ConfigObjectVersionRow[]> {
    const rows = await this.tx
      .select()
      .from(configObjectVersions)
      .where(eq(configObjectVersions.objectId, objectId))
      .orderBy(desc(configObjectVersions.version), desc(configObjectVersions.createdAt));
    return rows.map(toVersionRow);
  }

  /** The document of one version. A published row carries the same document as its draft row. */
  async versionOf(objectId: string, version: number): Promise<ConfigObjectVersionRow | null> {
    const [row] = await this.tx
      .select()
      .from(configObjectVersions)
      .where(
        and(eq(configObjectVersions.objectId, objectId), eq(configObjectVersions.version, version)),
      )
      .orderBy(asc(configObjectVersions.createdAt))
      .limit(1);
    return row ? toVersionRow(row) : null;
  }
}
