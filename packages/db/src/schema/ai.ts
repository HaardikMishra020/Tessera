import {
  index,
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
