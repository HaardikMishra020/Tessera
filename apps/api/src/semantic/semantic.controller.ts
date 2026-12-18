import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ValidationError, type TenantContext } from '@tessera/core';
import type { SemanticDefinitionKind } from '@tessera/db';
import type { SemanticCatalog } from '@tessera/semantic';
import { Ctx } from '../common/decorators';
import { SemanticService, type DefinitionView, type QueryResult } from './semantic.service';

const KINDS: Record<string, SemanticDefinitionKind> = {
  dimensions: 'dimension',
  metrics: 'metric',
};

function kindOf(segment: string): SemanticDefinitionKind {
  const kind = KINDS[segment];
  if (!kind)
    throw new ValidationError('Unknown definition kind', [
      { path: 'kind', message: 'use dimensions or metrics' },
    ]);
  return kind;
}

@Controller('semantic')
export class SemanticController {
  constructor(@Inject(SemanticService) private readonly service: SemanticService) {}

  @Get('model')
  model(@Ctx() ctx: TenantContext): ReturnType<SemanticService['model']> {
    return this.service.model(ctx);
  }

  /** What a query builder may offer this caller (R4.6). */
  @Get('catalog')
  catalog(@Ctx() ctx: TenantContext): Promise<SemanticCatalog> {
    return this.service.catalog(ctx);
  }

  @Get('definitions')
  listAll(@Ctx() ctx: TenantContext): Promise<DefinitionView[]> {
    return this.service.list(ctx);
  }

  @Get('definitions/:kind')
  list(@Ctx() ctx: TenantContext, @Param('kind') kind: string): Promise<DefinitionView[]> {
    return this.service.list(ctx, kindOf(kind));
  }

  @Put('definitions/:kind/:key')
  save(
    @Ctx() ctx: TenantContext,
    @Param('kind') kind: string,
    @Param('key') key: string,
    @Query('version') version: string | undefined,
    @Body() body: unknown,
  ): Promise<DefinitionView> {
    const v = version === undefined ? null : Number(version);
    return this.service.save(
      ctx,
      kindOf(kind),
      key,
      body,
      v !== null && Number.isInteger(v) ? v : null,
    );
  }

  @Delete('definitions/:kind/:key')
  @HttpCode(204)
  async remove(
    @Ctx() ctx: TenantContext,
    @Param('kind') kind: string,
    @Param('key') key: string,
  ): Promise<void> {
    await this.service.remove(ctx, kindOf(kind), key);
  }

  /** The one data endpoint widgets use. `?explain=true` adds the SQL that ran (gate evidence). */
  @Post('query')
  @HttpCode(200)
  query(
    @Ctx() ctx: TenantContext,
    @Query('explain') explain: string | undefined,
    @Body() body: unknown,
  ): Promise<QueryResult> {
    return this.service.query(ctx, body, { explain: explain === 'true' });
  }
}
