import {
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { entityTypes } from './entity-types';
import { tenants } from './tenancy';

/** Mirror of migrations/0005_ingestion_and_records.sql and 0009_sources_scheduling.sql. */

export const dataSources = pgTable(
  'data_sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    connectorType: text('connector_type').notNull(),
    name: text('name').notNull(),
    config: jsonb('config').notNull().default({}),
    schedule: jsonb('schedule'),
    status: text('status', { enum: ['active', 'paused', 'archived'] })
      .notNull()
      .default('active'),
    stream: text('stream').notNull().default('default'),
    checkpoint: jsonb('checkpoint'),
    lastRunAt: timestamp('last_run_at', { withTimezone: true }),
    health: text('health', { enum: ['healthy', 'warning', 'failing', 'unknown'] })
      .notNull()
      .default('unknown'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('data_sources_tenant_idx').on(t.tenantId),
    index('data_sources_tenant_status_idx').on(t.tenantId, t.status),
  ],
);

export const connectorRuns = pgTable(
  'connector_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => dataSources.id, { onDelete: 'cascade' }),
    trigger: text('trigger', {
      enum: ['schedule', 'manual', 'event', 'upload', 'replay'],
    }).notNull(),
    status: text('status', { enum: ['running', 'succeeded', 'failed', 'skipped'] })
      .notNull()
      .default('running'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    fetched: integer('fetched').notNull().default(0),
    written: integer('written').notNull().default(0),
    merged: integer('merged').notNull().default(0),
    rejected: integer('rejected').notNull().default(0),
    error: text('error'),
    metadata: jsonb('metadata').notNull().default({}),
  },
  (t) => [
    index('connector_runs_tenant_idx').on(t.tenantId),
    index('connector_runs_source_idx').on(t.sourceId, t.startedAt),
  ],
);

export const rawRecords = pgTable(
  'raw_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    seq: bigint('seq', { mode: 'number' }).notNull().generatedAlwaysAsIdentity(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => dataSources.id, { onDelete: 'cascade' }),
    runId: uuid('run_id')
      .notNull()
      .references(() => connectorRuns.id, { onDelete: 'cascade' }),
    externalId: text('external_id'),
    contentHash: text('content_hash').notNull(),
    payload: jsonb('payload'),
    storageKey: text('storage_key'),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique().on(t.sourceId, t.contentHash),
    index('raw_records_tenant_idx').on(t.tenantId),
    index('raw_records_run_idx').on(t.runId),
  ],
);

export const parsers = pgTable(
  'parsers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['mapping', 'ai', 'code'] }).notNull(),
    entityTypeId: uuid('entity_type_id')
      .notNull()
      .references(() => entityTypes.id, { onDelete: 'cascade' }),
    sourceId: uuid('source_id').references(() => dataSources.id, { onDelete: 'set null' }),
    definition: jsonb('definition').notNull(),
    version: integer('version').notNull().default(1),
    status: text('status', { enum: ['active', 'archived'] })
      .notNull()
      .default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('parsers_tenant_idx').on(t.tenantId), index('parsers_source_idx').on(t.sourceId)],
);

export const records = pgTable(
  'records',
  {
    id: uuid('id').notNull().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    entityTypeId: uuid('entity_type_id')
      .notNull()
      .references(() => entityTypes.id, { onDelete: 'cascade' }),
    data: jsonb('data').notNull(),
    naturalKeyHash: text('natural_key_hash').notNull(),
    rawRecordId: uuid('raw_record_id').references(() => rawRecords.id, { onDelete: 'set null' }),
    parserId: uuid('parser_id').references(() => parsers.id, { onDelete: 'set null' }),
    confidence: real('confidence').notNull().default(1),
    validFrom: timestamp('valid_from', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.id] }),
    unique().on(t.tenantId, t.entityTypeId, t.naturalKeyHash),
    index('records_entity_type_idx').on(t.tenantId, t.entityTypeId),
    index('records_valid_from_idx').on(t.tenantId, t.entityTypeId, t.validFrom),
  ],
);

export const recordSources = pgTable(
  'record_sources',
  {
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    recordId: uuid('record_id').notNull(),
    rawRecordId: uuid('raw_record_id')
      .notNull()
      .references(() => rawRecords.id, { onDelete: 'cascade' }),
    parserId: uuid('parser_id').references(() => parsers.id, { onDelete: 'set null' }),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.recordId, t.rawRecordId] }),
    index('record_sources_raw_idx').on(t.rawRecordId),
  ],
);

export const rejectedRecords = pgTable(
  'rejected_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    rawRecordId: uuid('raw_record_id').references(() => rawRecords.id, { onDelete: 'cascade' }),
    parserId: uuid('parser_id').references(() => parsers.id, { onDelete: 'set null' }),
    entityTypeId: uuid('entity_type_id').references(() => entityTypes.id, { onDelete: 'cascade' }),
    runId: uuid('run_id').references(() => connectorRuns.id, { onDelete: 'set null' }),
    candidate: jsonb('candidate'),
    errors: jsonb('errors').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('rejected_records_tenant_idx').on(t.tenantId, t.at),
    index('rejected_records_run_idx').on(t.runId),
  ],
);
