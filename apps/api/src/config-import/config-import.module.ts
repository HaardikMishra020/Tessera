import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ConfigModule } from '../config/config.module';
import { EntityTypesModule } from '../entity-types/entity-types.module';
import { SemanticModule } from '../semantic/semantic.module';
import { ConfigImportController } from './config-import.controller';
import { ConfigImportService } from './config-import.service';

/**
 * The configuration import (Spec 09, T9.1): many entity types, definitions and configuration
 * objects in one transaction, each written through the service a single save uses.
 */
@Module({
  imports: [AuthModule, ConfigModule, EntityTypesModule, SemanticModule],
  providers: [ConfigImportService],
  controllers: [ConfigImportController],
})
export class ConfigImportModule {}
