import { createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { TenantContext } from '@tessera/core';
import type { Request } from 'express';
import { stateOf } from './request-state';

export const IS_PUBLIC = 'tessera:public';
/** Route needs no session. Tenant resolution from the host still applies. */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC, true);

export const PLATFORM_ONLY = 'tessera:platform-only';
/** Route is served only on the platform host, to signed-in platform administrators. */
export const PlatformOnly = (): MethodDecorator & ClassDecorator =>
  SetMetadata(PLATFORM_ONLY, true);

export const ANY_SESSION = 'tessera:any-session';
/**
 * Route serves whatever session the cookie names, or none: a tenant session, a platform session with
 * or without an acting tenant, or an expired or missing one. Only for routes that must work in every
 * one of those states, such as sign-out; the handler checks `state.user` and `state.platformAdmin`.
 */
export const AnySession = (): MethodDecorator & ClassDecorator => SetMetadata(ANY_SESSION, true);

/** The authenticated TenantContext. Only valid on non-public routes. */
export const Ctx = createParamDecorator(
  (_data: unknown, context: ExecutionContext): TenantContext => {
    const req = context.switchToHttp().getRequest<Request>();
    const ctx = stateOf(req).ctx;
    if (!ctx) throw new Error('Ctx() used on a route without an authenticated context');
    return ctx;
  },
);
