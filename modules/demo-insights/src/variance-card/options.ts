/**
 * Options of the `variance_card` widget type (Spec 06, R6.7). React-free: the API validates page
 * widgets with this schema through the module's root entry, and the builder renders the options
 * form from {@link varianceCardOptionsJsonSchema}. Widget options schemas live with their widget
 * type, as the core ones do in `@tessera/widgets/schemas`.
 */
import { z } from 'zod';
import { displayNameSchema, keySchema, metricFormatSchema } from '@tessera/schemas';

/** What the current period is compared with. */
export const COMPARISONS = ['previous_period', 'same_period_last_year'] as const;
export type Comparison = (typeof COMPARISONS)[number];

export const varianceCardOptionsSchema = z.object({
  title: displayNameSchema.optional(),
  /** Metric column to compare; the first metric of the query when left out. */
  metric: keySchema.optional(),
  /**
   * `previous_period`: the same number of days immediately before the current period.
   * `same_period_last_year`: the current period moved back one calendar year.
   */
  comparison: z.enum(COMPARISONS).default('previous_period'),
  /** Overrides the metric's own format for display, for example to change the decimals. */
  format: metricFormatSchema.optional(),
  /** Label of the current value; the period's dates when left out. */
  currentLabel: displayNameSchema.optional(),
  /** Label of the comparison value; names the comparison when left out. */
  previousLabel: displayNameSchema.optional(),
});
export type VarianceCardOptions = z.infer<typeof varianceCardOptionsSchema>;
export type VarianceCardOptionsInput = z.input<typeof varianceCardOptionsSchema>;

/** The options schema as JSON Schema (input side, defaults optional) for the builder's form. */
export const varianceCardOptionsJsonSchema: Record<string, unknown> = z.toJSONSchema(
  varianceCardOptionsSchema,
  { io: 'input', unrepresentable: 'any' },
);
