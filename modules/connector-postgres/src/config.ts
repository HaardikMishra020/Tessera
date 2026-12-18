import { z } from 'zod';

/** Unquoted SQL identifier. Every identifier is still quoted when it reaches generated SQL. */
export const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

const identifier = z
  .string()
  .min(1)
  .max(63)
  .regex(
    IDENTIFIER_PATTERN,
    'must be an unquoted identifier: letters, digits and underscores, not starting with a digit',
  );

const CONNECTION_STRING_PATTERN = /^postgres(ql)?:\/\//;

const connectionString = z
  .string()
  .regex(CONNECTION_STRING_PATTERN, 'must start with postgres:// or postgresql://')
  .refine(
    (value) => {
      try {
        return new URL(value).hostname.length > 0;
      } catch {
        return false;
      }
    },
    { message: 'must be a valid URL naming a host' },
  );

const tableMode = z.object({
  kind: z.literal('table'),
  schema: identifier.default('public'),
  table: identifier,
});

/**
 * A query is wrapped as `SELECT ... FROM (<sql>) AS src`, so it must be exactly one SELECT (or a
 * WITH that ends in a SELECT) without a trailing semicolon. The database enforces read-only
 * behaviour; this check only gives a clear message before any connection is made.
 */
const sourceSql = z
  .string()
  .trim()
  .min(1, 'is required')
  .refine((sql) => !sql.includes(';'), {
    message: 'must be a single statement without a semicolon',
  })
  .refine((sql) => /^(select|with)\b/i.test(sql), {
    message: 'must start with SELECT or WITH',
  });

const queryMode = z.object({
  kind: z.literal('query'),
  sql: sourceSql,
});

export const postgresConfigSchema = z.object({
  /** Secret: encrypted at rest, masked on read. */
  connectionString,
  mode: z.discriminatedUnion('kind', [tableMode, queryMode]),
  /** Monotonic column for incremental loads; absent means a full refresh every run. */
  cursorColumn: identifier.optional(),
  /** Unique column used as the record's external id and as the tie-breaker in keyset paging. */
  idColumn: identifier.optional(),
  pageSize: z.number().int().min(100).max(10_000).default(1000),
  statementTimeoutMs: z.number().int().min(1000).max(600_000).default(30_000),
});

export type PostgresConnectorConfig = z.infer<typeof postgresConfigSchema>;
export type PostgresConnectorConfigInput = z.input<typeof postgresConfigSchema>;
export type PostgresSourceMode = PostgresConnectorConfig['mode'];

/**
 * What the platform stores after a successful incremental run: the cursor column it belongs to
 * and the highest cursor value seen, in the database's own text form so any cursor type
 * (timestamp, bigint, numeric, uuid) round-trips exactly.
 */
export const postgresCheckpointSchema = z.object({
  column: identifier,
  value: z.string(),
});

export type PostgresCheckpoint = z.infer<typeof postgresCheckpointSchema>;

/** A stored checkpoint only applies when it was produced for the configured cursor column. */
export function readCheckpoint(
  checkpoint: unknown,
  cursorColumn: string,
): PostgresCheckpoint | null {
  const parsed = postgresCheckpointSchema.safeParse(checkpoint);
  if (!parsed.success || parsed.data.column !== cursorColumn) return null;
  return parsed.data;
}
