import { Inject, Injectable } from '@nestjs/common';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  type PermissionDefinition,
  type PermissionRegistry,
  type TenantContext,
} from '@tessera/core';
import { PgAuditWriter, RoleRepository, tenantScope, type DatabaseHandle } from '@tessera/db';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service';
import { DATABASE } from '../database/database.module';

const roleName = z
  .string()
  .trim()
  .min(1, 'name is required')
  .max(100, 'name is at most 100 characters');
const permissionList = z.array(z.string().min(1).max(200)).max(500);

export const createRoleSchema = z.object({ name: roleName, permissions: permissionList });
export const updateRoleSchema = z
  .object({ name: roleName.optional(), permissions: permissionList.optional() })
  .refine((v) => v.name !== undefined || v.permissions !== undefined, {
    message: 'give name, permissions or both',
  });

export interface PermissionView {
  key: string;
  description: string;
}

/** Registered permissions of one owner: 'core' or a module key. */
export interface PermissionGroup {
  owner: string;
  permissions: PermissionView[];
}

export interface RoleDetailView {
  id: string;
  name: string;
  isSystem: boolean;
  permissions: string[];
  userCount: number;
}

function issuesOf(error: z.ZodError): { path: string; message: string }[] {
  return error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
}

const uuid = z.string().uuid();

/**
 * Custom roles and the permission listing (R5.6 to R5.11). Every route needs `roles.manage`; every
 * change is audited with the permissions before and after, in the same transaction. Sessions resolve
 * permissions from role rows on each request (AuthService.authenticate), so a change applies to the
 * role's users on their next request with no cache to invalidate (R5.11).
 */
@Injectable()
export class RolesService {
  private readonly registry: PermissionRegistry;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(AuthService) auth: AuthService,
  ) {
    this.registry = auth.registry;
  }

  /**
   * The permissions a role in this tenant may carry: the one place that decides it, for the listing
   * and for validation alike. Per-tenant module enablement (T6.1) filters here, taking the tenant
   * as a parameter; both callers already hold the TenantContext.
   */
  grantablePermissions(): PermissionDefinition[] {
    return this.registry.list();
  }

  listPermissions(ctx: TenantContext): PermissionGroup[] {
    this.registry.require(ctx, 'roles.manage');
    const groups = new Map<string, PermissionView[]>();
    for (const p of this.grantablePermissions()) {
      const list = groups.get(p.owner) ?? [];
      list.push({ key: p.key, description: p.description });
      groups.set(p.owner, list);
    }
    // Core first, then modules by key; permissions by key within a group.
    return [...groups.entries()]
      .sort(([a], [b]) => (a === 'core' ? -1 : b === 'core' ? 1 : a.localeCompare(b)))
      .map(([owner, permissions]) => ({
        owner,
        permissions: permissions.sort((x, y) => x.key.localeCompare(y.key)),
      }));
  }

  async createRole(ctx: TenantContext, body: unknown): Promise<RoleDetailView> {
    this.registry.require(ctx, 'roles.manage');
    const parsed = createRoleSchema.safeParse(body);
    if (!parsed.success) throw new ValidationError('Invalid role', issuesOf(parsed.error));
    const permissions = this.checkPermissions(ctx, parsed.data.permissions, []);
    const name = parsed.data.name;
    return tenantScope(this.database.db, ctx, async (tx) => {
      const repo = new RoleRepository(tx, ctx.tenantId);
      if (await repo.nameTaken(name)) throw this.nameConflict(name);
      const role = await repo.create(name, permissions);
      await new PgAuditWriter(tx).write(ctx, {
        action: 'roles.create',
        targetType: 'role',
        targetId: role.id,
        after: { name: role.name, permissions: role.permissions },
      });
      return role;
    });
  }

  async updateRole(ctx: TenantContext, id: string, body: unknown): Promise<RoleDetailView> {
    this.registry.require(ctx, 'roles.manage');
    if (!uuid.safeParse(id).success) throw new NotFoundError('Role', id);
    const parsed = updateRoleSchema.safeParse(body);
    if (!parsed.success) throw new ValidationError('Invalid role', issuesOf(parsed.error));
    return tenantScope(this.database.db, ctx, async (tx) => {
      const repo = new RoleRepository(tx, ctx.tenantId);
      const before = await repo.byId(id);
      if (!before) throw new NotFoundError('Role', id);
      const { name } = parsed.data;
      const permissions =
        parsed.data.permissions === undefined
          ? undefined
          : this.checkPermissions(ctx, parsed.data.permissions, before.permissions);
      if (name !== undefined && (await repo.nameTaken(name, id))) throw this.nameConflict(name);
      const after = await repo.update(id, {
        ...(name === undefined ? {} : { name }),
        ...(permissions === undefined ? {} : { permissions }),
      });
      await new PgAuditWriter(tx).write(ctx, {
        action: 'roles.update',
        targetType: 'role',
        targetId: id,
        before: { name: before.name, permissions: before.permissions },
        after: { name: after.name, permissions: after.permissions },
      });
      return after;
    });
  }

  async deleteRole(ctx: TenantContext, id: string): Promise<void> {
    this.registry.require(ctx, 'roles.manage');
    if (!uuid.safeParse(id).success) throw new NotFoundError('Role', id);
    await tenantScope(this.database.db, ctx, async (tx) => {
      const removed = await new RoleRepository(tx, ctx.tenantId).delete(id);
      await new PgAuditWriter(tx).write(ctx, {
        action: 'roles.delete',
        targetType: 'role',
        targetId: id,
        before: { name: removed.name, permissions: removed.permissions },
      });
    });
  }

  /**
   * R5.8: every key must be grantable in this tenant. R5.9: every key the change adds must be held
   * by the acting user; keys the role already carries may stay, and any key may be removed. A
   * platform administrator acting on the tenant holds every registered permission.
   */
  private checkPermissions(
    ctx: TenantContext,
    requested: readonly string[],
    current: readonly string[],
  ): string[] {
    const unique = [...new Set(requested)].sort();
    const grantable = new Set(this.grantablePermissions().map((p) => p.key));
    const unknown = unique.filter((k) => !grantable.has(k));
    if (unknown.length > 0) {
      throw new ValidationError(
        `Unknown permission${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')}`,
        unknown.map((key) => ({
          path: `permissions.${requested.indexOf(key)}`,
          message: `permission ${key} is not registered`,
        })),
      );
    }
    const kept = new Set(current);
    const notHeld = unique.filter((k) => !kept.has(k) && !ctx.permissions.has(k));
    if (notHeld.length > 0) {
      throw new ForbiddenError(
        `You cannot grant ${notHeld.join(', ')}: you do not hold ${notHeld.length > 1 ? 'them' : 'it'}`,
        { reason: 'grant_above_own', permission: notHeld[0], permissions: notHeld },
      );
    }
    return unique;
  }

  private nameConflict(name: string): ConflictError {
    return new ConflictError(`A role named ${name} already exists`, { reason: 'name_taken', name });
  }
}
