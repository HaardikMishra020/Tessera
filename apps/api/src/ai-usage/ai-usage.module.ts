import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { TenantsModule } from '../tenants/tenants.module';
import { AiUsageController, PlatformAiUsageController } from './ai-usage.controller';
import { AiUsageService } from './ai-usage.service';

/** AI usage pages (Spec 03, T3.5, R3.25). The gateway comes from the global AiModule. */
@Module({
  imports: [AuthModule, TenantsModule],
  providers: [AiUsageService],
  controllers: [AiUsageController, PlatformAiUsageController],
})
export class AiUsageModule {}
