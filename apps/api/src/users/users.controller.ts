import { Body, Controller, Get, Inject, Param, Post, Put } from '@nestjs/common';
import type { TenantContext } from '@tessera/core';
import { Ctx } from '../common/decorators';
import { UsersService, type RoleView, type UserView } from './users.service';

@Controller()
export class UsersController {
  constructor(@Inject(UsersService) private readonly service: UsersService) {}

  @Get('users')
  listUsers(@Ctx() ctx: TenantContext): Promise<UserView[]> {
    return this.service.listUsers(ctx);
  }

  /** `{ email, password, roleIds }`. Creating with a password is this increment's "invite". */
  @Post('users')
  createUser(@Ctx() ctx: TenantContext, @Body() body: unknown): Promise<UserView> {
    return this.service.createUser(ctx, body);
  }

  /** `{ roleIds }` replaces the user's roles. */
  @Put('users/:id/roles')
  setRoles(
    @Ctx() ctx: TenantContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<UserView> {
    return this.service.setRoles(ctx, id, body);
  }

  @Get('roles')
  listRoles(@Ctx() ctx: TenantContext): Promise<RoleView[]> {
    return this.service.listRoles(ctx);
  }
}
