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
import type { ConfigObjectKind } from '@tessera/db';
import { Ctx } from '../common/decorators';
import {
  ConfigService,
  type ConfigObjectSummary,
  type ConfigObjectView,
  type ConfigState,
  type ConfigVersionView,
} from './config.service';

/** URL segment per kind: /config/pages, /config/menus, /config/filter-sets, /config/fx-rates. */
const KINDS: Record<string, ConfigObjectKind> = {
  pages: 'page',
  menus: 'menu',
  'filter-sets': 'filter_set',
  'fx-rates': 'fx_rates',
};

function kindOf(segment: string): ConfigObjectKind {
  const kind = KINDS[segment];
  if (!kind)
    throw new ValidationError('Unknown configuration kind', [
      { path: 'kind', message: 'use pages, menus, filter-sets or fx-rates' },
    ]);
  return kind;
}

function stateOf(state: string | undefined): ConfigState {
  if (state === undefined || state === 'published') return 'published';
  if (state === 'draft') return 'draft';
  throw new ValidationError('Unknown state', [
    { path: 'state', message: 'use draft or published' },
  ]);
}

/** `?version=` is optional; when given it must be a positive integer (or 0 for an object that does not exist yet). */
function versionOf(version: string | undefined): number | null {
  if (version === undefined) return null;
  const v = Number(version);
  if (!Number.isInteger(v) || v < 0)
    throw new ValidationError('Invalid version', [
      { path: 'version', message: 'the draft version you edited' },
    ]);
  return v;
}

@Controller('config')
export class ConfigController {
  constructor(@Inject(ConfigService) private readonly service: ConfigService) {}

  @Get(':kind')
  list(@Ctx() ctx: TenantContext, @Param('kind') kind: string): Promise<ConfigObjectSummary[]> {
    return this.service.list(ctx, kindOf(kind));
  }

  /** The published document; `?state=draft` previews the draft (R1.32); `?visible=true` filters a menu (R1.35). */
  @Get(':kind/:key')
  get(
    @Ctx() ctx: TenantContext,
    @Param('kind') kind: string,
    @Param('key') key: string,
    @Query('state') state: string | undefined,
    @Query('visible') visible: string | undefined,
  ): Promise<ConfigObjectView> {
    return this.service.get(ctx, kindOf(kind), key, {
      state: stateOf(state),
      visible: visible === 'true',
    });
  }

  @Get(':kind/:key/history')
  history(
    @Ctx() ctx: TenantContext,
    @Param('kind') kind: string,
    @Param('key') key: string,
  ): Promise<ConfigVersionView[]> {
    return this.service.history(ctx, kindOf(kind), key);
  }

  @Put(':kind/:key')
  save(
    @Ctx() ctx: TenantContext,
    @Param('kind') kind: string,
    @Param('key') key: string,
    @Query('version') version: string | undefined,
    @Body() body: unknown,
  ): Promise<ConfigObjectView> {
    return this.service.save(ctx, kindOf(kind), key, body, versionOf(version));
  }

  @Post(':kind/:key/publish')
  @HttpCode(200)
  publish(
    @Ctx() ctx: TenantContext,
    @Param('kind') kind: string,
    @Param('key') key: string,
  ): Promise<ConfigObjectView> {
    return this.service.publish(ctx, kindOf(kind), key);
  }

  @Post(':kind/:key/rollback')
  @HttpCode(200)
  rollback(
    @Ctx() ctx: TenantContext,
    @Param('kind') kind: string,
    @Param('key') key: string,
    @Body() body: unknown,
  ): Promise<ConfigObjectView> {
    return this.service.rollback(ctx, kindOf(kind), key, body);
  }

  @Delete(':kind/:key')
  @HttpCode(204)
  async remove(
    @Ctx() ctx: TenantContext,
    @Param('kind') kind: string,
    @Param('key') key: string,
  ): Promise<void> {
    await this.service.remove(ctx, kindOf(kind), key);
  }
}
