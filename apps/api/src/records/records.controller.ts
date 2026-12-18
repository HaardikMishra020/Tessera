import { Body, Controller, Get, Inject, Param, Post, Query } from '@nestjs/common';
import type { TenantContext } from '@tessera/core';
import { Ctx } from '../common/decorators';
import { RecordsService, type RecordPage } from './records.service';

function bounded(value: string | undefined, fallback: number, max: number): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) return fallback;
  return Math.min(n, max);
}

@Controller('entity-types/:key/records')
export class RecordsController {
  constructor(@Inject(RecordsService) private readonly service: RecordsService) {}

  @Get()
  list(
    @Ctx() ctx: TenantContext,
    @Param('key') key: string,
    @Query('limit') limit: string | undefined,
    @Query('offset') offset: string | undefined,
  ): Promise<RecordPage> {
    return this.service.list(ctx, key, bounded(limit, 50, 500), bounded(offset, 0, 1_000_000));
  }

  @Get('rejected')
  rejected(
    @Ctx() ctx: TenantContext,
    @Param('key') key: string,
    @Query('limit') limit: string | undefined,
  ): Promise<unknown[]> {
    return this.service.listRejected(ctx, key, bounded(limit, 50, 500));
  }

  @Post()
  write(
    @Ctx() ctx: TenantContext,
    @Param('key') key: string,
    @Body() body: unknown,
  ): ReturnType<RecordsService['write']> {
    return this.service.write(ctx, key, body);
  }
}
