import { and, count, eq, inArray, ne, sql } from 'drizzle-orm';
import { ConflictError, NotFoundError } from '@tessera/core';
import { rolePermissions, roles, userRoles } from '../schema';
import type { TenantTransaction } from '../tenant-scope';

/** A role with its permission keys and the number of users who hold it. */
export interface RoleDetailRow {
  id: string;
  name: string;
  isSystem: boolean;
  permissions: string[];
  userCount: number;
}

export interface RolePatch {
  name?: string;
  permissions?: readonly string[];
}

/**
 * Custom roles of one tenant (R5.6, R5.7). Row-level security scopes every query to the
 * transaction's tenant. System roles (Tenant Admin, Editor, Viewer) are read-only here: only the
 * seed and tenant provisioning change them, through IdentityRepository.upsertSystemRole.
 */
export class RoleRepository {
  constructor(
    private readonly tx: TenantTransaction,
    private readonly tenantId: string,
  ) {}

  async list(onlyId?: string): Promise<RoleDetailRow[]> {
    const roleRows = await this.tx
      .select({ id: roles.id, name: roles.name, isSystem: roles.isSystem })
      .from(roles)
      .where(onlyId === undefined ? undefined : eq(roles.id, onlyId))
      .orderBy(roles.name);
    if (roleRows.length === 0) return [];
    const ids = roleRows.map((r) => r.id);
    const perms = await this.tx
      .select({ roleId: rolePermissions.roleId, permission: rolePermissions.permission })
      .from(rolePermissions)
      .where(inArray(rolePermissions.roleId, ids));
    const holders = await this.tx
      .select({ roleId: userRoles.roleId, n: count() })
      .from(userRoles)
      .where(inArray(userRoles.roleId, ids))
      .groupBy(userRoles.roleId);
    return roleRows.map((r) => ({
      ...r,
      permissions: perms
        .filter((p) => p.roleId === r.id)
        .map((p) => p.permission)
        .sort(),
      userCount: holders.find((h) => h.roleId === r.id)?.n ?? 0,
    }));
  }

  async byId(id: string): Promise<RoleDetailRow | null> {
    const [row] = await this.list(id);
    return row ?? null;
  }

  /** Role names are unique per tenant, compared without regard to case. */
  async nameTaken(name: string, exceptId?: string): Promise<boolean> {
    const [row] = await this.tx
      .select({ id: roles.id })
      .from(roles)
      .where(
        and(
          sql`lower(${roles.name}) = lower(${name})`,
          exceptId === undefined ? undefined : ne(roles.id, exceptId),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async create(name: string, permissions: readonly string[]): Promise<RoleDetailRow> {
    const [role] = await this.tx
      .insert(roles)
      .values({ tenantId: this.tenantId, name, isSystem: false })
      .returning({ id: roles.id });
    if (!role) throw new Error(`could not insert role ${name}`);
    await this.writePermissions(role.id, permissions);
    return this.mustGet(role.id);
  }

  /** Renames the role and/or replaces its permission set. Refuses system roles. */
  async update(id: string, patch: RolePatch): Promise<RoleDetailRow> {
    await this.mustBeCustom(id);
    if (patch.name !== undefined) {
      await this.tx.update(roles).set({ name: patch.name }).where(eq(roles.id, id));
    }
    if (patch.permissions !== undefined) {
      await this.tx.delete(rolePermissions).where(eq(rolePermissions.roleId, id));
      await this.writePermissions(id, patch.permissions);
    }
    return this.mustGet(id);
  }

  /** Deletes a custom role no user holds. Refuses system roles and roles still held. */
  async delete(id: string): Promise<RoleDetailRow> {
    const role = await this.mustBeCustom(id);
    if (role.userCount > 0) {
      throw new ConflictError(
        `Role ${role.name} is held by ${role.userCount} user(s); remove it from them first`,
        { reason: 'role_in_use', roleId: id, userCount: role.userCount },
      );
    }
    await this.tx.delete(roles).where(eq(roles.id, id));
    return role;
  }

  private async mustGet(id: string): Promise<RoleDetailRow> {
    const role = await this.byId(id);
    if (!role) throw new NotFoundError('Role', id);
    return role;
  }

  private async mustBeCustom(id: string): Promise<RoleDetailRow> {
    const role = await this.mustGet(id);
    if (role.isSystem) {
      throw new ConflictError(`Role ${role.name} is a system role and is read-only`, {
        reason: 'system_role',
        roleId: id,
      });
    }
    return role;
  }

  private async writePermissions(roleId: string, permissions: readonly string[]): Promise<void> {
    const unique = [...new Set(permissions)];
    if (unique.length === 0) return;
    await this.tx
      .insert(rolePermissions)
      .values(unique.map((permission) => ({ tenantId: this.tenantId, roleId, permission })));
  }
}
