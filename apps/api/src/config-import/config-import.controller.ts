import { Body, Controller, HttpCode, Inject, Post, Query } from '@nestjs/common';
import type { TenantContext } from '@tessera/core';
import type { ImportReport } from '@tessera/schemas';
import { Ctx } from '../common/decorators';
import { ConfigImportService, dryRunOf, modeOf } from './config-import.service';

/**
 * `POST /config/import?mode=create|replace&dryRun=true|false` (Spec 09, R9.17 to R9.25). The
 * configuration controller's routes under `config/` have a kind and a key, so this two-segment
 * path never reaches them.
 */
@Controller('config/import')
export class ConfigImportController {
  constructor(@Inject(ConfigImportService) private readonly service: ConfigImportService) {}

  @Post()
  @HttpCode(200)
  import(
    @Ctx() ctx: TenantContext,
    @Query('mode') mode: string | undefined,
    @Query('dryRun') dryRun: string | undefined,
    @Body() body: unknown,
  ): Promise<ImportReport> {
    return this.service.import(ctx, body, { mode: modeOf(mode), dryRun: dryRunOf(dryRun) });
  }
}
