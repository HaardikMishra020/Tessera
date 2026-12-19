import { Body, Controller, Get, Inject, Post, Req, Res } from '@nestjs/common';
import { ForbiddenError, UnauthenticatedError, ValidationError } from '@tessera/core';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { clearSessionCookie, setSessionCookie } from '../common/cookies';
import { AnySession, PlatformOnly, Public } from '../common/decorators';
import { stateOf } from '../common/request-state';
import { AuthService } from './auth.service';

const credentials = z.object({
  email: z.string().email().max(320),
  password: z.string().min(1).max(1024),
});
const actAs = z.object({ tenantSlug: z.string().min(1).max(63) });

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new ValidationError(
      'Invalid request body',
      result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  }
  return result.data;
}

@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Public()
  @Post('sign-in')
  async signIn(
    @Req() req: Request,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ ok: true }> {
    const state = stateOf(req);
    if (state.platformHost || !state.tenant)
      throw new ForbiddenError('Tenant sign-in happens on a tenant host');
    const { email, password } = parse(credentials, body);
    const session = await this.auth.signIn(state.tenant.id, email, password);
    setSessionCookie(res, session.token, session.expiresAt);
    return { ok: true };
  }

  /**
   * Ends whatever session the cookie names and always clears the cookie: a tenant session, a platform
   * session with or without an acting tenant, or one that has already expired.
   */
  @AnySession()
  @Post('sign-out')
  async signOut(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ ok: true }> {
    const state = stateOf(req);
    if (state.platformAdmin) await this.auth.platformSignOut(state.platformAdmin.sessionId);
    else if (state.ctx && state.user) await this.auth.signOut(state.ctx, state.user.sessionId);
    clearSessionCookie(res);
    return { ok: true };
  }

  /** Who am I, on which tenant, with which permissions. */
  @Get('me')
  me(@Req() req: Request): {
    tenant: { id: string; slug: string; name: string } | null;
    actor: { type: string; id: string | null; email: string | null };
    permissions: string[];
  } {
    const state = stateOf(req);
    const ctx = state.ctx;
    if (!ctx) throw new UnauthenticatedError();
    const email = state.user?.email ?? state.platformAdmin?.email ?? null;
    return {
      tenant: state.tenant
        ? { id: state.tenant.id, slug: state.tenant.slug, name: state.tenant.name }
        : null,
      actor: { type: ctx.actorType, id: ctx.actorId, email },
      permissions: [...ctx.permissions].sort(),
    };
  }

  @Public()
  @Post('platform/sign-in')
  async platformSignIn(
    @Req() req: Request,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ ok: true }> {
    if (!stateOf(req).platformHost)
      throw new ForbiddenError('Platform sign-in happens on the platform host');
    const { email, password } = parse(credentials, body);
    const session = await this.auth.platformSignIn(email, password);
    setSessionCookie(res, session.token, session.expiresAt);
    return { ok: true };
  }

  @PlatformOnly()
  @Post('platform/act-as')
  async platformActAs(
    @Req() req: Request,
    @Body() body: unknown,
  ): Promise<{ tenantId: string; slug: string; name: string }> {
    const state = stateOf(req);
    if (!state.platformAdmin) throw new UnauthenticatedError();
    const { tenantSlug } = parse(actAs, body);
    return this.auth.actAs(
      { admin: state.platformAdmin, actingTenantId: state.ctx?.tenantId ?? null },
      tenantSlug,
    );
  }

  @PlatformOnly()
  @Get('platform/me')
  platformMe(@Req() req: Request): {
    admin: { id: string; email: string };
    actingTenantId: string | null;
  } {
    const state = stateOf(req);
    if (!state.platformAdmin) throw new UnauthenticatedError();
    return {
      admin: { id: state.platformAdmin.id, email: state.platformAdmin.email },
      actingTenantId: state.ctx?.tenantId ?? null,
    };
  }
}
