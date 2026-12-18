import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ParsersController } from './parsers.controller';
import { ParsersService } from './parsers.service';

@Module({
  imports: [AuthModule],
  providers: [ParsersService],
  controllers: [ParsersController],
  exports: [ParsersService],
})
export class ParsersModule {}
