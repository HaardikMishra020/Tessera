import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ModulesModule } from '../tenant-modules/modules.module';
import { RolesController } from './roles.controller';
import { RolesService } from './roles.service';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

/** Users and roles of the acting tenant (T1.15, R1.36; custom roles T5.1). */
@Module({
  imports: [AuthModule, ModulesModule],
  providers: [UsersService, RolesService],
  controllers: [UsersController, RolesController],
  exports: [UsersService, RolesService],
})
export class UsersModule {}
