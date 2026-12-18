import { Module } from '@nestjs/common';
import { HealthModule } from './health/health.module';

/**
 * Root module. Feature modules (tenants, auth, entity-types, records, uploads, semantic, config, admin)
 * are added by the tasks of Spec 01. Controllers are active only in this process; queue processors
 * only in apps/worker.
 */
@Module({ imports: [HealthModule] })
export class AppModule {}
