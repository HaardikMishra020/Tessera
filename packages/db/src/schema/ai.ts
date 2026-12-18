import {
  index,
  jsonb,
  integer,
  numeric,
  pgTable,
  smallint,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { AI_PURPOSES } from '@tessera/core';
import { tenants } from './tenancy';

export const AI_PROVIDERS = ['anthropic', 'groq', 'fake'] as const;
export const AI_OUTCOMES = ['ok', 'invalid_output', 'refused', 'limit_exceeded', 'error'] as const;

/** Mirror of migrations/0010_ai_usage.sql: one row per AiGateway call (Spec 03, R3.5). */
export const aiUsage = pgTable(
  'ai_usage',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    purpose: text('purpose', { enum: AI_PURPOSES }).notNull(),
    provider: text('provider', { enum: AI_PROVIDERS }).notNull(),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
    cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
    /** numeric(12,6) comes back from the driver as a string; the repository converts it. */
    costUsd: numeric('cost_usd', { precision: 12, scale: 6 }),
    durationMs: integer('duration_ms').notNull(),
    attempts: smallint('attempts').notNull().default(1),
    outcome: text('outcome', { enum: AI_OUTCOMES }).notNull(),
    detail: text('detail'),
    runId: uuid('run_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('ai_usage_tenant_created_idx').on(t.tenantId, t.createdAt)],
);

export const AI_GENERATION_KINDS = [
  'mapping',
  'entity_type',
  'metric',
  'dimension',
  'page',
  'auto',
] as const;
export const AI_GENERATION_PURPOSES = ['generate_config', 'suggest_mapping'] as const;
export const AI_GENERATION_STATUSES = [
  'proposed',
  'invalid',
  'failed',
  'approved',
  'rejected',
] as const;
const REQUESTER_TYPES = ['user', 'platform_admin', 'system', 'ai'] as const;

/** Mirror of migrations/0013_ai_generations.sql: one row per configuration proposal (Spec 06, R6.13). */
export const aiGenerations = pgTable(
  'ai_generations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: AI_GENERATION_KINDS }).notNull(),
    purpose: text('purpose', { enum: AI_GENERATION_PURPOSES }).notNull(),
    instruction: text('instruction').notNull(),
    sourceId: uuid('source_id'),
    entityType: text('entity_type'),
    contextSummary: jsonb('context_summary').notNull().default({}),
    output: jsonb('output'),
    validation: jsonb('validation').notNull().default({}),
    status: text('status', { enum: AI_GENERATION_STATUSES }).notNull(),
    errorCode: text('error_code'),
    provider: text('provider', { enum: AI_PROVIDERS }),
    model: text('model'),
    attempts: smallint('attempts').notNull().default(0),
    usageId: uuid('usage_id').references(() => aiUsage.id, { onDelete: 'set null' }),
    requestedBy: uuid('requested_by'),
    requesterType: text('requester_type', { enum: REQUESTER_TYPES }).notNull(),
    reviewedBy: uuid('reviewed_by'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reason: text('reason'),
    createdObjects: jsonb('created_objects'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('ai_generations_tenant_created_idx').on(t.tenantId, t.createdAt),
    index('ai_generations_tenant_status_idx').on(t.tenantId, t.status),
  ],
);
