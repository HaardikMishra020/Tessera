import { Inject, Injectable, type NestMiddleware } from '@nestjs/common';
import { NotFoundError } from '@tessera/core';
import type { NextFunction, Request, Response } from 'express';
import { stateOf } from '../common/request-state';
import { TenantResolver } from './tenant-resolver.service';

/**
 * Resolves the tenant from the request host before any handler runs. Trusts X-Forwarded-Host
 * first because the API sits behind the Next.js proxy in development and a reverse proxy in
 * production; the API must not be reachable directly by browsers in production.
 */
@Injectable()
export class TenantMiddleware implements NestMiddleware {
  constructor(@Inject(TenantResolver) private readonly resolver: TenantResolver) {}

  async use(req: Request, res: Response, next: NextFunction): Promise<void> {
    const forwarded = req.headers['x-forwarded-host'];
    const host = (Array.isArray(forwarded) ? forwarded[0] : forwarded) ?? req.headers.host;
    const state = stateOf(req);
    if (TenantResolver.isPlatformHost(host)) {
      state.platformHost = true;
      next();
      return;
    }
    const slug = TenantResolver.slugFromHost(host);
    const tenant = slug ? await this.resolver.bySlug(slug) : null;
    if (!tenant || tenant.status !== 'active') {
      const err = new NotFoundError('Tenant', slug ?? host ?? '');
      res.status(err.status).json({ error: err.code, message: err.message });
      return;
    }
    state.tenant = tenant;
    next();
  }
}
