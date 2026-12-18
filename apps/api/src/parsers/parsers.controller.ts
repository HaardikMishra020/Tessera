import { Body, Controller, Get, Inject, Param, Post, Put, Query } from '@nestjs/common';
import type { TenantContext } from '@tessera/core';
import { Ctx } from '../common/decorators';
import { ParsersService, type MappingPreview, type ParserView } from './parsers.service';

@Controller()
export class ParsersController {
  constructor(@Inject(ParsersService) private readonly service: ParsersService) {}

  @Get('entity-types/:key/parser')
  async get(
    @Ctx() ctx: TenantContext,
    @Param('key') key: string,
  ): Promise<{ parser: ParserView | null }> {
    return { parser: await this.service.get(ctx, key) };
  }

  /** Save the mapping; the response carries the preview of the latest upload (R1.23). */
  @Put('entity-types/:key/parser')
  save(
    @Ctx() ctx: TenantContext,
    @Param('key') key: string,
    @Query('version') version: string | undefined,
    @Body() body: unknown,
  ): Promise<{ parser: ParserView; preview: MappingPreview }> {
    const v = version === undefined ? null : Number(version);
    return this.service.save(ctx, key, body, v !== null && Number.isInteger(v) ? v : null);
  }

  @Post('entity-types/:key/parser/preview')
  preview(
    @Ctx() ctx: TenantContext,
    @Param('key') key: string,
    @Query('runId') runId: string | undefined,
    @Body() body: unknown,
  ): Promise<MappingPreview> {
    return this.service.preview(ctx, key, body, runId ?? null);
  }

  /** Replay the raw records of an upload (or of its whole source) through the current parser. */
  @Post('uploads/:runId/replay')
  replay(
    @Ctx() ctx: TenantContext,
    @Param('runId') runId: string,
    @Query('wholeSource') wholeSource: string | undefined,
  ): ReturnType<ParsersService['replay']> {
    return this.service.replay(ctx, runId, wholeSource === 'true');
  }
}
