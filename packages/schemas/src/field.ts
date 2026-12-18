import { z } from 'zod';
import { displayNameSchema, isoCurrencySchema, keySchema } from './common';

/** The platform's type catalogue (docs/ARCHITECTURE.md, "Semantic field types"). */
export const SEMANTIC_FIELD_TYPES = [
  'timestamp',
  'date',
  'money',
  'quantity',
  'integer',
  'decimal',
  'text',
  'category',
  'boolean',
  'reference',
  'location',
  'attachment',
] as const;

export const semanticFieldTypeSchema = z.enum(SEMANTIC_FIELD_TYPES);
export type SemanticFieldType = z.infer<typeof semanticFieldTypeSchema>;

const categoryOptionsSchema = z.object({
  /** Canonical values. Empty means open: any trimmed string is accepted. */
  values: z.array(z.string().min(1)).default([]),
  /** Synonym → canonical value, matched case-insensitively after trimming. */
  synonyms: z.record(z.string(), z.string()).default({}),
});

export const fieldSchema = z
  .object({
    key: keySchema,
    name: displayNameSchema,
    type: semanticFieldTypeSchema,
    required: z.boolean().default(false),
    description: z.string().max(2000).optional(),
    /** Entity type key a reference field points at. */
    referenceTo: keySchema.optional(),
    /** Fixed currency for a money field when every value shares one. */
    currency: isoCurrencySchema.optional(),
    /** Fixed unit for a quantity field. */
    unit: z.string().min(1).max(32).optional(),
    /** Category vocabulary. */
    options: categoryOptionsSchema.optional(),
    /** Never sent to an AI model: samples are redacted with `redactSensitive` (Spec 03, R3.7). */
    sensitive: z.boolean().optional(),
  })
  .superRefine((f, ctx) => {
    if (f.type === 'reference' && !f.referenceTo) {
      ctx.addIssue({
        code: 'custom',
        path: ['referenceTo'],
        message: 'reference fields need referenceTo',
      });
    }
    if (f.type !== 'reference' && f.referenceTo) {
      ctx.addIssue({
        code: 'custom',
        path: ['referenceTo'],
        message: 'only reference fields take referenceTo',
      });
    }
    if (f.currency && f.type !== 'money') {
      ctx.addIssue({
        code: 'custom',
        path: ['currency'],
        message: 'only money fields take a currency',
      });
    }
    if (f.unit && f.type !== 'quantity') {
      ctx.addIssue({ code: 'custom', path: ['unit'], message: 'only quantity fields take a unit' });
    }
    if (f.options && f.type !== 'category') {
      ctx.addIssue({
        code: 'custom',
        path: ['options'],
        message: 'only category fields take options',
      });
    }
  });

export type Field = z.infer<typeof fieldSchema>;
export type FieldInput = z.input<typeof fieldSchema>;
