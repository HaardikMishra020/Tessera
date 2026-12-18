import { z } from 'zod';
import { keySchema } from './common';
import type { EntityType } from './entity-type';
import type { Field } from './field';
import { mappingParserSchema } from './mapping-parser';

/** Default confidence threshold of an AI parser (Spec 03, open question settled 2026-12-18). */
export const DEFAULT_CONFIDENCE_THRESHOLD = 0.8;

/** What the administrator tells the model about one field (R3.13). */
export const fieldHintSchema = z.object({
  description: z.string().trim().min(1).max(1000).optional(),
  example: z.string().trim().min(1).max(200).optional(),
});
export type FieldHint = z.infer<typeof fieldHintSchema>;

/**
 * The definition stored in `parsers.definition` for kind 'ai' (Spec 03, R3.13): the target entity
 * type, the administrator's instruction, optional hints per field and the confidence below which
 * a candidate waits for review instead of reaching the record store.
 */
export const aiParserSchema = z
  .object({
    kind: z.literal('ai'),
    entityType: keySchema,
    instruction: z.string().trim().min(1).max(8000),
    fieldHints: z.record(keySchema, fieldHintSchema).default({}),
    confidenceThreshold: z.number().min(0).max(1).default(DEFAULT_CONFIDENCE_THRESHOLD),
  })
  .strict();
export type AiParser = z.infer<typeof aiParserSchema>;
export type AiParserInput = z.input<typeof aiParserSchema>;

/** Every parser definition a `parsers` row can hold, by kind. Code parsers arrive with Spec 06. */
export const parserDefinitionSchema = z.discriminatedUnion('kind', [
  mappingParserSchema,
  aiParserSchema,
]);
export type ParserDefinition = z.infer<typeof parserDefinitionSchema>;

/** Field types a model can fill from a document; an attachment is a storage key, never read. */
export function extractableFields(entityType: EntityType): Field[] {
  return entityType.fields.filter((f) => f.type !== 'attachment');
}

function describeField(field: Field, hint: FieldHint | undefined, format: string): string {
  return [
    `${field.name}.`,
    field.description,
    hint?.description,
    format,
    hint?.example ? `Example: ${hint.example}.` : undefined,
  ]
    .filter((s): s is string => typeof s === 'string' && s.length > 0)
    .join(' ');
}

const DECIMAL_FORMAT = 'A decimal number written with a dot and no thousands separators.';

/**
 * The Zod schema of one field's value as the model writes it. Values stay close to how the
 * document prints them; the shared pipeline normalises them afterwards like any parser's output.
 */
function fieldValueSchema(field: Field, hint: FieldHint | undefined): z.ZodType {
  switch (field.type) {
    case 'date':
      return z.string().describe(describeField(field, hint, 'A calendar date as YYYY-MM-DD.'));
    case 'timestamp':
      return z
        .string()
        .describe(describeField(field, hint, 'An ISO 8601 date and time with its offset.'));
    case 'money':
      return z
        .object({
          amount: z.string().describe(DECIMAL_FORMAT + ' Negative for money going out.'),
          currency: z
            .string()
            .optional()
            .describe('ISO 4217 currency code, when the document states one.'),
        })
        .describe(describeField(field, hint, 'An amount of money.'));
    case 'quantity':
      return z
        .object({
          value: z.string().describe(DECIMAL_FORMAT),
          unit: z.string().optional().describe('The unit, when the document states one.'),
        })
        .describe(describeField(field, hint, 'A measured quantity.'));
    case 'integer':
      return z
        .number()
        .int()
        .describe(describeField(field, hint, 'A whole number.'));
    case 'decimal':
      return z.string().describe(describeField(field, hint, DECIMAL_FORMAT));
    case 'boolean':
      return z.boolean().describe(describeField(field, hint, 'True or false.'));
    case 'reference':
      return z
        .string()
        .describe(
          describeField(
            field,
            hint,
            `The identifying text of the ${field.referenceTo ?? 'referenced'} record as the document prints it.`,
          ),
        );
    case 'category': {
      const values = field.options?.values ?? [];
      return z
        .string()
        .describe(
          describeField(
            field,
            hint,
            values.length > 0 ? `One of: ${values.join(', ')}.` : 'A short label.',
          ),
        );
    }
    case 'text':
    case 'location':
    case 'attachment':
      return z.string().describe(describeField(field, hint, 'Text as the document prints it.'));
  }
}

/**
 * The output schema an AI parser asks the model for (Spec 03 section 5.2, R3.14): zero or more
 * records, each with the entity type's fields as fixed properties (every one optional, so the model
 * leaves out what the document does not say), a confidence between 0 and 1, and evidence per field
 * (1-based page number and the quoted source text). Fixed properties only: the gateway refuses open
 * maps.
 */
export function aiExtractionOutputSchema(
  entityType: EntityType,
  fieldHints: Readonly<Record<string, FieldHint>> = {},
) {
  const fields = extractableFields(entityType);
  const shape: Record<string, z.ZodType> = {};
  for (const f of fields) shape[f.key] = fieldValueSchema(f, fieldHints[f.key]).optional();
  const fieldKeys = fields.map((f) => f.key) as [string, ...string[]];
  const evidence = z.object({
    field: z.enum(fieldKeys).describe('The field this evidence supports.'),
    page: z.number().int().min(1).describe('1-based page number the value was read from.'),
    text: z.string().max(500).describe('The exact source text the value was read from.'),
  });
  return z.object({
    records: z
      .array(
        z.object({
          fields: z.object(shape).strict().describe(`One ${entityType.name} record.`),
          confidence: z
            .number()
            .min(0)
            .max(1)
            .describe('How certain it is that every value of this record was read correctly.'),
          evidence: z.array(evidence).describe('One entry per field that has a value.'),
        }),
      )
      .describe(
        `Every ${entityType.name} record the document holds${
          entityType.description ? ` (${entityType.description})` : ''
        }, in document order.`,
      ),
  });
}

export type AiExtractionOutput = z.infer<ReturnType<typeof aiExtractionOutputSchema>>;
export type AiExtractedRecord = AiExtractionOutput['records'][number];
