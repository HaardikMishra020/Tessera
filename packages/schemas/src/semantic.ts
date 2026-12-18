import { z } from 'zod';
import { dimensionKeySchema, displayNameSchema, isoCurrencySchema, keySchema } from './common';

export const AGGREGATIONS = ['sum', 'count', 'count_distinct', 'avg', 'min', 'max'] as const;
export const aggregationSchema = z.enum(AGGREGATIONS);

export const FILTER_OPS = [
  'eq',
  'neq',
  'in',
  'between',
  'contains',
  'is_null',
  'is_not_null',
  'gt',
  'gte',
  'lt',
  'lte',
] as const;
export const filterOpSchema = z.enum(FILTER_OPS);

export const TIME_GRAINS = ['day', 'week', 'month', 'quarter', 'year'] as const;
export const timeGrainSchema = z.enum(TIME_GRAINS);

export const filterSchema = z
  .object({
    /** Dimension key, or metric key for a post-aggregation filter. */
    ref: dimensionKeySchema,
    op: filterOpSchema,
    value: z.unknown().optional(),
  })
  .superRefine((f, ctx) => {
    const needsValue = f.op !== 'is_null' && f.op !== 'is_not_null';
    if (needsValue && f.value === undefined)
      ctx.addIssue({ code: 'custom', path: ['value'], message: `${f.op} needs a value` });
    if (f.op === 'in' && !Array.isArray(f.value))
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'in needs an array' });
    if (f.op === 'between' && !(Array.isArray(f.value) && f.value.length === 2)) {
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'between needs [low, high]' });
    }
  });
export type Filter = z.infer<typeof filterSchema>;

export const metricFormatSchema = z.object({
  kind: z.enum(['number', 'money', 'percent']),
  currency: isoCurrencySchema.optional(),
  decimals: z.number().int().min(0).max(6).optional(),
});

const aggregateMetricSchema = z
  .object({
    key: keySchema,
    name: displayNameSchema,
    entityType: keySchema,
    aggregation: aggregationSchema,
    field: keySchema.optional(),
    filters: z.array(filterSchema).optional(),
    format: metricFormatSchema.optional(),
  })
  .superRefine((m, ctx) => {
    if (m.aggregation !== 'count' && !m.field)
      ctx.addIssue({ code: 'custom', path: ['field'], message: `${m.aggregation} needs a field` });
  });

const formulaMetricSchema = z.object({
  key: keySchema,
  name: displayNameSchema,
  /** Arithmetic over other metric keys: `+ - * /`, parentheses and numeric literals. */
  formula: z
    .string()
    .min(1)
    .max(1000)
    .regex(/^[a-z0-9_+\-*/().\s]+$/i, 'only metric keys, numbers, + - * / and parentheses'),
  format: metricFormatSchema.optional(),
});

/** R1.25: an aggregate over a field of one entity type, or a formula over other metrics. */
export const metricSchema = z.union([formulaMetricSchema, aggregateMetricSchema]);
export type Metric = z.infer<typeof metricSchema>;

export const dimensionSchema = z.object({
  key: dimensionKeySchema,
  name: displayNameSchema,
  entityType: keySchema,
  field: keySchema,
});
export type Dimension = z.infer<typeof dimensionSchema>;

export const relationSchema = z.object({
  fromEntity: keySchema,
  /** Reference field on fromEntity. */
  field: keySchema,
  toEntity: keySchema,
});
export type Relation = z.infer<typeof relationSchema>;

export const MAX_QUERY_LIMIT = 10000;

/** R1.26: the one request shape every widget sends. */
export const semanticQuerySchema = z
  .object({
    metrics: z.array(keySchema).default([]),
    dimensions: z.array(dimensionKeySchema).default([]),
    filters: z.array(filterSchema).default([]),
    time: z
      .object({
        field: dimensionKeySchema.optional(),
        from: z.iso.datetime({ offset: true }).or(z.iso.date()),
        to: z.iso.datetime({ offset: true }).or(z.iso.date()),
        grain: timeGrainSchema.optional(),
      })
      .optional(),
    orderBy: z
      .array(z.object({ ref: dimensionKeySchema, dir: z.enum(['asc', 'desc']) }))
      .optional(),
    limit: z.number().int().min(1).max(MAX_QUERY_LIMIT).optional(),
  })
  .refine((q) => q.metrics.length + q.dimensions.length > 0, {
    message: 'a query needs at least one metric or dimension',
  });
export type SemanticQuery = z.infer<typeof semanticQuerySchema>;
export type SemanticQueryInput = z.input<typeof semanticQuerySchema>;
