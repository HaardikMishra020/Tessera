import { Module, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PlatformTenantsController } from './platform-tenants.controller';
import { TenantMiddleware } from './tenant.middleware';
import { TenantResolver } from './tenant-resolver.service';
import { TenantsController } from './tenants.controller';
import { TenantsService } from './tenants.service';

@Module({
  imports: [AuthModule],
  providers: [TenantResolver, TenantsService],
  controllers: [TenantsController, PlatformTenantsController],
  exports: [TenantResolver, TenantsService],
})
export class TenantsModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(TenantMiddleware).exclude('health').forRoutes('*path');
  }
}
