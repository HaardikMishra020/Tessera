import { z } from 'zod';
import { keySchema } from './common';

/**
 * Transform pipeline steps for the declarative mapping parser (R1.22). Each step takes the value
 * produced by the previous one; the first receives the source column's raw string.
 */
export const transformSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('trim') }),
  z.object({ op: z.literal('upper') }),
  z.object({ op: z.literal('lower') }),
  z.object({
    op: z.literal('parse_date'),
    /** Unicode date pattern, e.g. dd/MM/yyyy or yyyy-MM-dd HH:mm. */
    format: z.string().min(1).max(64),
    timezone: z.string().min(1).max(64).optional(),
  }),
  z.object({
    op: z.literal('parse_number'),
    decimal: z.enum(['.', ',']).default('.'),
    /** Thousands separator to strip; defaults to the opposite of `decimal` plus spaces. */
    thousands: z.enum([',', '.', ' ', "'", '']).optional(),
  }),
  z.object({
    op: z.literal('map_value'),
    map: z.record(z.string(), z.string()),
    /** Value when no key matches; omitted means keep the input. */
    default: z.string().optional(),
    caseInsensitive: z.boolean().default(true),
  }),
  z.object({ op: z.literal('default'), value: z.union([z.string(), z.number(), z.boolean()]) }),
  z.object({
    op: z.literal('concat'),
    /** Other source columns appended after the current value. */
    columns: z.array(z.string().min(1)).min(1),
    separator: z.string().default(' '),
  }),
  z.object({
    op: z.literal('split'),
    separator: z.string().min(1),
    index: z.number().int().min(0),
  }),
]);
export type Transform = z.infer<typeof transformSchema>;

export const columnMappingSchema = z.object({
  /** Header of the source column. Null for a target fed only by defaults or concat. */
  source: z.string().min(1).nullable(),
  target: keySchema,
  transforms: z.array(transformSchema).default([]),
});

/** The definition stored in `parsers.definition` for kind 'mapping'. */
export const mappingParserSchema = z
  .object({
    kind: z.literal('mapping'),
    entityType: keySchema,
    /** Rows to skip at the top of every file, before the header row. */
    skipRows: z.number().int().min(0).default(0),
    columns: z.array(columnMappingSchema).min(1),
    locale: z
      .object({
        decimal: z.enum(['.', ',']).default('.'),
        dateFormat: z.string().min(1).max(64).default('yyyy-MM-dd'),
        timezone: z.string().min(1).max(64).default('UTC'),
        currency: z
          .string()
          .regex(/^[A-Z]{3}$/)
          .optional(),
      })
      .default({ decimal: '.', dateFormat: 'yyyy-MM-dd', timezone: 'UTC' }),
  })
  .superRefine((p, ctx) => {
    const targets = new Set<string>();
    for (const [i, c] of p.columns.entries()) {
      if (targets.has(c.target))
        ctx.addIssue({
          code: 'custom',
          path: ['columns', i, 'target'],
          message: `target ${c.target} mapped twice`,
        });
      targets.add(c.target);
    }
  });
export type MappingParser = z.infer<typeof mappingParserSchema>;
export type MappingParserInput = z.input<typeof mappingParserSchema>;
