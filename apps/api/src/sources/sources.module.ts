import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ParsersModule } from '../parsers/parsers.module';
import { FilesController } from './files.controller';
import { FilesService } from './files.service';
import { SourcesController } from './sources.controller';
import { SourcesService } from './sources.service';

/** Data sources, connectors, file uploads and the parser-per-source routes (Spec 02 and 03, section 5.3). */
@Module({
  imports: [AuthModule, ParsersModule],
  providers: [SourcesService, FilesService],
  controllers: [SourcesController, FilesController],
  exports: [SourcesService],
})
export class SourcesModule {}
