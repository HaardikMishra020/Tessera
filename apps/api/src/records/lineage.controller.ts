import { Controller, Get, Inject, Param, StreamableFile } from '@nestjs/common';
import type { TenantContext } from '@tessera/core';
import { Ctx } from '../common/decorators';
import { attachmentDisposition } from './lineage-file';
import { RecordLineageService, type RecordLineage } from './lineage.service';

/** Record lineage (R2.24): where a typed record came from, and the stored file behind it. */
@Controller('entity-types/:key/records/:id/lineage')
export class RecordLineageController {
  constructor(@Inject(RecordLineageService) private readonly service: RecordLineageService) {}

  @Get()
  lineage(
    @Ctx() ctx: TenantContext,
    @Param('key') key: string,
    @Param('id') id: string,
  ): Promise<RecordLineage> {
    return this.service.lineage(ctx, key, id);
  }

  @Get('raw/:rawRecordId/file')
  async file(
    @Ctx() ctx: TenantContext,
    @Param('key') key: string,
    @Param('id') id: string,
    @Param('rawRecordId') rawRecordId: string,
  ): Promise<StreamableFile> {
    const file = await this.service.file(ctx, key, id, rawRecordId);
    return new StreamableFile(Buffer.from(file.body), {
      type: file.contentType,
      disposition: attachmentDisposition(file.name),
      length: file.body.byteLength,
    });
  }
}
