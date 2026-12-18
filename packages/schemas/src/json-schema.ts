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
