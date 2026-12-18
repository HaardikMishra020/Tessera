import { z } from 'zod';
import { SCHEMA_REGISTRY, type SchemaName } from './registry';

/** A JSON Schema document as `z.toJSONSchema` emits it. */
export type JsonSchema = Record<string, unknown>;

/**
 * The JSON Schema of a registered configuration schema, generated from the Zod definition (R1.37).
 * The files in `packages/schemas/json/` are this function's output committed for tools outside the
 * repository; the admin console calls it directly so its forms can never drift from the schema.
 */
export function jsonSchemaOf(name: SchemaName): JsonSchema {
  return z.toJSONSchema(SCHEMA_REGISTRY[name], { io: 'input', unrepresentable: 'any' });
}

/**
 * The JSON Schema of any Zod schema the caller holds, such as a widget type's options schema,
 * with the same settings as {@link jsonSchemaOf}, so a generated form (R4.7) is built from the
 * schema the API validates with. Keeps `z.toJSONSchema` inside this package.
 */
export function jsonSchemaOfZod(schema: z.ZodType): JsonSchema {
  return z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });
}
