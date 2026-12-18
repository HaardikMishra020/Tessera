import { Controller, Get, Inject, Query } from '@nestjs/common';
import type { TenantContext } from '@tessera/core';
import { Ctx, PlatformOnly } from '../common/decorators';
import {
  AiUsageService,
  type PlatformAiUsageView,
  type TenantAiUsageView,
} from './ai-usage.service';

/** The acting tenant's AI usage for a month (R3.25); `audit.view`. */
@Controller('ai/usage')
export class AiUsageController {
  constructor(@Inject(AiUsageService) private readonly service: AiUsageService) {}

  /** `?month=YYYY-MM`, default the current UTC month. */
  @Get()
  usage(
    @Ctx() ctx: TenantContext,
    @Query('month') month: string | undefined,
  ): Promise<TenantAiUsageView> {
    return this.service.tenantUsage(ctx, month);
  }
}

/** Every tenant's AI usage for a month (R3.25); platform administrators only. */
@PlatformOnly()
@Controller('platform/ai-usage')
export class PlatformAiUsageController {
  constructor(@Inject(AiUsageService) private readonly service: AiUsageService) {}

  @Get()
  usage(@Query('month') month: string | undefined): Promise<PlatformAiUsageView> {
    return this.service.platformUsage(month);
  }
}
