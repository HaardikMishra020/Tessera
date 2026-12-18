import { Body, Controller, Get, Inject, Post, Req } from '@nestjs/common';
import { UnauthenticatedError } from '@tessera/core';
import type { Request } from 'express';
import { PlatformOnly } from '../common/decorators';
import { stateOf } from '../common/request-state';
import { TenantsService, type CreatedTenant, type TenantView } from './tenants.service';

/** Platform administrators only, on the platform host (R1.14, R1.36). No acting tenant needed. */
@PlatformOnly()
@Controller('platform/tenants')
export class PlatformTenantsController {
  constructor(@Inject(TenantsService) private readonly service: TenantsService) {}

  @Get()
  list(): Promise<TenantView[]> {
    return this.service.list();
  }

  /** `{ slug, name, adminEmail, adminPassword }`: the tenant and its first Tenant Admin. */
  @Post()
  create(@Req() req: Request, @Body() body: unknown): Promise<CreatedTenant> {
    const admin = stateOf(req).platformAdmin;
    if (!admin) throw new UnauthenticatedError();
    return this.service.create({ id: admin.id, email: admin.email }, body);
  }
}
