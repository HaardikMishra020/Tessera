import {
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ValidationError, type TenantContext } from '@tessera/core';
import type { ConnectorRunRow } from '@tessera/db';
import { Ctx } from '../common/decorators';
import {
  MAX_UPLOAD_BYTES,
  UploadsService,
  type UploadedFile as Uploaded,
  type UploadResult,
} from './uploads.service';

@Controller()
export class UploadsController {
  constructor(@Inject(UploadsService) private readonly service: UploadsService) {}

  /** multipart/form-data with one `file` part. */
  @Post('entity-types/:key/uploads')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } }))
  upload(
    @Ctx() ctx: TenantContext,
    @Param('key') key: string,
    @UploadedFile() file: Uploaded | undefined,
  ): Promise<UploadResult> {
    if (!file)
      throw new ValidationError('A file part named "file" is required', [
        { path: 'file', message: 'missing' },
      ]);
    return this.service.upload(ctx, key, file);
  }

  @Get('entity-types/:key/uploads')
  list(
    @Ctx() ctx: TenantContext,
    @Param('key') key: string,
    @Query('limit') limit: string | undefined,
  ): Promise<ConnectorRunRow[]> {
    const n = Number(limit);
    return this.service.listRuns(ctx, key, Number.isInteger(n) && n > 0 ? Math.min(n, 200) : 20);
  }

  @Get('uploads/:runId')
  run(@Ctx() ctx: TenantContext, @Param('runId') runId: string): Promise<ConnectorRunRow> {
    return this.service.run(ctx, runId);
  }
}
