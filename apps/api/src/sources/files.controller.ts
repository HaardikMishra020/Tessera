import {
  Controller,
  Get,
  Inject,
  Param,
  Post,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { AnyFilesInterceptor } from '@nestjs/platform-express';
import type { TenantContext } from '@tessera/core';
import { Ctx } from '../common/decorators';
import { boundedMemoryStorage } from './file-intake-storage';
import {
  FILE_RETAIN_BYTES,
  FilesService,
  MAX_FILES_PER_UPLOAD,
  type FileUploadResult,
  type IncomingUpload,
  type SourceDocumentView,
} from './files.service';

/** Spec 03 section 5.3: files for a source whose connector accepts them. Needs `sources.manage`. */
@Controller()
export class FilesController {
  constructor(@Inject(FilesService) private readonly files: FilesService) {}

  /** multipart/form-data with one or more file parts (any field name, `files` by convention). */
  @Post('sources/:id/files')
  @UseInterceptors(
    AnyFilesInterceptor({
      storage: boundedMemoryStorage(FILE_RETAIN_BYTES),
      limits: { files: MAX_FILES_PER_UPLOAD },
    }),
  )
  upload(
    @Ctx() ctx: TenantContext,
    @Param('id') id: string,
    @UploadedFiles() files: IncomingUpload[] | undefined,
  ): Promise<FileUploadResult> {
    return this.files.upload(ctx, id, files ?? []);
  }

  /** The documents the source received, newest first, for the parser preview (R3.23). */
  @Get('sources/:id/documents')
  documents(@Ctx() ctx: TenantContext, @Param('id') id: string): Promise<SourceDocumentView[]> {
    return this.files.documents(ctx, id);
  }
}
