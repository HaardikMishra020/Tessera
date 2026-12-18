import { Inject, Injectable } from '@nestjs/common';
import {
  ConflictError,
  ForbiddenError,
  hashPassword,
  NotFoundError,
  ValidationError,
  type PermissionRegistry,
  type TenantContext,
} from '@tessera/core';
import {
  IdentityRepository,
  PgAuditWriter,
  RoleRepository,
  tenantScope,
  type DatabaseHandle,
  type RoleDetailRow,
  type UserRow,
} from '@tessera/db';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service';
import { DATABASE } from '../database/database.module';

/** "Invite" in Spec 01 means creating the user with a password; mail-based invitations arrive with Spec 05. */
export const createUserSchema = z.object({
  email: z.string().email().max(320),
  password: z.string().min(8).max(1024),
  roleIds: z.array(z.string().uuid()).max(50).default([]),
});

export const setRolesSchema = z.object({ roleIds: z.array(z.string().uuid()).max(50) });

export interface UserView {
  id: string;
  email: string;
  status: UserRow['status'];
  roles: { id: string; name: string }[];
  createdAt: string;
  updatedAt: string;
}

/** A role with its permissions and how many users hold it. */
export type RoleView = RoleDetailRow;

function toView(u: UserRow): UserView {
  return {
    id: u.id,
    email: u.email,
    status: u.status,
    roles: u.roles,
    createdAt: u.createdAt.toISOString(),
    updatedAt: u.updatedAt.toISOString(),
  };
}

function issuesOf(error: z.ZodError): { path: string; message: string }[] {
  return error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
}

/**
 * Users and roles of the acting tenant (R1.12, R1.36). Reads need `users.manage` or `roles.manage`;
 * every change needs `users.manage`, is audited in the same transaction, and never returns a
 * password hash.
 */
@Injectable()
export class UsersService {
  private readonly registry: PermissionRegistry;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(AuthService) auth: AuthService,
  ) {
    this.registry = auth.registry;
  }

  async listUsers(ctx: TenantContext): Promise<UserView[]> {
    this.requireAny(ctx, ['users.manage', 'roles.manage']);
    const rows = await tenantScope(this.database.db, ctx, (tx) =>
      new IdentityRepository(tx, ctx.tenantId).listUsers(),
    );
    return rows.map(toView);
  }

  async listRoles(ctx: TenantContext): Promise<RoleView[]> {
    this.requireAny(ctx, ['users.manage', 'roles.manage']);
    return tenantScope(this.database.db, ctx, (tx) => new RoleRepository(tx, ctx.tenantId).list());
  }

  async createUser(ctx: TenantContext, body: unknown): Promise<UserView> {
    this.registry.require(ctx, 'users.manage');
    const parsed = createUserSchema.safeParse(body);
    if (!parsed.success) throw new ValidationError('Invalid user', issuesOf(parsed.error));
    const email = parsed.data.email.trim().toLowerCase();
    const passwordHash = await hashPassword(parsed.data.password);
    return tenantScope(this.database.db, ctx, async (tx) => {
      const identity = new IdentityRepository(tx, ctx.tenantId);
      if (await identity.userExists(email)) throw new ConflictError(`User ${email} already exists`);
      const roleIds = await this.checkRoles(identity, parsed.data.roleIds);
      const created = await identity.insertUser(email, passwordHash);
      await identity.setUserRoles(created.id, roleIds);
      const user = await identity.userById(created.id);
      if (!user) throw new Error('user vanished after insert');
      await new PgAuditWriter(tx).write(ctx, {
        action: 'users.create',
        targetType: 'user',
        targetId: user.id,
        after: { email: user.email, roles: user.roles.map((r) => r.name) },
      });
      return toView(user);
    });
  }

  async setRoles(ctx: TenantContext, userId: string, body: unknown): Promise<UserView> {
    this.registry.require(ctx, 'users.manage');
    const parsed = setRolesSchema.safeParse(body);
    if (!parsed.success) throw new ValidationError('Invalid roles', issuesOf(parsed.error));
    return tenantScope(this.database.db, ctx, async (tx) => {
      const identity = new IdentityRepository(tx, ctx.tenantId);
      const before = await identity.userById(userId);
      if (!before) throw new NotFoundError('User', userId);
      const roleIds = await this.checkRoles(identity, parsed.data.roleIds);
      await identity.setUserRoles(userId, roleIds);
      const after = await identity.userById(userId);
      if (!after) throw new NotFoundError('User', userId);
      await new PgAuditWriter(tx).write(ctx, {
        action: 'users.set_roles',
        targetType: 'user',
        targetId: userId,
        before: { roles: before.roles.map((r) => r.name) },
        after: { roles: after.roles.map((r) => r.name) },
      });
      return toView(after);
    });
  }

  private requireAny(ctx: TenantContext, keys: readonly string[]): void {
    if (keys.some((k) => this.registry.has(ctx, k))) return;
    throw new ForbiddenError(`Missing permission ${keys.join(' or ')}`, {
      permission: keys[0],
      anyOf: keys,
      tenantId: ctx.tenantId,
    });
  }

  /** Every role id must belong to this tenant; duplicates collapse. */
  private async checkRoles(
    identity: IdentityRepository,
    roleIds: readonly string[],
  ): Promise<string[]> {
    const unique = [...new Set(roleIds)];
    const known = new Set((await identity.rolesByIds(unique)).map((r) => r.id));
    const issues = unique
      .map((id, i) => ({ id, i }))
      .filter(({ id }) => !known.has(id))
      .map(({ id, i }) => ({ path: `roleIds.${i}`, message: `no role ${id} in this tenant` }));
    if (issues.length > 0) throw new ValidationError('Unknown roles', issues);
    return unique;
  }
}
