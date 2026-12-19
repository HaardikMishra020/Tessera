import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ForbiddenError, UnauthenticatedError } from '@tessera/core';
import type { Request } from 'express';
import { readCookie, SESSION_COOKIE } from '../common/cookies';
import { ANY_SESSION, IS_PUBLIC, PLATFORM_ONLY } from '../common/decorators';
import { stateOf } from '../common/request-state';
import { AuthService } from './auth.service';

/**
 * Global guard. On a tenant host the cookie must name a live session of that tenant; on the platform
 * host it must name a platform session, whose acting tenant becomes the TenantContext (R1.7, R1.14)
 * and is attached as `state.tenant`, so `/auth/me` and every tenant-scoped route answer for the
 * acting tenant exactly as they would on its own host (the admin console relies on this, T1.15).
 * An `@AnySession()` route (sign-out) is let through in every state: with a platform session that has
 * no acting tenant, and with a missing, expired or revoked cookie, so it can always clear the cookie.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const platformOnly = this.reflector.getAllAndOverride<boolean>(PLATFORM_ONLY, targets) === true;
    const anySession = this.reflector.getAllAndOverride<boolean>(ANY_SESSION, targets) === true;
    const req = context.switchToHttp().getRequest<Request>();
    const state = stateOf(req);
    const token = readCookie(req, SESSION_COOKIE);
    if (!token) {
      if (anySession) return true;
      throw new UnauthenticatedError();
    }

    if (state.platformHost) {
      const principal = await this.auth.authenticatePlatform(token);
      if (!principal) {
        if (anySession) return true;
        throw new UnauthenticatedError('Session expired or revoked');
      }
      state.platformAdmin = principal.admin;
      if (principal.actingTenantId) {
        state.ctx = this.auth.platformContext(principal.admin.id, principal.actingTenantId);
        state.tenant = await this.auth.tenantById(principal.actingTenantId);
      } else if (!platformOnly && !anySession)
        throw new ForbiddenError('Choose a tenant to act on first');
      return true;
    }
    if (platformOnly) throw new ForbiddenError('Platform administrators only');
    if (!state.tenant) {
      if (anySession) return true;
      throw new UnauthenticatedError();
    }
    const principal = await this.auth.authenticate(state.tenant.id, token);
    if (!principal) {
      if (anySession) return true;
      throw new UnauthenticatedError('Session expired or revoked');
    }
    state.ctx = principal.ctx;
    state.user = principal.user;
    return true;
  }
}
