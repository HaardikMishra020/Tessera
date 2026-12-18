import { Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import type { TenantContext } from '@tessera/core';
import { Ctx } from '../common/decorators';
import {
  ModulesService,
  type EnabledModulesView,
  type ModuleEnableResult,
  type ModuleView,
} from './modules.service';

/** Modules per tenant (Spec 06, section 5.3). */
@Controller('modules')
export class ModulesController {
  constructor(@Inject(ModulesService) private readonly modules: ModulesService) {}

  /** Every loaded module with its state for the tenant and what it contributes; `modules.manage`. */
  @Get()
  list(@Ctx() ctx: TenantContext): Promise<ModuleView[]> {
    return this.modules.list(ctx);
  }

  /** The tenant's enabled modules and the contribution keys it may not use; any signed-in user. */
  @Get('enabled')
  enabled(@Ctx() ctx: TenantContext): Promise<EnabledModulesView> {
    return this.modules.enabled(ctx);
  }

  @Post(':key/enable')
  @HttpCode(200)
  enable(@Ctx() ctx: TenantContext, @Param('key') key: string): Promise<ModuleEnableResult> {
    return this.modules.enable(ctx, key);
  }

  @Post(':key/disable')
  @HttpCode(200)
  disable(@Ctx() ctx: TenantContext, @Param('key') key: string): Promise<ModuleView> {
    return this.modules.disable(ctx, key);
  }
}
