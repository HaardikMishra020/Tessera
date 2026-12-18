import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ParsersModule } from '../parsers/parsers.module';
import { SourcesController } from './sources.controller';
import { SourcesService } from './sources.service';

/** Data sources, connectors and the parser-per-source routes (Spec 02, section 5.3). */
@Module({
  imports: [AuthModule, ParsersModule],
  providers: [SourcesService],
  controllers: [SourcesController],
  exports: [SourcesService],
})
export class SourcesModule {}
