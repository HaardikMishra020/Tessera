import { Inject, Injectable } from '@nestjs/common';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  type PermissionRegistry,
  type TenantContext,
} from '@tessera/core';
import {
  EntityTypeRepository,
  PgAuditWriter,
  PgOutboxAppender,
  tenantScope,
  type DatabaseHandle,
  type EntityTypeRow,
  type TenantTransaction,
} from '@tessera/db';
import { createEvent } from '@tessera/core';
import {
  ARCHETYPES,
  archetypeKeySchema,
  entityTypeSchema,
  type ArchetypeKey,
  type EntityType,
} from '@tessera/schemas';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service';
import { DATABASE } from '../database/database.module';

export const createFromArchetypeSchema = z.object({
  archetype: archetypeKeySchema,
  key: z.string().optional(),
  name: z.string().optional(),
});

function issuesOf(error: z.ZodError): { path: string; message: string }[] {
  return error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
}

/**
 * Entity types are configuration (R1.15, R1.17). Every write validates the document with the
 * shared schema, checks references against the tenant's other types, audits, and publishes
 * `entity_types.changed` for the semantic layer and the record store to react to.
 */
@Injectable()
export class EntityTypesService {
  private readonly registry: PermissionRegistry;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(AuthService) auth: AuthService,
  ) {
    this.registry = auth.registry;
  }

  listArchetypes(): (typeof ARCHETYPES)[ArchetypeKey][] {
    return Object.values(ARCHETYPES);
  }

  async list(ctx: TenantContext): Promise<EntityTypeRow[]> {
    return tenantScope(this.database.db, ctx, (tx) =>
      new EntityTypeRepository(tx, ctx.tenantId).list(),
    );
  }

  async get(ctx: TenantContext, key: string): Promise<EntityTypeRow> {
    const row = await tenantScope(this.database.db, ctx, (tx) =>
      new EntityTypeRepository(tx, ctx.tenantId).byKey(key),
    );
    if (!row) throw new NotFoundError('Entity type', key);
    return row;
  }

  async create(ctx: TenantContext, body: unknown): Promise<EntityTypeRow> {
    this.registry.require(ctx, 'entity_types.manage');
    const definition = this.parseDefinition(this.expandArchetype(body));
    return tenantScope(this.database.db, ctx, (tx) => this.insertIn(tx, ctx, definition));
  }

  /**
   * Creates an entity type inside the caller's transaction, with the checks, audit row and event
   * of `create`: for the approval of an AI proposal, which creates several objects in one
   * transaction (Spec 06, R6.16).
   */
  async createIn(tx: TenantTransaction, ctx: TenantContext, body: unknown): Promise<EntityTypeRow> {
    this.registry.require(ctx, 'entity_types.manage');
    return this.insertIn(tx, ctx, this.parseDefinition(this.expandArchetype(body)));
  }

  private async insertIn(
    tx: TenantTransaction,
    ctx: TenantContext,
    definition: EntityType,
  ): Promise<EntityTypeRow> {
    const repo = new EntityTypeRepository(tx, ctx.tenantId);
    if (await repo.byKey(definition.key))
      throw new ConflictError(`Entity type ${definition.key} already exists`);
    await this.checkReferences(repo, definition);
    const row = await repo.insert(definition);
    await new PgAuditWriter(tx).write(ctx, {
      action: 'entity_types.create',
      targetType: 'entity_type',
      targetId: row.id,
      after: definition,
    });
    await new PgOutboxAppender(tx).append(
      createEvent(ctx, 'entity_types.changed', {
        entityTypeId: row.id,
        key: row.key,
        version: row.version,
      }),
    );
    return row;
  }

  async update(
    ctx: TenantContext,
    key: string,
    body: unknown,
    expectedVersion: number,
  ): Promise<EntityTypeRow> {
    this.registry.require(ctx, 'entity_types.manage');
    const definition = this.parseUpdate(key, body);
    return tenantScope(this.database.db, ctx, (tx) =>
      this.replaceIn(tx, ctx, key, definition, expectedVersion),
    );
  }

  /** `update` inside the caller's transaction (see `createIn`). */
  async updateIn(
    tx: TenantTransaction,
    ctx: TenantContext,
    key: string,
    body: unknown,
    expectedVersion: number,
  ): Promise<EntityTypeRow> {
    this.registry.require(ctx, 'entity_types.manage');
    return this.replaceIn(tx, ctx, key, this.parseUpdate(key, body), expectedVersion);
  }

  private parseUpdate(key: string, body: unknown): EntityType {
    const definition = this.parseDefinition(body);
    if (definition.key !== key)
      throw new ValidationError('The key of an entity type cannot change', [
        { path: 'key', message: `expected ${key}` },
      ]);
    return definition;
  }

  private async replaceIn(
    tx: TenantTransaction,
    ctx: TenantContext,
    key: string,
    definition: EntityType,
    expectedVersion: number,
  ): Promise<EntityTypeRow> {
    const repo = new EntityTypeRepository(tx, ctx.tenantId);
    const current = await repo.byKey(key);
    if (!current) throw new NotFoundError('Entity type', key);
    await this.checkReferences(repo, definition);
    const row = await repo.update(current.id, expectedVersion, definition);
    if (!row)
      throw new ConflictError(`Entity type ${key} was changed by someone else`, {
        currentVersion: current.version,
      });
    await new PgAuditWriter(tx).write(ctx, {
      action: 'entity_types.update',
      targetType: 'entity_type',
      targetId: row.id,
      before: current.definition,
      after: definition,
    });
    await new PgOutboxAppender(tx).append(
      createEvent(ctx, 'entity_types.changed', {
        entityTypeId: row.id,
        key: row.key,
        version: row.version,
      }),
    );
    return row;
  }

  async archive(ctx: TenantContext, key: string): Promise<void> {
    this.registry.require(ctx, 'entity_types.manage');
    await tenantScope(this.database.db, ctx, async (tx) => {
      const repo = new EntityTypeRepository(tx, ctx.tenantId);
      const current = await repo.byKey(key);
      if (!current) throw new NotFoundError('Entity type', key);
      await repo.setStatus(current.id, 'archived');
      await new PgAuditWriter(tx).write(ctx, {
        action: 'entity_types.archive',
        targetType: 'entity_type',
        targetId: current.id,
      });
      await new PgOutboxAppender(tx).append(
        createEvent(ctx, 'entity_types.changed', {
          entityTypeId: current.id,
          key,
          version: current.version,
        }),
      );
    });
  }

  /** `{ archetype, key?, name? }` becomes a full definition copied from the template. */
  private expandArchetype(body: unknown): unknown {
    const fromArchetype = createFromArchetypeSchema.safeParse(body);
    if (!fromArchetype.success || (typeof body === 'object' && body !== null && 'fields' in body))
      return body;
    const template = ARCHETYPES[fromArchetype.data.archetype];
    return {
      key: fromArchetype.data.key ?? template.key,
      name: fromArchetype.data.name ?? template.name,
      description: template.description,
      archetype: template.key,
      fields: template.fields,
      naturalKey: template.naturalKey,
      ...(template.timeField ? { timeField: template.timeField } : {}),
    };
  }

  private parseDefinition(body: unknown): EntityType {
    const result = entityTypeSchema.safeParse(body);
    if (!result.success) throw new ValidationError('Invalid entity type', issuesOf(result.error));
    if (result.data.readPermission && !this.registry.isRegistered(result.data.readPermission)) {
      throw new ValidationError('Unknown permission', [
        { path: 'readPermission', message: `${result.data.readPermission} is not registered` },
      ]);
    }
    return result.data;
  }

  /** Reference fields must point at an entity type of this tenant (or at the type being defined). */
  private async checkReferences(repo: EntityTypeRepository, definition: EntityType): Promise<void> {
    const issues: { path: string; message: string }[] = [];
    for (const [i, f] of definition.fields.entries()) {
      if (f.type !== 'reference' || !f.referenceTo || f.referenceTo === definition.key) continue;
      if (!(await repo.byKey(f.referenceTo)))
        issues.push({
          path: `fields.${i}.referenceTo`,
          message: `no entity type ${f.referenceTo}`,
        });
    }
    if (issues.length > 0) throw new ValidationError('Unknown reference targets', issues);
  }
}
