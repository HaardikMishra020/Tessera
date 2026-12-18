/**
 * @tessera/db: the only package that talks to Postgres.
 * - createDatabase: connection pools for the application and maintenance roles
 * - tenantScope: the mandatory wrapper for every tenant-scoped query
 * - migrate: forward-only SQL migration runner
 * - schema: Drizzle table definitions mirroring the SQL migrations
 */
export { createDatabase } from './client';
export type { Database, DatabaseHandle, Schema } from './client';
export { tenantScope } from './tenant-scope';
export type { TenantScopeContext, TenantScopeRunner, TenantTransaction } from './tenant-scope';
export { resolveTenantRoute } from './routing';
export type { TenantRoute } from './routing';
export { migrate, ensureApplicationRole, MIGRATIONS_DIR } from './migrate';
export { PgAuditWriter } from './audit-writer';
export { PgOutboxAppender, PgOutboxDrainer, PgOutboxStore } from './outbox-store';
export { seed, tenantNameFromSlug, type SeedOptions, type SeedResult } from './seed';
export {
  DEFAULT_ROLE_PERMISSIONS,
  provisionTenant,
  TENANT_SLUG_PATTERN,
  type ProvisionedTenant,
  type ProvisionTenantInput,
  type ProvisionUser,
} from './tenants';
export { IdentityRepository, type RoleRow, type UserRow } from './repositories/identity';
export { RoleRepository, type RoleDetailRow, type RolePatch } from './repositories/roles';
export { AuditLogRepository, type AuditLogRow } from './repositories/audit-log';
export { EntityTypeRepository, type EntityTypeRow } from './repositories/entity-types';
export {
  PgRecordStore,
  type LineageEntryRow,
  type LineageParserRow,
  type RecordRow,
  type RecordWithParserRow,
} from './repositories/records';
export {
  IngestionRepository,
  type ConnectorRunRow,
  type DataSourceRow,
  type ParserRow,
  type RawRecordInsert,
  type RawRecordRow,
} from './repositories/ingestion';
export {
  DataSourceRepository,
  listScheduledSources,
  type DataSourceInsert,
  type DataSourcePatch,
  type ScheduledSource,
} from './repositories/sources';
export {
  SemanticDefinitionRepository,
  type SemanticDefinitionKind,
  type SemanticDefinitionRow,
} from './repositories/semantic-definitions';
export {
  ConfigObjectRepository,
  type ConfigObjectKind,
  type ConfigObjectRow,
  type ConfigObjectVersionRow,
  type ConfigVersionState,
} from './repositories/config-objects';
export { TenantModuleRepository, type TenantModuleRow } from './repositories/tenant-modules';
export { OnboardingRepository, type OnboardingState } from './repositories/onboarding';
export {
  AiUsageRepository,
  PgAiUsageStore,
  monthStartUtc,
  type AiUsageRow,
} from './repositories/ai-usage';
export {
  AiGenerationRepository,
  type AiGenerationInsert,
  type AiGenerationKind,
  type AiGenerationPatch,
  type AiGenerationRow,
  type AiGenerationStatus,
} from './repositories/ai-generations';
export {
  ReviewItemRepository,
  type PendingReviewCount,
  type ReviewItemFilter,
  type ReviewItemListRow,
  type ReviewItemQueueInput,
  type ReviewItemRow,
  type ReviewStatus,
} from './repositories/review-items';
export {
  readCurrencySettings,
  TenantSettingsRepository,
  type CurrencySettings,
} from './repositories/tenant-settings';
export { executeCompiled } from './execute';
export * as schema from './schema';
export {
  seedDemo,
  demoLiveSources,
  DEMO_FX_RATES,
  DEMO_REPORTING_CURRENCY,
  DEMO_TENANT,
  DEMO_USERS,
  DEMO_PAGES,
  DEMO_MENU,
  DEMO_DIMENSIONS,
  DEMO_METRICS,
  DEMO_SOURCE_NAMES,
  DEMO_SOURCE_SCHEMA_SQL,
  DEMO_DOCUMENTS,
  demoAiParser,
  type DemoDocumentsOutcome,
  type DemoDocumentsParse,
  type DemoDocumentsSkip,
  type ConnectorRunner,
  type ConnectorRunReport,
  type ConnectorRunRequest,
  type DemoLiveSource,
  type DemoLiveSourceOutcome,
  type DemoSeedOptions,
  type DemoSeedResult,
  type DemoSourceEnv,
  type DemoUploadOutcome,
  type ParseRunner,
  type ParseRunReport,
  type ParseRunRequest,
  type WidgetValidator,
} from './demo-seed';
