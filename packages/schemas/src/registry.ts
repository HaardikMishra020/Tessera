import type { z } from 'zod';
import { generationRequestSchema, proposalSchema, proposalWireAllSchema } from './ai-generation';
import { archetypeSchema, entityTypeSchema } from './entity-type';
import { fieldSchema, semanticFieldTypeSchema } from './field';
import { configImportSchema } from './config-import';
import { configObjectSchema, menuSchema, pageSchema, widgetSchema } from './config-objects';
import { mappingParserSchema } from './mapping-parser';
import { aiParserSchema } from './ai-parser';
import { fxRatesSchema, tenantSettingsSchema } from './money';
import { dimensionSchema, metricSchema, relationSchema, semanticQuerySchema } from './semantic';
import { dataSourceInputSchema, scheduleSchema, sourceHealthSchema } from './source';

/** Every schema listed in Spec 01 section 5.1, Spec 02 section 5.1, Spec 03 section 5.1, Spec 06 section 5.1 and Spec 09 section 5.2, by name, for JSON Schema generation and fixture tests. */
export const SCHEMA_REGISTRY = {
  entityType: entityTypeSchema,
  field: fieldSchema,
  semanticFieldType: semanticFieldTypeSchema,
  archetype: archetypeSchema,
  mappingParser: mappingParserSchema,
  aiParser: aiParserSchema,
  metric: metricSchema,
  dimension: dimensionSchema,
  relation: relationSchema,
  semanticQuery: semanticQuerySchema,
  page: pageSchema,
  widget: widgetSchema,
  menu: menuSchema,
  configObject: configObjectSchema,
  fxRates: fxRatesSchema,
  tenantSettings: tenantSettingsSchema,
  schedule: scheduleSchema,
  sourceHealth: sourceHealthSchema,
  dataSourceInput: dataSourceInputSchema,
  generationRequest: generationRequestSchema,
  proposal: proposalSchema,
  proposalWire: proposalWireAllSchema,
  configImport: configImportSchema,
} satisfies Record<string, z.ZodType>;

export type SchemaName = keyof typeof SCHEMA_REGISTRY;
