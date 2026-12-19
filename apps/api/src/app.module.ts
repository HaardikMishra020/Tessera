import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AiModule } from './ai/ai.module';
import { AiUsageModule } from './ai-usage/ai-usage.module';
import { AssistantModule } from './assistant/assistant.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { ConfigModule } from './config/config.module';
import { ConfigImportModule } from './config-import/config-import.module';
import { DomainErrorFilter } from './common/domain-error.filter';
import { DatabaseModule } from './database/database.module';
import { EntityTypesModule } from './entity-types/entity-types.module';
import { HealthModule } from './health/health.module';
import { ModuleRegistryModule } from './tenant-modules/module-registry.module';
import { ModulesModule } from './tenant-modules/modules.module';
import { OnboardingModule } from './onboarding/onboarding.module';
import { ParsersModule } from './parsers/parsers.module';
import { QueueModule } from './queue/job-queue';
import { RecordsModule } from './records/records.module';
import { ReviewModule } from './review/review.module';
import { QueryCacheModule } from './semantic/query-cache';
import { SemanticModule } from './semantic/semantic.module';
import { ConnectorsModule } from './sources/connectors.module';
import { SourcesModule } from './sources/sources.module';
import { StorageModule } from './storage/storage.module';
import { UploadsModule } from './uploads/uploads.module';
import { TenantsModule } from './tenants/tenants.module';
import { UsersModule } from './users/users.module';

/**
 * Root module. Feature modules are added by the tasks of each spec. ModuleRegistryModule loads the
 * modules named in TESSERA_MODULES (ADR 0009); ConnectorsModule registers their connectors and
 * ModulesModule their permissions, and enables them per tenant (Spec 06). Controllers are active only in
 * this process; queue processors only in apps/worker.
 */
@Module({
  imports: [
    DatabaseModule,
    AiModule,
    QueueModule,
    StorageModule,
    QueryCacheModule,
    ModuleRegistryModule,
    ConnectorsModule,
    TenantsModule,
    AuthModule,
    EntityTypesModule,
    RecordsModule,
    ReviewModule,
    UploadsModule,
    ParsersModule,
    SourcesModule,
    SemanticModule,
    ConfigModule,
    ConfigImportModule,
    UsersModule,
    AuditModule,
    ModulesModule,
    OnboardingModule,
    AssistantModule,
    AiUsageModule,
    HealthModule,
  ],
  providers: [{ provide: APP_FILTER, useClass: DomainErrorFilter }],
})
export class AppModule {}
