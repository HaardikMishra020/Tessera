import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put } from '@nestjs/common';
import type { TenantContext } from '@tessera/core';
import { Ctx } from '../common/decorators';
import { RolesService, type PermissionGroup, type RoleDetailView } from './roles.service';

/** Custom roles and the permission registry listing (T5.1, R5.6 to R5.11). `GET /roles` lives in UsersController. */
@Controller()
export class RolesController {
  constructor(@Inject(RolesService) private readonly service: RolesService) {}

  /** Registered permissions grouped by owner ('core' first, then module keys). */
  @Get('permissions')
  listPermissions(@Ctx() ctx: TenantContext): Promise<PermissionGroup[]> {
    return this.service.listPermissions(ctx);
  }

  /** `{ name, permissions }`. */
  @Post('roles')
  createRole(@Ctx() ctx: TenantContext, @Body() body: unknown): Promise<RoleDetailView> {
    return this.service.createRole(ctx, body);
  }

  /** `{ name?, permissions? }`; permissions replaces the whole set. */
  @Put('roles/:id')
  updateRole(
    @Ctx() ctx: TenantContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<RoleDetailView> {
    return this.service.updateRole(ctx, id, body);
  }

  @Delete('roles/:id')
  @HttpCode(204)
  deleteRole(@Ctx() ctx: TenantContext, @Param('id') id: string): Promise<void> {
    return this.service.deleteRole(ctx, id);
  }
}
