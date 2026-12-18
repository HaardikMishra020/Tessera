import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { RecordLineageController } from './lineage.controller';
import { RecordLineageService } from './lineage.service';
import { RecordsController } from './records.controller';
import { RecordsService } from './records.service';

@Module({
  imports: [AuthModule],
  providers: [RecordsService, RecordLineageService],
  controllers: [RecordsController, RecordLineageController],
  exports: [RecordsService],
})
export class RecordsModule {}
