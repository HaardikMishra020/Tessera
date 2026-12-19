/**
 * @tessera/schemas: the one place every configuration object is validated (CLAUDE.md hard rule).
 * JSON Schema copies are generated into json/ by `pnpm --filter @tessera/schemas json`.
 */
export * from './common';
export * from './field';
export * from './entity-type';
export * from './archetypes';
export * from './semantic';
export * from './mapping-parser';
export * from './ai-parser';
export * from './config-objects';
export * from './money';
export * from './source';
export * from './onboarding';
export * from './ai-generation';
export * from './config-import';
export { SCHEMA_REGISTRY, type SchemaName } from './registry';
export { jsonSchemaOf, jsonSchemaOfZod, type JsonSchema } from './json-schema';
