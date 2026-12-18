import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ConfigModule } from '../config/config.module';
import { ParsersModule } from '../parsers/parsers.module';
import { AssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';

/**
 * AI configuration generation (Spec 06, T6.4). The gateway comes from the global AiModule and the
 * loaded modules from the global ModuleRegistryModule; page checks and mapping previews go through
 * the configuration and parser services a human save uses. AssistantService is exported for the
 * approval queue (T6.5).
 */
@Module({
  imports: [AuthModule, ConfigModule, ParsersModule],
  providers: [AssistantService],
  controllers: [AssistantController],
  exports: [AssistantService],
})
export class AssistantModule {}
