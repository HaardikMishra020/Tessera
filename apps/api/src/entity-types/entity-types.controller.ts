import { Body, Controller, Delete, Get, Inject, Param, Post, Put, Query } from '@nestjs/common';
import type { TenantContext } from '@tessera/core';
import { ValidationError } from '@tessera/core';
import type { EntityTypeRow } from '@tessera/db';
import { Ctx } from '../common/decorators';
import { EntityTypesService } from './entity-types.service';

type EntityTypeView = Omit<EntityTypeRow, 'tenantId'>;
const view = (r: EntityTypeRow): EntityTypeView => ({
  id: r.id,
  key: r.key,
  definition: r.definition,
  version: r.version,
  status: r.status,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

@Controller('entity-types')
export class EntityTypesController {
  constructor(@Inject(EntityTypesService) private readonly service: EntityTypesService) {}

  @Get('archetypes')
  archetypes(): ReturnType<EntityTypesService['listArchetypes']> {
    return this.service.listArchetypes();
  }

  @Get()
  async list(@Ctx() ctx: TenantContext): Promise<EntityTypeView[]> {
    return (await this.service.list(ctx)).map(view);
  }

  @Get(':key')
  async get(@Ctx() ctx: TenantContext, @Param('key') key: string): Promise<EntityTypeView> {
    return view(await this.service.get(ctx, key));
  }

  @Post()
  async create(@Ctx() ctx: TenantContext, @Body() body: unknown): Promise<EntityTypeView> {
    return view(await this.service.create(ctx, body));
  }

  @Put(':key')
  async update(
    @Ctx() ctx: TenantContext,
    @Param('key') key: string,
    @Query('version') version: string | undefined,
    @Body() body: unknown,
  ): Promise<EntityTypeView> {
    const expected = Number(version);
    if (!Number.isInteger(expected) || expected < 1)
      throw new ValidationError('version query parameter is required', [
        { path: 'version', message: 'the version you edited' },
      ]);
    return view(await this.service.update(ctx, key, body, expected));
  }

  @Delete(':key')
  async archive(@Ctx() ctx: TenantContext, @Param('key') key: string): Promise<{ ok: true }> {
    await this.service.archive(ctx, key);
    return { ok: true };
  }
}
