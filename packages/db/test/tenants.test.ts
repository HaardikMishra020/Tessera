import { hashPassword } from '@tessera/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLogRepository } from '../src/repositories/audit-log';
import { IdentityRepository } from '../src/repositories/identity';
import { auditLog } from '../src/schema';
import { provisionTenant, TENANT_SLUG_PATTERN } from '../src/tenants';
import { tenantScope } from '../src/tenant-scope';
import { startTestDatabase, type TestDatabase } from '../src/testing';

/**
 * Tenant provisioning through the application role (T1.15): the function the seed and the platform
 * API share creates the platform rows, the records partition, the default roles and the first users
 * in one transaction, and a second run refreshes rather than duplicates.
 */
let tdb: TestDatabase;
let hash: string;

beforeAll(async () => {
  tdb = await startTestDatabase();
  hash = await hashPassword('tenant-local-password');
});
afterAll(async () => {
  await tdb?.stop();
});

describe('provisionTenant', () => {
  it('accepts host labels only as slugs', async () => {
    expect(TENANT_SLUG_PATTERN.test('tenant-c')).toBe(true);
    expect(TENANT_SLUG_PATTERN.test('Tenant C')).toBe(false);
    expect(TENANT_SLUG_PATTERN.test('-leading')).toBe(false);
    await expect(
      provisionTenant(tdb.app.db, { slug: 'Bad Slug', name: 'Bad', users: [] }),
    ).rejects.toThrow(/invalid tenant slug/);
  });

  it('creates tenant, routing, partition, roles, users and the caller audit row in one transaction', async () => {
    const tenant = await provisionTenant(tdb.app.db, {
      slug: 'tenant-c',
      name: 'Tenant C',
      users: [{ email: 'admin@tenant-c.local', passwordHash: hash, roleName: 'Tenant Admin' }],
      afterProvision: (tx, t) =>
        tx
          .insert(auditLog)
          .values({
            tenantId: t.id,
            actorType: 'system',
            action: 'tenants.create',
            targetType: 'tenant',
            targetId: t.id,
          })
          .then(() => undefined),
    });
    expect(tenant.created).toBe(true);
    expect(Object.keys(tenant.roles).sort()).toEqual(['Editor', 'Tenant Admin', 'Viewer']);
    expect(tenant.users.map((u) => u.email)).toEqual(['admin@tenant-c.local']);

    const routing = await tdb.admin<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM tenant_routing WHERE tenant_id = ${tenant.id}`;
    expect(routing[0]?.n).toBe(1);
    const partition = await tdb.admin<{ relname: string }[]>`
      SELECT relname FROM pg_class WHERE relname = ${'records_' + tenant.id.replace(/-/g, '')}`;
    expect(partition).toHaveLength(1);

    const seen = await tenantScope(tdb.app.db, { tenantId: tenant.id }, async (tx) => ({
      roles: await new IdentityRepository(tx, tenant.id).listRoles(),
      users: await new IdentityRepository(tx, tenant.id).listUsers(),
      audit: await new AuditLogRepository(tx).list(10, 0),
    }));
    expect(seen.roles.find((r) => r.name === 'Viewer')?.permissions).toEqual([
      'pages.view',
      'semantic.query',
    ]);
    expect(seen.roles.find((r) => r.name === 'Tenant Admin')?.permissions).toContain(
      'users.manage',
    );
    expect(seen.users[0]).toMatchObject({
      email: 'admin@tenant-c.local',
      status: 'active',
      roles: [{ name: 'Tenant Admin' }],
    });
    expect(seen.users[0]).not.toHaveProperty('passwordHash');
    expect(seen.audit.map((a) => a.action)).toEqual(['tenants.create']);
  });

  it('a second run keeps the tenant id and adds without duplicating', async () => {
    const first = await tdb.admin<{ id: string }[]>`SELECT id FROM tenants WHERE slug = 'tenant-c'`;
    const again = await provisionTenant(tdb.app.db, {
      slug: 'tenant-c',
      name: 'Tenant C renamed',
      users: [
        { email: 'admin@tenant-c.local', passwordHash: hash, roleName: 'Tenant Admin' },
        { email: 'viewer@tenant-c.local', passwordHash: hash, roleName: 'Viewer' },
      ],
    });
    expect(again.created).toBe(false);
    expect(again.id).toBe(first[0]?.id);
    expect(again.name).toBe('Tenant C renamed');
    const counts = await tdb.admin<{ roles: number; users: number; perms: number }[]>`
      SELECT (SELECT count(*) FROM roles WHERE tenant_id = ${again.id})::int AS roles,
             (SELECT count(*) FROM users WHERE tenant_id = ${again.id})::int AS users,
             (SELECT count(*) FROM role_permissions WHERE tenant_id = ${again.id} AND role_id = ${again.roles['Viewer'] ?? ''})::int AS perms`;
    expect(counts[0]).toEqual({ roles: 3, users: 2, perms: 2 });
  });

  it('rolls everything back when the caller hook fails', async () => {
    await expect(
      provisionTenant(tdb.app.db, {
        slug: 'tenant-d',
        name: 'Tenant D',
        users: [],
        afterProvision: () => Promise.reject(new Error('audit failed')),
      }),
    ).rejects.toThrow('audit failed');
    const rows = await tdb.admin<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM tenants WHERE slug = 'tenant-d'`;
    expect(rows[0]?.n).toBe(0);
  });
});
