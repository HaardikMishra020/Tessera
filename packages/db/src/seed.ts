import { eq } from 'drizzle-orm';
import {
  CORE_PERMISSIONS,
  SYSTEM_ROLE_PERMISSIONS,
  hashPassword,
  systemContext,
} from '@tessera/core';
import type { Sql } from 'postgres';
import type { Database } from './client';
import {
  platformAdmins,
  rolePermissions,
  roles,
  tenantRouting,
  tenants,
  userRoles,
  users,
} from './schema';
import { tenantScope } from './tenant-scope';

export interface SeedOptions {
  platformAdminEmail: string;
  platformAdminPassword: string;
  tenantUserPassword: string;
  tenantSlugs?: readonly string[];
  log?: (line: string) => void;
}

export interface SeedResult {
  tenants: { slug: string; id: string; users: string[] }[];
}

/**
 * R1.3: one platform administrator and the tenants (default tenant-a, tenant-b), each with Tenant
 * Admin, Editor and Viewer roles and an admin and a viewer user. Idempotent: existing rows are kept
 * and their passwords reset to the configured values.
 *
 * Platform rows are written through the maintenance connection; tenant rows go through the
 * application role inside tenantScope(), the same path production code uses.
 */
export async function seed(admin: Sql, app: Database, options: SeedOptions): Promise<SeedResult> {
  const log = options.log ?? (() => undefined);
  const slugs = options.tenantSlugs ?? ['tenant-a', 'tenant-b'];
  const adminHash = await hashPassword(options.platformAdminPassword);
  const userHash = await hashPassword(options.tenantUserPassword);

  await admin`
    INSERT INTO platform_admins (email, password_hash) VALUES (${options.platformAdminEmail}, ${adminHash})
    ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, status = 'active'`;
  log(`platform admin ${options.platformAdminEmail}`);

  const result: SeedResult = { tenants: [] };
  for (const slug of slugs) {
    const name = slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    const [tenant] = await admin<{ id: string }[]>`
      INSERT INTO tenants (slug, name) VALUES (${slug}, ${name})
      ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING id`;
    if (!tenant) throw new Error(`could not upsert tenant ${slug}`);
    await admin`INSERT INTO tenant_routing (tenant_id) VALUES (${tenant.id}) ON CONFLICT DO NOTHING`;
    await admin`SELECT app.ensure_records_partition(${tenant.id}::uuid)`;

    const ctx = systemContext(tenant.id, []);
    const userEmails = await tenantScope(app, ctx, async (tx) => {
      const roleIds: Record<string, string> = {};
      const roleSets: Record<string, readonly string[]> = {
        'Tenant Admin': CORE_PERMISSIONS.map((p) => p.key),
        Editor: SYSTEM_ROLE_PERMISSIONS.Editor,
        Viewer: SYSTEM_ROLE_PERMISSIONS.Viewer,
      };
      for (const [roleName, permissions] of Object.entries(roleSets)) {
        const [role] = await tx
          .insert(roles)
          .values({ tenantId: tenant.id, name: roleName, isSystem: true })
          .onConflictDoUpdate({ target: [roles.tenantId, roles.name], set: { isSystem: true } })
          .returning({ id: roles.id });
        if (!role) throw new Error(`could not upsert role ${roleName}`);
        roleIds[roleName] = role.id;
        await tx.delete(rolePermissions).where(eq(rolePermissions.roleId, role.id));
        await tx
          .insert(rolePermissions)
          .values(
            permissions.map((permission) => ({ tenantId: tenant.id, roleId: role.id, permission })),
          );
      }
      const emails: string[] = [];
      for (const [localPart, roleName] of [
        ['admin', 'Tenant Admin'],
        ['viewer', 'Viewer'],
      ] as const) {
        const email = `${localPart}@${slug}.local`;
        const [user] = await tx
          .insert(users)
          .values({ tenantId: tenant.id, email, passwordHash: userHash, status: 'active' })
          .onConflictDoUpdate({
            target: [users.tenantId, users.email],
            set: { passwordHash: userHash, status: 'active' },
          })
          .returning({ id: users.id });
        if (!user) throw new Error(`could not upsert user ${email}`);
        const roleId = roleIds[roleName];
        if (!roleId) throw new Error(`missing role ${roleName}`);
        await tx
          .insert(userRoles)
          .values({ tenantId: tenant.id, userId: user.id, roleId })
          .onConflictDoNothing();
        emails.push(email);
      }
      return emails;
    });
    log(`tenant ${slug}: ${userEmails.join(', ')}`);
    result.tenants.push({ slug, id: tenant.id, users: userEmails });
  }
  return result;
}

// Referenced for type completeness of the schema import; keeps tree-shaking honest in tsup builds.
void platformAdmins;
void tenantRouting;
void tenants;
