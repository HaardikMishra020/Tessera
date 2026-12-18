import { z } from 'zod';
import { displayNameSchema, keySchema } from './common';

/** An IANA time zone name, checked against the runtime's own database (`Intl.DateTimeFormat`). */
export const timezoneSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(
    (tz) => {
      try {
        new Intl.DateTimeFormat('en-GB', { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    },
    { message: 'must be an IANA time zone such as Europe/London' },
  );

/**
 * Five or six whitespace-separated cron fields of the characters cron grammars use. The scheduler
 * library parses the expression fully when the job scheduler is created; this keeps obvious
 * mistakes out of the stored document.
 */
export const cronExpressionSchema = z
  .string()
  .trim()
  .min(9)
  .max(120)
  .regex(/^(\S+\s+){4,5}\S+$/, 'must have five or six fields')
  .regex(/^[0-9*,/\-?LW#A-Za-z\s]+$/, 'contains characters cron does not accept');

/**
 * How fresh a data source is kept (R2.7). The end user picks one kind; `paused` keeps the
 * configuration while stopping the scheduler. A change takes effect at the next reconciliation.
 */
export const scheduleSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('manual'),
    paused: z.boolean().default(false),
  }),
  z.object({
    kind: z.literal('interval'),
    /** Minutes between runs: 5 minutes to one day. */
    everyMinutes: z.number().int().min(5).max(1440),
    /** For display of "next run" in the user's zone; the interval itself is zone-free. */
    timezone: timezoneSchema.optional(),
    paused: z.boolean().default(false),
  }),
  z.object({
    kind: z.literal('cron'),
    expression: cronExpressionSchema,
    timezone: timezoneSchema.default('UTC'),
    paused: z.boolean().default(false),
  }),
]);
export type Schedule = z.infer<typeof scheduleSchema>;
export type ScheduleInput = z.input<typeof scheduleSchema>;

export const MANUAL_SCHEDULE: Schedule = { kind: 'manual', paused: false };

/** Health of a data source after its last run (R2.9). `unknown` until the first run finishes. */
export const sourceHealthSchema = z.enum(['healthy', 'warning', 'failing', 'unknown']);
export type SourceHealth = z.infer<typeof sourceHealthSchema>;

export const sourceStatusSchema = z.enum(['active', 'paused', 'archived']);
export type SourceStatus = z.infer<typeof sourceStatusSchema>;

/**
 * What a client sends to create a data source (R2.5). `config` is validated by the connector's own
 * schema in the API, never here: this package knows no connector. `connector` is the connector
 * key stored in `data_sources.connector_type`.
 */
export const dataSourceInputSchema = z.object({
  name: displayNameSchema,
  connector: keySchema,
  stream: keySchema.default('default'),
  config: z.unknown(),
  schedule: scheduleSchema.default(MANUAL_SCHEDULE),
});
export type DataSourceInput = z.infer<typeof dataSourceInputSchema>;

/**
 * What a client may change on an existing source: everything but the connector. A body without
 * `config` keeps the stored configuration; one with it replaces it (masked secrets are kept).
 */
export const dataSourceUpdateSchema = z.object({
  name: displayNameSchema,
  stream: keySchema.optional(),
  config: z.unknown().optional(),
  schedule: scheduleSchema.optional(),
});
export type DataSourceUpdate = z.infer<typeof dataSourceUpdateSchema>;
