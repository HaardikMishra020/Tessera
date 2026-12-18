import { eq, sql as rawSql } from 'drizzle-orm';
import { CORE_PERMISSIONS, SYSTEM_ROLE_PERMISSIONS } from '@tessera/core';
import type { Database } from './client';
import { IdentityRepository } from './repositories/identity';
import { tenantRouting, tenants } from './schema';
import { tenantScope, type TenantTransaction } from './tenant-scope';

/** A tenant slug is the first DNS label of the tenant's host (R1.6): lower case, 1 to 63 characters. */
export const TENANT_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The roles every tenant starts with (R1.12). Tenant Admin holds every core permission. */
export const DEFAULT_ROLE_PERMISSIONS: Readonly<Record<string, readonly string[]>> = {
  'Tenant Admin': CORE_PERMISSIONS.map((p) => p.key),
  Editor: SYSTEM_ROLE_PERMISSIONS.Editor,
  Viewer: SYSTEM_ROLE_PERMISSIONS.Viewer,
};

export interface ProvisionUser {
  email: string;
  /** Already hashed with `hashPassword` from @tessera/core. */
  passwordHash: string;
  /** One of the default role names, 'Tenant Admin', 'Editor' or 'Viewer'. */
  roleName: string;
}

export interface ProvisionTenantInput {
  slug: string;
  name: string;
  users: readonly ProvisionUser[];
  /** Runs inside the same transaction after the tenant exists, for the caller's audit row. */
  afterProvision?: (tx: TenantTransaction, tenant: ProvisionedTenant) => Promise<void>;
}

export interface ProvisionedTenant {
  id: string;
  slug: string;
  name: string;
  created: boolean;
  roles: Record<string, string>;
  users: { id: string; email: string }[];
}

/**
 * Creates or refreshes a tenant: the `tenants` row, its routing row, its records partition
 * (`app.ensure_records_partition`), the default roles with their permission sets, and the given
 * users with their roles. Idempotent: an existing tenant keeps its id, role permissions are reset to
 * the defaults, and existing users get the given password hash and status active.
 *
 * Shared by the seed script and the platform API (`POST /platform/tenants`) so both create the same
 * tenant. Everything runs in one transaction through the application role: platform tables first,
 * then the tenant-scoped rows inside `tenantScope`.
 */
export async function provisionTenant(
  db: Database,
  input: ProvisionTenantInput,
): Promise<ProvisionedTenant> {
  if (!TENANT_SLUG_PATTERN.test(input.slug))
    throw new Error(`provisionTenant: invalid tenant slug "${input.slug}"`);
  return db.transaction(async (outer) => {
    const [existing] = await outer
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.slug, input.slug))
      .limit(1);
    const [tenant] = await outer
      .insert(tenants)
      .values({ slug: input.slug, name: input.name })
      .onConflictDoUpdate({ target: tenants.slug, set: { name: input.name } })
      .returning({ id: tenants.id, slug: tenants.slug, name: tenants.name });
    if (!tenant) throw new Error(`provisionTenant: could not upsert tenant ${input.slug}`);
    await outer.insert(tenantRouting).values({ tenantId: tenant.id }).onConflictDoNothing();
    await outer.execute(rawSql`SELECT app.ensure_records_partition(${tenant.id}::uuid)`);

    return tenantScope(outer, { tenantId: tenant.id }, async (tx) => {
      const identity = new IdentityRepository(tx, tenant.id);
      const roles: Record<string, string> = {};
      for (const [roleName, permissions] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
        roles[roleName] = await identity.upsertSystemRole(roleName, permissions);
      }
      const users: { id: string; email: string }[] = [];
      for (const user of input.users) {
        const roleId = roles[user.roleName];
        if (!roleId) throw new Error(`provisionTenant: unknown role ${user.roleName}`);
        const row = await identity.upsertUser(user.email, user.passwordHash);
        await identity.addUserRole(row.id, roleId);
        users.push({ id: row.id, email: row.email });
      }
      const provisioned: ProvisionedTenant = {
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.name,
        created: !existing,
        roles,
        users,
      };
      if (input.afterProvision) await input.afterProvision(tx, provisioned);
      return provisioned;
    });
  });
}
