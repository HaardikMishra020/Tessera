import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR } from '../src/migrate';
import { TenantModuleRepository } from '../src/repositories/tenant-modules';
import { tenantModules } from '../src/schema';
import { tenantScope } from '../src/tenant-scope';
import { expectDbError, startTestDatabase, type TestDatabase } from '../src/testing';

/** Isolation test for tenant_modules, migration 0012 (CLAUDE.md hard rule). */
let tdb: TestDatabase;
let tenantA: string;
let tenantB: string;

beforeAll(async () => {
  tdb = await startTestDatabase();
  const t = await tdb.admin<{ id: string; slug: string }[]>`
    INSERT INTO tenants (slug, name) VALUES ('a', 'A'), ('b', 'B') RETURNING id, slug`;
  tenantA = t.find((r) => r.slug === 'a')?.id ?? '';
  tenantB = t.find((r) => r.slug === 'b')?.id ?? '';
  await tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
    new TenantModuleRepository(tx, tenantA).enable({
      moduleKey: 'fixture_module',
      version: '1.0.0',
      actorId: null,
    }),
  );
});
afterAll(async () => {
  await tdb?.stop();
});

describe('tenant module isolation', () => {
  it('a tenant sees only its own module rows', async () => {
    const seenByA = await tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
      new TenantModuleRepository(tx, tenantA).list(),
    );
    const seenByB = await tenantScope(tdb.app.db, { tenantId: tenantB }, (tx) =>
      new TenantModuleRepository(tx, tenantB).list(),
    );
    expect(seenByA.map((r) => [r.tenantId, r.moduleKey, r.enabled])).toEqual([
      [tenantA, 'fixture_module', true],
    ]);
    expect(seenByB).toEqual([]);
  });

  it('another tenant can neither disable nor overwrite the row', async () => {
    const disabled = await tenantScope(tdb.app.db, { tenantId: tenantB }, (tx) =>
      new TenantModuleRepository(tx, tenantB).disable('fixture_module', null),
    );
    expect(disabled).toBeNull();
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: tenantB }, (tx) =>
        tx.insert(tenantModules).values({
          tenantId: tenantA,
          moduleKey: 'smuggled',
          enabled: true,
          version: '1.0.0',
        }),
      ),
      /row-level security/,
    );
    const rows = await tdb.admin<{ module_key: string; enabled: boolean }[]>`
      SELECT module_key, enabled FROM tenant_modules`;
    expect(rows).toEqual([{ module_key: 'fixture_module', enabled: true }]);
  });

  it('enable after disable keeps the row and its seed marker', async () => {
    await tenantScope(tdb.app.db, { tenantId: tenantA }, async (tx) => {
      const repo = new TenantModuleRepository(tx, tenantA);
      await repo.markSeeded('fixture_module');
      await repo.disable('fixture_module', null);
      const again = await repo.enable({
        moduleKey: 'fixture_module',
        version: '1.0.0',
        actorId: null,
      });
      expect(again.enabled).toBe(true);
      expect(again.seededAt).not.toBeNull();
      expect(again.disabledAt).not.toBeNull();
    });
  });

  it('the application role cannot delete module rows', async () => {
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) => tx.delete(tenantModules)),
      /permission denied/,
    );
  });

  it('the migration granted modules.manage to existing Tenant Admin roles only', async () => {
    const [tenant] = await tdb.admin<{ id: string }[]>`
      INSERT INTO tenants (slug, name) VALUES ('c', 'C') RETURNING id`;
    const roles = await tdb.admin<{ id: string; name: string }[]>`
      INSERT INTO roles (tenant_id, name, is_system)
      VALUES (${tenant?.id ?? ''}, 'Tenant Admin', true), (${tenant?.id ?? ''}, 'Viewer', true)
      RETURNING id, name`;
    // Run the grant statement of 0012 itself, as it ran against the tenants that existed then.
    const migration = await readFile(path.join(MIGRATIONS_DIR, '0012_tenant_modules.sql'), 'utf8');
    const grant = migration.slice(migration.indexOf('INSERT INTO role_permissions'));
    expect(grant).toMatch(/ON CONFLICT DO NOTHING;\s*$/);
    await tdb.admin.unsafe(grant);
    const granted = await tdb.admin<{ role_id: string }[]>`
      SELECT role_id FROM role_permissions WHERE permission = 'modules.manage'`;
    expect(granted.map((g) => g.role_id)).toEqual(
      roles.filter((r) => r.name === 'Tenant Admin').map((r) => r.id),
    );
  });
});
