import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { EntityTypesController } from './entity-types.controller';
import { EntityTypesService } from './entity-types.service';

@Module({
  imports: [AuthModule],
  providers: [EntityTypesService],
  controllers: [EntityTypesController],
  exports: [EntityTypesService],
})
export class EntityTypesModule {}
