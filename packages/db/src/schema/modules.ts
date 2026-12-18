import { boolean, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './tenancy';

/** Mirror of migrations/0012_tenant_modules.sql: which customer modules a tenant has enabled. */
export const tenantModules = pgTable(
  'tenant_modules',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    moduleKey: text('module_key').notNull(),
    enabled: boolean('enabled').notNull(),
    version: text('version').notNull(),
    settings: jsonb('settings').notNull().default({}),
    enabledBy: uuid('enabled_by'),
    enabledAt: timestamp('enabled_at', { withTimezone: true }),
    disabledBy: uuid('disabled_by'),
    disabledAt: timestamp('disabled_at', { withTimezone: true }),
    seededAt: timestamp('seeded_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.moduleKey] })],
);
