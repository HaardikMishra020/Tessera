import { index, integer, jsonb, pgTable, real, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { entityTypes } from './entity-types';
import { connectorRuns, dataSources, parsers, rawRecords } from './ingestion';
import { tenants } from './tenancy';

export const REVIEW_STATUSES = ['pending', 'approved', 'rejected'] as const;
export const REVIEW_REASONS = ['below_threshold', 'unreadable_pages', 'invalid'] as const;

/**
 * Mirror of migrations/0011_review_items.sql: candidate records an AI parser held for review
 * (Spec 03, R3.19). The unique key on (tenant, raw record, parser, parser version, candidate
 * index), nulls not distinct, lives in the migration.
 */
export const reviewItems = pgTable(
  'review_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => dataSources.id, { onDelete: 'cascade' }),
    runId: uuid('run_id').references(() => connectorRuns.id, { onDelete: 'set null' }),
    rawRecordId: uuid('raw_record_id')
      .notNull()
      .references(() => rawRecords.id, { onDelete: 'cascade' }),
    entityTypeId: uuid('entity_type_id')
      .notNull()
      .references(() => entityTypes.id, { onDelete: 'cascade' }),
    parserId: uuid('parser_id').references(() => parsers.id, { onDelete: 'set null' }),
    parserVersion: integer('parser_version').notNull(),
    candidateIndex: integer('candidate_index').notNull(),
    values: jsonb('values').notNull(),
    confidence: real('confidence').notNull(),
    evidence: jsonb('evidence').notNull().default([]),
    page: integer('page'),
    reason: text('reason', { enum: REVIEW_REASONS }).notNull(),
    reasonText: text('reason_text').notNull(),
    errors: jsonb('errors').notNull().default([]),
    status: text('status', { enum: REVIEW_STATUSES }).notNull().default('pending'),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionReason: text('decision_reason'),
    recordId: uuid('record_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('review_items_tenant_status_idx').on(t.tenantId, t.status, t.createdAt),
    index('review_items_source_idx').on(t.tenantId, t.sourceId, t.status),
  ],
);
