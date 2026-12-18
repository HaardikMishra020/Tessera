import { eq, inArray } from 'drizzle-orm';
import { rolePermissions, roles, userRoles, users } from '../schema';
import type { TenantTransaction } from '../tenant-scope';

export interface RoleRow {
  id: string;
  name: string;
  isSystem: boolean;
  permissions: string[];
}

/** A user as the API returns it: never the password hash. */
export interface UserRow {
  id: string;
  email: string;
  status: 'invited' | 'active' | 'disabled';
  roles: { id: string; name: string }[];
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Users, roles and their links for one tenant (R1.12, R1.36). Row-level security scopes every
 * query to the transaction's tenant; tenant_id is still written so the WITH CHECK policy can refuse
 * a mismatch. Password hashes never leave this class; sign-in reads them in AuthService.
 */
export class IdentityRepository {
  constructor(
    private readonly tx: TenantTransaction,
    private readonly tenantId: string,
  ) {}

  async listRoles(): Promise<RoleRow[]> {
    const roleRows = await this.tx.select().from(roles).orderBy(roles.name);
    if (roleRows.length === 0) return [];
    const perms = await this.tx
      .select({ roleId: rolePermissions.roleId, permission: rolePermissions.permission })
      .from(rolePermissions)
      .where(
        inArray(
          rolePermissions.roleId,
          roleRows.map((r) => r.id),
        ),
      );
    return roleRows.map((r) => ({
      id: r.id,
      name: r.name,
      isSystem: r.isSystem,
      permissions: perms
        .filter((p) => p.roleId === r.id)
        .map((p) => p.permission)
        .sort(),
    }));
  }

  async rolesByIds(ids: readonly string[]): Promise<{ id: string; name: string }[]> {
    if (ids.length === 0) return [];
    return this.tx
      .select({ id: roles.id, name: roles.name })
      .from(roles)
      .where(inArray(roles.id, [...ids]));
  }

  /** Creates the role or marks the existing one as a system role, then resets its permission set. */
  async upsertSystemRole(name: string, permissions: readonly string[]): Promise<string> {
    const [role] = await this.tx
      .insert(roles)
      .values({ tenantId: this.tenantId, name, isSystem: true })
      .onConflictDoUpdate({ target: [roles.tenantId, roles.name], set: { isSystem: true } })
      .returning({ id: roles.id });
    if (!role) throw new Error(`could not upsert role ${name}`);
    await this.tx.delete(rolePermissions).where(eq(rolePermissions.roleId, role.id));
    if (permissions.length > 0) {
      await this.tx.insert(rolePermissions).values(
        permissions.map((permission) => ({
          tenantId: this.tenantId,
          roleId: role.id,
          permission,
        })),
      );
    }
    return role.id;
  }

  async listUsers(onlyId?: string): Promise<UserRow[]> {
    const userRows = await this.tx
      .select({
        id: users.id,
        email: users.email,
        status: users.status,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .where(onlyId === undefined ? undefined : eq(users.id, onlyId))
      .orderBy(users.email);
    if (userRows.length === 0) return [];
    const links = await this.tx
      .select({ userId: userRoles.userId, roleId: roles.id, name: roles.name })
      .from(userRoles)
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(
        inArray(
          userRoles.userId,
          userRows.map((u) => u.id),
        ),
      );
    return userRows.map((u) => ({
      ...u,
      roles: links
        .filter((l) => l.userId === u.id)
        .map((l) => ({ id: l.roleId, name: l.name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    }));
  }

  async userById(id: string): Promise<UserRow | null> {
    const [row] = await this.listUsers(id);
    return row ?? null;
  }

  async userExists(email: string): Promise<boolean> {
    const [row] = await this.tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    return row !== undefined;
  }

  /** Creates the user, or resets an existing one's password hash and activates it (seed semantics). */
  async upsertUser(email: string, passwordHash: string): Promise<{ id: string; email: string }> {
    const [row] = await this.tx
      .insert(users)
      .values({ tenantId: this.tenantId, email, passwordHash, status: 'active' })
      .onConflictDoUpdate({
        target: [users.tenantId, users.email],
        set: { passwordHash, status: 'active', updatedAt: new Date() },
      })
      .returning({ id: users.id, email: users.email });
    if (!row) throw new Error(`could not upsert user ${email}`);
    return row;
  }

  async insertUser(email: string, passwordHash: string): Promise<{ id: string; email: string }> {
    const [row] = await this.tx
      .insert(users)
      .values({ tenantId: this.tenantId, email, passwordHash, status: 'active' })
      .returning({ id: users.id, email: users.email });
    if (!row) throw new Error(`could not insert user ${email}`);
    return row;
  }

  async addUserRole(userId: string, roleId: string): Promise<void> {
    await this.tx
      .insert(userRoles)
      .values({ tenantId: this.tenantId, userId, roleId })
      .onConflictDoNothing();
  }

  /** Replaces the user's roles with exactly the given set. */
  async setUserRoles(userId: string, roleIds: readonly string[]): Promise<void> {
    await this.tx.delete(userRoles).where(eq(userRoles.userId, userId));
    if (roleIds.length > 0) {
      await this.tx
        .insert(userRoles)
        .values(roleIds.map((roleId) => ({ tenantId: this.tenantId, userId, roleId })));
    }
  }

  async currentRoleIds(userId: string): Promise<string[]> {
    const rows = await this.tx
      .select({ roleId: userRoles.roleId })
      .from(userRoles)
      .where(eq(userRoles.userId, userId));
    return rows.map((r) => r.roleId).sort();
  }
}
