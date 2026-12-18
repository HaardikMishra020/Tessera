import { z } from 'zod';
import { displayNameSchema, keySchema, permissionKeySchema } from './common';
import { fieldSchema } from './field';

export const ARCHETYPE_KEYS = ['party', 'item', 'transaction', 'document'] as const;
export const archetypeKeySchema = z.enum(ARCHETYPE_KEYS);
export type ArchetypeKey = z.infer<typeof archetypeKeySchema>;

/**
 * An entity type is tenant configuration (R1.15). The platform knows only that it has fields of
 * catalogue types, a natural key for deduplication and an optional time field.
 */
export const entityTypeSchema = z
  .object({
    key: keySchema,
    name: displayNameSchema,
    description: z.string().max(2000).optional(),
    archetype: archetypeKeySchema.optional(),
    fields: z.array(fieldSchema).min(1).max(200),
    /** Field keys whose combined values identify one record. */
    naturalKey: z.array(keySchema).min(1),
    /** Field key of a timestamp or date field used as the default time dimension. */
    timeField: keySchema.optional(),
    /** Permission a user needs before any query touches this type. */
    readPermission: permissionKeySchema.optional(),
  })
  .superRefine((et, ctx) => {
    const keys = new Map(et.fields.map((f) => [f.key, f]));
    if (keys.size !== et.fields.length) {
      ctx.addIssue({ code: 'custom', path: ['fields'], message: 'field keys must be unique' });
    }
    for (const [i, k] of et.naturalKey.entries()) {
      if (!keys.has(k))
        ctx.addIssue({ code: 'custom', path: ['naturalKey', i], message: `unknown field ${k}` });
    }
    if (et.timeField) {
      const f = keys.get(et.timeField);
      if (!f)
        ctx.addIssue({
          code: 'custom',
          path: ['timeField'],
          message: `unknown field ${et.timeField}`,
        });
      else if (f.type !== 'timestamp' && f.type !== 'date') {
        ctx.addIssue({
          code: 'custom',
          path: ['timeField'],
          message: 'timeField must be a timestamp or date field',
        });
      }
    }
  });

export type EntityType = z.infer<typeof entityTypeSchema>;
export type EntityTypeInput = z.input<typeof entityTypeSchema>;

/** A template an entity type can start from (R1.17): the same shape, minus tenant-specific parts. */
export const archetypeSchema = z.object({
  key: archetypeKeySchema,
  name: displayNameSchema,
  description: z.string().max(2000),
  fields: z.array(fieldSchema).min(1),
  naturalKey: z.array(keySchema).min(1),
  timeField: keySchema.optional(),
});
export type Archetype = z.infer<typeof archetypeSchema>;
