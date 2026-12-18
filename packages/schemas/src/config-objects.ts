import { z } from 'zod';
import { dimensionKeySchema, displayNameSchema, keySchema, permissionKeySchema } from './common';
import { fxRatesSchema } from './money';
import { semanticQuerySchema } from './semantic';

/** A widget names a registered widget type; its options are validated by that type's own schema. */
export const widgetSchema = z.object({
  type: keySchema,
  x: z.number().int().min(0).max(11),
  y: z.number().int().min(0),
  w: z.number().int().min(1).max(12),
  h: z.number().int().min(1).max(48),
  query: semanticQuerySchema.optional(),
  options: z.record(z.string(), z.unknown()).default({}),
});
export type Widget = z.infer<typeof widgetSchema>;

export const pageFilterSchema = z.object({
  dimension: dimensionKeySchema,
  type: z.enum(['in', 'eq', 'between', 'date_range']),
  label: displayNameSchema,
  default: z.unknown().optional(),
});

/** R1.31. */
export const pageSchema = z
  .object({
    kind: z.literal('page'),
    key: keySchema,
    title: displayNameSchema.optional(),
    /** One or two sentences under the title, for the people who open the page. */
    description: z.string().trim().max(500).optional(),
    permission: permissionKeySchema,
    filters: z.array(pageFilterSchema).default([]),
    layout: z.object({ columns: z.literal(12).default(12) }).default({ columns: 12 }),
    widgets: z.array(widgetSchema).max(100),
  })
  .superRefine((p, ctx) => {
    for (const [i, w] of p.widgets.entries()) {
      if (w.x + w.w > p.layout.columns)
        ctx.addIssue({
          code: 'custom',
          path: ['widgets', i, 'w'],
          message: 'widget overflows the grid',
        });
    }
  });
export type Page = z.infer<typeof pageSchema>;
/** A page document before defaults are applied: what a module or an editor writes. */
export type PageInput = z.input<typeof pageSchema>;

export interface MenuItem {
  label: string;
  pageKey?: string | undefined;
  permission?: string | undefined;
  icon?: string | undefined;
  children?: MenuItem[] | undefined;
}

export const menuItemSchema: z.ZodType<MenuItem> = z.object({
  label: displayNameSchema,
  pageKey: keySchema.optional(),
  permission: permissionKeySchema.optional(),
  icon: z.string().max(64).optional(),
  get children() {
    return z.array(menuItemSchema).max(50).optional();
  },
});

export const menuSchema = z.object({
  kind: z.literal('menu'),
  key: keySchema,
  items: z.array(menuItemSchema).max(100),
});
export type Menu = z.infer<typeof menuSchema>;

export const filterSetSchema = z.object({
  kind: z.literal('filter_set'),
  key: keySchema,
  name: displayNameSchema,
  filters: z.array(pageFilterSchema).min(1),
});
export type FilterSet = z.infer<typeof filterSetSchema>;

export const CONFIG_KINDS = ['page', 'menu', 'filter_set', 'fx_rates'] as const;
export const configKindSchema = z.enum(CONFIG_KINDS);

/** The body of a config object version (R1.30), discriminated by kind. */
export const configObjectSchema = z.discriminatedUnion('kind', [
  pageSchema,
  menuSchema,
  filterSetSchema,
  fxRatesSchema,
]);
export type ConfigObject = z.infer<typeof configObjectSchema>;
