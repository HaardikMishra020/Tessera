import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ConfigController } from './config.controller';
import { ConfigService } from './config.service';
import {
  passThroughWidgetOptionsValidator,
  WIDGET_OPTIONS_VALIDATOR,
} from './widget-options-validator';

/**
 * Configuration objects: pages, menus and filter sets with draft and published versions (T1.12).
 * `WIDGET_OPTIONS_VALIDATOR` is the seam for the widget registry: override the provider to
 * validate each widget's options against its widget type's schema (R1.31).
 */
@Module({
  imports: [AuthModule],
  providers: [
    ConfigService,
    { provide: WIDGET_OPTIONS_VALIDATOR, useValue: passThroughWidgetOptionsValidator },
  ],
  controllers: [ConfigController],
  exports: [ConfigService, WIDGET_OPTIONS_VALIDATOR],
})
export class ConfigModule {}
