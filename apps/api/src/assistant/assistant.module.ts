import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ConfigModule } from '../config/config.module';
import { EntityTypesModule } from '../entity-types/entity-types.module';
import { ParsersModule } from '../parsers/parsers.module';
import { SemanticModule } from '../semantic/semantic.module';
import { AssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';
import { ProposalReviewService } from './proposal-review.service';

/**
 * AI configuration generation (Spec 06, T6.4) and its approval queue (T6.5). The gateway comes
 * from the global AiModule and the loaded modules from the global ModuleRegistryModule; page checks
 * and mapping previews go through the configuration and parser services a human save uses, and an
 * approval writes through the entity type, semantic, configuration and parser services.
 */
@Module({
  imports: [AuthModule, ConfigModule, EntityTypesModule, ParsersModule, SemanticModule],
  providers: [AssistantService, ProposalReviewService],
  controllers: [AssistantController],
  exports: [AssistantService],
})
export class AssistantModule {}
