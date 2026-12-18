import { Module, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { TenantMiddleware } from './tenant.middleware';
import { TenantResolver } from './tenant-resolver.service';
import { TenantsController } from './tenants.controller';

@Module({
  providers: [TenantResolver],
  controllers: [TenantsController],
  exports: [TenantResolver],
})
export class TenantsModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(TenantMiddleware).exclude('health').forRoutes('*path');
  }
}
