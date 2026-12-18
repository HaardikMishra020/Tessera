import { Body, Controller, Delete, Get, Inject, Param, Post, Put, Query } from '@nestjs/common';
import type { ConnectorTestResult } from '@tessera/connector-sdk';
import type { TenantContext } from '@tessera/core';
import type { ConnectorRunRow } from '@tessera/db';
import { Ctx } from '../common/decorators';
import type { AiPreview } from '../parsers/ai-preview';
import { ParsersService, type MappingPreview, type ParserView } from '../parsers/parsers.service';
import {
  SourcesService,
  type ConnectorView,
  type DataSourceView,
  type RunRequested,
} from './sources.service';

function limitOf(raw: string | undefined, fallback: number, max: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
}

/** Spec 02 section 5.3. Every route needs `sources.manage`; the services check it. */
@Controller()
export class SourcesController {
  constructor(
    @Inject(SourcesService) private readonly sources: SourcesService,
    @Inject(ParsersService) private readonly parsers: ParsersService,
  ) {}

  @Get('connectors')
  connectors(@Ctx() ctx: TenantContext): Promise<ConnectorView[]> {
    return this.sources.listConnectors(ctx);
  }

  @Get('sources')
  list(@Ctx() ctx: TenantContext): Promise<DataSourceView[]> {
    return this.sources.list(ctx);
  }

  @Post('sources')
  create(@Ctx() ctx: TenantContext, @Body() body: unknown): Promise<DataSourceView> {
    return this.sources.create(ctx, body);
  }

  /** Body `{ connector, config }` for an unsaved configuration, or `{ sourceId }` for a saved source. */
  @Post('sources/test')
  test(@Ctx() ctx: TenantContext, @Body() body: unknown): Promise<ConnectorTestResult> {
    return this.sources.test(ctx, body);
  }

  @Get('sources/:id')
  get(@Ctx() ctx: TenantContext, @Param('id') id: string): Promise<DataSourceView> {
    return this.sources.get(ctx, id);
  }

  @Put('sources/:id')
  update(
    @Ctx() ctx: TenantContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<DataSourceView> {
    return this.sources.update(ctx, id, body);
  }

  @Delete('sources/:id')
  async delete(@Ctx() ctx: TenantContext, @Param('id') id: string): Promise<{ ok: true }> {
    await this.sources.delete(ctx, id);
    return { ok: true };
  }

  @Put('sources/:id/schedule')
  schedule(
    @Ctx() ctx: TenantContext,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<DataSourceView> {
    return this.sources.setSchedule(ctx, id, body);
  }

  @Post('sources/:id/run')
  run(@Ctx() ctx: TenantContext, @Param('id') id: string): Promise<RunRequested> {
    return this.sources.run(ctx, id);
  }

  @Get('sources/:id/runs')
  runs(
    @Ctx() ctx: TenantContext,
    @Param('id') id: string,
    @Query('limit') limit: string | undefined,
  ): Promise<ConnectorRunRow[]> {
    return this.sources.listRuns(ctx, id, limitOf(limit, 20, 200));
  }

  @Get('sources/:id/parser')
  async parser(
    @Ctx() ctx: TenantContext,
    @Param('id') id: string,
  ): Promise<{ parser: ParserView | null }> {
    return { parser: await this.parsers.getBySource(ctx, id) };
  }

  @Put('sources/:id/parser')
  saveParser(
    @Ctx() ctx: TenantContext,
    @Param('id') id: string,
    @Query('version') version: string | undefined,
    @Body() body: unknown,
  ): Promise<{ parser: ParserView; preview: MappingPreview | null }> {
    const v = version === undefined ? null : Number(version);
    return this.parsers.saveBySource(ctx, id, body, v !== null && Number.isInteger(v) ? v : null);
  }

  @Post('sources/:id/parser/preview')
  previewParser(
    @Ctx() ctx: TenantContext,
    @Param('id') id: string,
    @Query('runId') runId: string | undefined,
    @Body() body: unknown,
  ): Promise<MappingPreview | AiPreview> {
    return this.parsers.previewBySource(ctx, id, body, runId ?? null);
  }

  /** Replay the raw records of one run of this source (or the whole source) through the current parser. */
  @Post('sources/:id/runs/:runId/replay')
  replay(
    @Ctx() ctx: TenantContext,
    @Param('id') id: string,
    @Param('runId') runId: string,
    @Query('wholeSource') wholeSource: string | undefined,
  ): ReturnType<ParsersService['replay']> {
    return this.parsers.replay(ctx, runId, wholeSource === 'true', id);
  }
}
