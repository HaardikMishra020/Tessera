import { hashPassword } from '@tessera/core';
import type { Sql } from 'postgres';
import type { Database } from './client';
import { provisionTenant } from './tenants';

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

/** `tenant-a` → `Tenant A`. */
export function tenantNameFromSlug(slug: string): string {
  return slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * R1.3: one platform administrator and the tenants (default tenant-a, tenant-b), each with Tenant
 * Admin, Editor and Viewer roles and an admin and a viewer user. Idempotent: existing rows are kept
 * and their passwords reset to the configured values.
 *
 * The platform administrator is written through the maintenance connection; each tenant goes
 * through `provisionTenant` with the application role, the same function the platform API uses.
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
    const tenant = await provisionTenant(app, {
      slug,
      name: tenantNameFromSlug(slug),
      users: [
        { email: `admin@${slug}.local`, passwordHash: userHash, roleName: 'Tenant Admin' },
        { email: `viewer@${slug}.local`, passwordHash: userHash, roleName: 'Viewer' },
      ],
    });
    const emails = tenant.users.map((u) => u.email);
    log(`tenant ${slug}: ${emails.join(', ')}`);
    result.tenants.push({ slug, id: tenant.id, users: emails });
  }
  return result;
}
