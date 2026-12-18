import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { TenantsModule } from '../tenants/tenants.module';
import { OnboardingController, PlatformOnboardingController } from './onboarding.controller';
import { OnboardingService } from './onboarding.service';

/**
 * The onboarding checklist (Spec 05, T5.3). The module registry comes from the global
 * ModuleRegistryModule; the tenant list from TenantsModule.
 */
@Module({
  imports: [AuthModule, TenantsModule],
  providers: [OnboardingService],
  controllers: [OnboardingController, PlatformOnboardingController],
})
export class OnboardingModule {}
