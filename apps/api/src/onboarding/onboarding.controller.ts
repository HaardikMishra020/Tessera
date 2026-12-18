import { Controller, Delete, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import type { TenantContext } from '@tessera/core';
import { Ctx, PlatformOnly } from '../common/decorators';
import {
  OnboardingService,
  type OnboardingView,
  type TenantOnboardingProgress,
} from './onboarding.service';

/** The onboarding checklist of the acting tenant (Spec 05, R5.1 to R5.5). */
@Controller('onboarding')
export class OnboardingController {
  constructor(@Inject(OnboardingService) private readonly service: OnboardingService) {}

  /** The eight steps with status, counts and links; `users.manage`. */
  @Get()
  view(@Ctx() ctx: TenantContext): Promise<OnboardingView> {
    return this.service.view(ctx);
  }

  /** Marks an optional step (step 6, `modules`) not needed; `modules.manage`. */
  @Post('steps/:key/not-needed')
  @HttpCode(200)
  markNotNeeded(@Ctx() ctx: TenantContext, @Param('key') key: string): Promise<OnboardingView> {
    return this.service.markNotNeeded(ctx, key);
  }

  /** Removes the "not needed" mark; `modules.manage`. */
  @Delete('steps/:key/not-needed')
  unmarkNotNeeded(@Ctx() ctx: TenantContext, @Param('key') key: string): Promise<OnboardingView> {
    return this.service.unmarkNotNeeded(ctx, key);
  }
}

/** Onboarding progress of every tenant for the platform tenant list; platform administrators only. */
@PlatformOnly()
@Controller('platform/onboarding')
export class PlatformOnboardingController {
  constructor(@Inject(OnboardingService) private readonly service: OnboardingService) {}

  @Get()
  progress(): Promise<TenantOnboardingProgress[]> {
    return this.service.progressOfAllTenants();
  }
}
