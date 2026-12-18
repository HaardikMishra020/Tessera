import { Module } from '@nestjs/common';
import type { LoadedModule } from '@tessera/core';
import { AuthModule } from '../auth/auth.module';
import { LOADED_MODULES } from '../tenant-modules/module-registry.module';
import { ConfigController } from './config.controller';
import { ConfigService } from './config.service';
import { moduleWidgetValidator, WIDGET_OPTIONS_VALIDATOR } from './widget-options-validator';

/**
 * Configuration objects: pages, menus and filter sets with draft and published versions (T1.12).
 * `WIDGET_OPTIONS_VALIDATOR` validates each widget's options and query against its widget type
 * (R1.31): the core types plus those of the loaded modules (Spec 06, R6.2). `LOADED_MODULES` comes
 * from the global module registry module.
 */
@Module({
  imports: [AuthModule],
  providers: [
    ConfigService,
    {
      provide: WIDGET_OPTIONS_VALIDATOR,
      inject: [LOADED_MODULES],
      useFactory: (loaded: LoadedModule[]) => moduleWidgetValidator(loaded.map((m) => m.manifest)),
    },
  ],
  controllers: [ConfigController],
  exports: [ConfigService, WIDGET_OPTIONS_VALIDATOR],
})
export class ConfigModule {}
