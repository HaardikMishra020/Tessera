import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ConfigModule } from '../config/config.module';
import { ModulesController } from './modules.controller';
import { ModulesService } from './modules.service';

/**
 * Enable and disable modules per tenant (Spec 06, T6.1). The loaded modules and the
 * TenantModuleRegistry come from the global ModuleRegistryModule. ModulesService is exported for
 * the roles screen, which lists `permissionsForTenant`.
 */
@Module({
  imports: [AuthModule, ConfigModule],
  providers: [ModulesService],
  controllers: [ModulesController],
  exports: [ModulesService],
})
export class ModulesModule {}
