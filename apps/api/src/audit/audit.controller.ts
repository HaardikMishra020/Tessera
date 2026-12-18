import { Controller, Get, Inject, Query } from '@nestjs/common';
import type { TenantContext } from '@tessera/core';
import { Ctx } from '../common/decorators';
import { AuditService, MAX_AUDIT_PAGE, type AuditPage } from './audit.service';

function bounded(value: string | undefined, fallback: number, max: number): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) return fallback;
  return Math.min(n, max);
}

@Controller('audit')
export class AuditController {
  constructor(@Inject(AuditService) private readonly service: AuditService) {}

  /** `?limit=&offset=`, newest first. */
  @Get()
  list(
    @Ctx() ctx: TenantContext,
    @Query('limit') limit: string | undefined,
    @Query('offset') offset: string | undefined,
  ): Promise<AuditPage> {
    const size = bounded(limit, 50, MAX_AUDIT_PAGE);
    return this.service.list(ctx, size === 0 ? 50 : size, bounded(offset, 0, 1_000_000));
  }
}
