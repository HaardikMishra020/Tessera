/**
 * Options schemas of the six core widget types (R1.33). This file, and everything else under
 * src/schemas, must stay free of React so the API can validate widget options without the
 * component code (a dependency-cruiser rule enforces it).
 */
import { z } from 'zod';
import { dimensionKeySchema, displayNameSchema, keySchema } from '@tessera/schemas';

export const CORE_WIDGET_KEYS = [
  'kpi_card',
  'table',
  'bar_chart',
  'line_chart',
  'filter_bar',
  'text_block',
] as const;
export type CoreWidgetKey = (typeof CORE_WIDGET_KEYS)[number];

const titleSchema = displayNameSchema.optional();

/** One number, big. Shows the first metric column unless `metric` names another. */
export const kpiCardOptionsSchema = z.object({
  title: titleSchema,
  metric: keySchema.optional(),
  /** Short line under the value, for example the period it covers. */
  caption: z.string().trim().max(200).optional(),
});
export type KpiCardOptions = z.infer<typeof kpiCardOptionsSchema>;

export const tableColumnOptionSchema = z.object({
  key: dimensionKeySchema,
  label: displayNameSchema.optional(),
  align: z.enum(['start', 'end']).optional(),
});

/** Every result column in result order unless `columns` picks and relabels them. */
export const tableOptionsSchema = z.object({
  title: titleSchema,
  columns: z.array(tableColumnOptionSchema).min(1).max(50).optional(),
  pageSize: z.number().int().min(1).max(500).default(50),
  dense: z.boolean().default(false),
});
export type TableOptions = z.infer<typeof tableOptionsSchema>;

const legendSchema = z.boolean().default(true);

/** One category axis (the first dimension column) and one bar per metric column. */
export const barChartOptionsSchema = z.object({
  title: titleSchema,
  orientation: z.enum(['vertical', 'horizontal']).default('vertical'),
  stacked: z.boolean().default(false),
  showLegend: legendSchema,
  /** Dimension column for the category axis; defaults to the first dimension column. */
  categoryKey: dimensionKeySchema.optional(),
});
export type BarChartOptions = z.infer<typeof barChartOptionsSchema>;

/** Time on the x axis (the query's time grain) and one line per metric column. */
export const lineChartOptionsSchema = z.object({
  title: titleSchema,
  showLegend: legendSchema,
  showDots: z.boolean().default(false),
  curve: z.enum(['linear', 'monotone']).default('monotone'),
});
export type LineChartOptions = z.infer<typeof lineChartOptionsSchema>;

export const DATE_RANGE_PRESETS = ['this_month', 'last_30_days', 'year_to_date'] as const;
export const dateRangePresetSchema = z.enum(DATE_RANGE_PRESETS);
export type DateRangePreset = z.infer<typeof dateRangePresetSchema>;

const filterControlBase = {
  dimension: dimensionKeySchema,
  label: displayNameSchema,
};

export const filterControlSchema = z.discriminatedUnion('type', [
  z.object({
    ...filterControlBase,
    type: z.literal('select'),
    /** Static choices. When absent the widget's data supplies them from the matching column. */
    values: z.array(z.string().min(1).max(200)).max(500).optional(),
    multiple: z.boolean().default(true),
  }),
  z.object({
    ...filterControlBase,
    type: z.literal('date_range'),
    presets: z.array(dateRangePresetSchema).default([...DATE_RANGE_PRESETS]),
    defaultPreset: dateRangePresetSchema.optional(),
  }),
]);
export type FilterControl = z.infer<typeof filterControlSchema>;

/** Page-level filter controls; emits filter values, never runs a query itself. */
export const filterBarOptionsSchema = z
  .object({
    filters: z.array(filterControlSchema).min(1).max(20),
  })
  .superRefine((o, ctx) => {
    const seen = new Set<string>();
    for (const [i, f] of o.filters.entries()) {
      if (seen.has(f.dimension))
        ctx.addIssue({
          code: 'custom',
          path: ['filters', i, 'dimension'],
          message: 'one control per dimension',
        });
      seen.add(f.dimension);
    }
  });
export type FilterBarOptions = z.infer<typeof filterBarOptionsSchema>;

/** Static copy. Paragraphs are separated by blank lines; no markup is interpreted. */
export const textBlockOptionsSchema = z.object({
  heading: titleSchema,
  text: z.string().trim().min(1).max(5000),
  align: z.enum(['start', 'center']).default('start'),
  tone: z.enum(['body', 'note']).default('body'),
});
export type TextBlockOptions = z.infer<typeof textBlockOptionsSchema>;

export const WIDGET_OPTION_SCHEMAS: Record<string, z.ZodType> = {
  kpi_card: kpiCardOptionsSchema,
  table: tableOptionsSchema,
  bar_chart: barChartOptionsSchema,
  line_chart: lineChartOptionsSchema,
  filter_bar: filterBarOptionsSchema,
  text_block: textBlockOptionsSchema,
};

export interface OptionIssue {
  path: string;
  message: string;
}

/**
 * Validates a widget's options against the schema of its type. Unknown types are reported as an
 * issue on `type` rather than thrown, so page validation can collect every problem at once.
 */
export function validateWidgetOptions(
  type: string,
  options: unknown,
  schemas: Record<string, z.ZodType> = WIDGET_OPTION_SCHEMAS,
): OptionIssue[] {
  const schema = schemas[type];
  if (!schema) return [{ path: 'type', message: `unknown widget type "${type}"` }];
  const result = schema.safeParse(options ?? {});
  if (result.success) return [];
  return result.error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
  }));
}
