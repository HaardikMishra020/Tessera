import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { SemanticController } from './semantic.controller';
import { SemanticService } from './semantic.service';

@Module({
  imports: [AuthModule],
  providers: [SemanticService],
  controllers: [SemanticController],
  exports: [SemanticService],
})
export class SemanticModule {}
