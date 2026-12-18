import { index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { entityTypes } from './entity-types';
import { tenants } from './tenancy';

/** Mirror of migrations/0006_semantic_definitions.sql. */
export const semanticDefinitions = pgTable(
  'semantic_definitions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['dimension', 'metric'] }).notNull(),
    key: text('key').notNull(),
    entityTypeId: uuid('entity_type_id').references(() => entityTypes.id, { onDelete: 'cascade' }),
    definition: jsonb('definition').notNull(),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.tenantId, t.kind, t.key),
    index('semantic_definitions_tenant_idx').on(t.tenantId, t.kind),
  ],
);
