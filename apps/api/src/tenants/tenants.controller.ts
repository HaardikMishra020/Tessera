import { Controller, Get, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '../common/decorators';
import { stateOf } from '../common/request-state';

@Controller('tenant')
export class TenantsController {
  /** The tenant the current host names. Used by the web app's proxy to render the 404 page. */
  @Public()
  @Get()
  current(@Req() req: Request): { slug: string; name: string } | { platform: true } {
    const state = stateOf(req);
    if (state.platformHost) return { platform: true };
    const t = state.tenant;
    if (!t) throw new Error('tenant middleware did not run');
    return { slug: t.slug, name: t.name };
  }
}
