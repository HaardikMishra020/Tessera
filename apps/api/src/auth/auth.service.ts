import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gt, inArray, isNull } from 'drizzle-orm';
import {
  createCoreRegistry,
  createTenantContext,
  NotFoundError,
  UnauthenticatedError,
  verifyPassword,
  type PermissionRegistry,
  type TenantContext,
} from '@tessera/core';
import { PgAuditWriter, schema, tenantScope, type DatabaseHandle } from '@tessera/db';
import type { ResolvedTenant } from '../common/request-state';
import { DATABASE } from '../database/database.module';

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export interface IssuedSession {
  token: string;
  expiresAt: Date;
}

export interface TenantPrincipal {
  ctx: TenantContext;
  user: { id: string; email: string; sessionId: string };
}

export interface PlatformPrincipal {
  admin: { id: string; email: string; sessionId: string };
  actingTenantId: string | null;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function newToken(): string {
  return randomBytes(32).toString('base64url');
}

/**
 * Email and password sign-in with opaque, revocable sessions (R1.11). Tenant sessions are looked up
 * inside the tenant's scope, so a token issued on another tenant's host is simply not found (R1.7).
 */
@Injectable()
export class AuthService {
  readonly registry: PermissionRegistry = createCoreRegistry();

  constructor(@Inject(DATABASE) private readonly database: DatabaseHandle) {}

  async signIn(tenantId: string, email: string, password: string): Promise<IssuedSession> {
    const system = createTenantContext({ tenantId, actorType: 'system' });
    const issued = await tenantScope(this.database.db, system, async (tx) => {
      const [user] = await tx
        .select({
          id: schema.users.id,
          passwordHash: schema.users.passwordHash,
          status: schema.users.status,
        })
        .from(schema.users)
        .where(eq(schema.users.email, email.trim().toLowerCase()))
        .limit(1);
      const ok = user?.passwordHash ? await verifyPassword(user.passwordHash, password) : false;
      if (!user || !ok || user.status !== 'active') return null;
      const token = newToken();
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
      const [session] = await tx
        .insert(schema.sessions)
        .values({ tenantId, userId: user.id, tokenHash: hashToken(token), expiresAt })
        .returning({ id: schema.sessions.id });
      const actor = createTenantContext({ tenantId, actorType: 'user', actorId: user.id });
      await new PgAuditWriter(tx).write(actor, {
        action: 'auth.sign_in',
        targetType: 'session',
        targetId: session?.id ?? null,
      });
      return { token, expiresAt };
    });
    if (issued) return issued;
    // The refusal is the only thing recorded (R1.13), in its own transaction so it survives the throw.
    await tenantScope(this.database.db, system, (tx) =>
      new PgAuditWriter(tx).write(system, {
        action: 'auth.sign_in_failed',
        targetType: 'user',
        targetId: null,
        after: { email },
      }),
    );
    throw new UnauthenticatedError('Invalid email or password');
  }

  async authenticate(tenantId: string, token: string): Promise<TenantPrincipal | null> {
    const system = createTenantContext({ tenantId, actorType: 'system' });
    return tenantScope(this.database.db, system, async (tx) => {
      const [row] = await tx
        .select({
          sessionId: schema.sessions.id,
          userId: schema.users.id,
          email: schema.users.email,
          status: schema.users.status,
        })
        .from(schema.sessions)
        .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
        .where(
          and(
            eq(schema.sessions.tokenHash, hashToken(token)),
            isNull(schema.sessions.revokedAt),
            gt(schema.sessions.expiresAt, new Date()),
          ),
        )
        .limit(1);
      if (!row || row.status !== 'active') return null;
      const permissions = await this.permissionsOf(tx, row.userId);
      await tx
        .update(schema.sessions)
        .set({ lastSeenAt: new Date() })
        .where(eq(schema.sessions.id, row.sessionId));
      const ctx = createTenantContext({
        tenantId,
        actorType: 'user',
        actorId: row.userId,
        permissions,
      });
      return { ctx, user: { id: row.userId, email: row.email, sessionId: row.sessionId } };
    });
  }

  async signOut(ctx: TenantContext, sessionId: string): Promise<void> {
    await tenantScope(this.database.db, ctx, async (tx) => {
      await tx
        .update(schema.sessions)
        .set({ revokedAt: new Date() })
        .where(eq(schema.sessions.id, sessionId));
      await new PgAuditWriter(tx).write(ctx, {
        action: 'auth.sign_out',
        targetType: 'session',
        targetId: sessionId,
      });
    });
  }

  /** Revoke every session of a user (password change, deactivation). */
  async revokeAll(ctx: TenantContext, userId: string): Promise<number> {
    return tenantScope(this.database.db, ctx, async (tx) => {
      const rows = await tx
        .update(schema.sessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(schema.sessions.userId, userId), isNull(schema.sessions.revokedAt)))
        .returning({ id: schema.sessions.id });
      await new PgAuditWriter(tx).write(ctx, {
        action: 'auth.revoke_all',
        targetType: 'user',
        targetId: userId,
        after: { sessions: rows.length },
      });
      return rows.length;
    });
  }

  private async permissionsOf(
    tx: Parameters<Parameters<typeof tenantScope>[2]>[0],
    userId: string,
  ): Promise<string[]> {
    const roleRows = await tx
      .select({ roleId: schema.userRoles.roleId })
      .from(schema.userRoles)
      .where(eq(schema.userRoles.userId, userId));
    const roleIds = roleRows.map((r) => r.roleId);
    if (roleIds.length === 0) return [];
    const perms = await tx
      .select({ permission: schema.rolePermissions.permission })
      .from(schema.rolePermissions)
      .where(inArray(schema.rolePermissions.roleId, roleIds));
    return [...new Set(perms.map((p) => p.permission))].filter((p) =>
      this.registry.isRegistered(p),
    );
  }

  // Platform administrators: no tenant scope; platform_sessions carries no row-level security.

  async platformSignIn(email: string, password: string): Promise<IssuedSession> {
    const db = this.database.db;
    const [admin] = await db
      .select({
        id: schema.platformAdmins.id,
        passwordHash: schema.platformAdmins.passwordHash,
        status: schema.platformAdmins.status,
      })
      .from(schema.platformAdmins)
      .where(eq(schema.platformAdmins.email, email.trim().toLowerCase()))
      .limit(1);
    const ok = admin ? await verifyPassword(admin.passwordHash, password) : false;
    if (!admin || !ok || admin.status !== 'active')
      throw new UnauthenticatedError('Invalid email or password');
    const token = newToken();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    await db
      .insert(schema.platformSessions)
      .values({ adminId: admin.id, tokenHash: hashToken(token), expiresAt });
    return { token, expiresAt };
  }

  async authenticatePlatform(token: string): Promise<PlatformPrincipal | null> {
    const [row] = await this.database.db
      .select({
        sessionId: schema.platformSessions.id,
        adminId: schema.platformAdmins.id,
        email: schema.platformAdmins.email,
        status: schema.platformAdmins.status,
        actingTenantId: schema.platformSessions.actingTenantId,
      })
      .from(schema.platformSessions)
      .innerJoin(
        schema.platformAdmins,
        eq(schema.platformAdmins.id, schema.platformSessions.adminId),
      )
      .where(
        and(
          eq(schema.platformSessions.tokenHash, hashToken(token)),
          isNull(schema.platformSessions.revokedAt),
          gt(schema.platformSessions.expiresAt, new Date()),
        ),
      )
      .limit(1);
    if (!row || row.status !== 'active') return null;
    return {
      admin: { id: row.adminId, email: row.email, sessionId: row.sessionId },
      actingTenantId: row.actingTenantId,
    };
  }

  /** The tenant a platform session acts on, for the request state and `/auth/me`. Platform table, no scope. */
  async tenantById(id: string): Promise<ResolvedTenant | null> {
    const [row] = await this.database.db
      .select({
        id: schema.tenants.id,
        slug: schema.tenants.slug,
        name: schema.tenants.name,
        status: schema.tenants.status,
      })
      .from(schema.tenants)
      .where(eq(schema.tenants.id, id))
      .limit(1);
    return row ?? null;
  }

  /** R1.14: choose the tenant a platform administrator acts on. Audited inside that tenant. */
  async actAs(
    principal: PlatformPrincipal,
    tenantSlug: string,
  ): Promise<{ tenantId: string; slug: string; name: string }> {
    const db = this.database.db;
    const [tenant] = await db
      .select({ id: schema.tenants.id, slug: schema.tenants.slug, name: schema.tenants.name })
      .from(schema.tenants)
      .where(eq(schema.tenants.slug, tenantSlug))
      .limit(1);
    if (!tenant) throw new NotFoundError('Tenant', tenantSlug);
    await db
      .update(schema.platformSessions)
      .set({ actingTenantId: tenant.id })
      .where(eq(schema.platformSessions.id, principal.admin.sessionId));
    const ctx = this.platformContext(principal.admin.id, tenant.id);
    await tenantScope(db, ctx, (tx) =>
      new PgAuditWriter(tx).write(ctx, {
        action: 'auth.platform_act_as',
        targetType: 'tenant',
        targetId: tenant.id,
        after: { admin: principal.admin.email },
      }),
    );
    return { tenantId: tenant.id, slug: tenant.slug, name: tenant.name };
  }

  async platformSignOut(sessionId: string): Promise<void> {
    await this.database.db
      .update(schema.platformSessions)
      .set({ revokedAt: new Date() })
      .where(eq(schema.platformSessions.id, sessionId));
  }

  /** A platform administrator acting on a tenant holds every registered permission. */
  platformContext(adminId: string, tenantId: string): TenantContext {
    return createTenantContext({
      tenantId,
      actorType: 'platform_admin',
      actorId: adminId,
      permissions: this.registry.list().map((p) => p.key),
    });
  }
}
