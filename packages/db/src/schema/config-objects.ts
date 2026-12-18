import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { tenants } from './tenancy';

export const CONFIG_OBJECT_KINDS = ['page', 'menu', 'filter_set', 'fx_rates'] as const;
export const CONFIG_VERSION_STATES = ['draft', 'published', 'rolled_back'] as const;
const ACTOR_TYPES = ['user', 'platform_admin', 'system', 'ai'] as const;

/** Mirror of migrations/0007_config_objects.sql (kinds widened by 0014_fx_rates.sql): the current draft and published documents. */
export const configObjects = pgTable(
  'config_objects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: CONFIG_OBJECT_KINDS }).notNull(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    draft: jsonb('draft').notNull(),
    draftVersion: integer('draft_version').notNull().default(1),
    published: jsonb('published'),
    publishedVersion: integer('published_version'),
    /** The module that seeded the object (migration 0012); null for the tenant's own objects. */
    moduleKey: text('module_key'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.tenantId, t.kind, t.key),
    unique().on(t.tenantId, t.id),
    index('config_objects_tenant_idx').on(t.tenantId, t.kind),
    check(
      'config_objects_published_pair',
      sql`(${t.published} IS NULL) = (${t.publishedVersion} IS NULL)`,
    ),
  ],
);

/** Mirror of migrations/0007_config_objects.sql: the version history (R1.30). */
export const configObjectVersions = pgTable(
  'config_object_versions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    objectId: uuid('object_id').notNull(),
    version: integer('version').notNull(),
    state: text('state', { enum: CONFIG_VERSION_STATES }).notNull(),
    document: jsonb('document').notNull(),
    sourceVersion: integer('source_version'),
    actorType: text('actor_type', { enum: ACTOR_TYPES }).notNull(),
    actorId: uuid('actor_id'),
    /** 0015: the AI proposal an approval created this version from (actor_type 'ai' only). */
    generationId: uuid('generation_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.tenantId, t.objectId, t.version, t.state),
    check(
      'config_object_versions_generation_ai_check',
      sql`${t.generationId} IS NULL OR ${t.actorType} = 'ai'`,
    ),
    foreignKey({
      columns: [t.tenantId, t.objectId],
      foreignColumns: [configObjects.tenantId, configObjects.id],
    }).onDelete('cascade'),
    index('config_object_versions_tenant_object_idx').on(t.tenantId, t.objectId, t.version),
  ],
);
