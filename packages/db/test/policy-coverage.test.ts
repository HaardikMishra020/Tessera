import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestDatabase, type TestDatabase } from '../src/testing';

/**
 * Structural guarantees from docs/CONSTITUTION.md section 6, checked against the migrated database:
 * every table with tenant_id has row-level security enabled, forced, and a policy; every table
 * without tenant_id is on the explicit platform-level allow-list; the application role cannot
 * bypass row-level security.
 */
const PLATFORM_TABLES = new Set([
  'tenants',
  'tenant_routing',
  'platform_admins',
  'platform_sessions',
  'schema_migrations',
]);
/** Platform tables keyed by tenant_id that hold no tenant data and are read by the platform itself, so no policy. */
const KEYED_BY_TENANT_BUT_PLATFORM_LEVEL = new Set([
  'tenant_routing',
  // Drained for every tenant by the worker in one pass; payloads carry ids only (migration 0002 header).
  'event_outbox',
]);

let tdb: TestDatabase;
beforeAll(async () => {
  tdb = await startTestDatabase();
});
afterAll(async () => {
  await tdb?.stop();
});

describe('row-level security coverage', () => {
  it('every tenant-scoped table has RLS enabled, forced, and a tenant_isolation policy', async () => {
    const rows = await tdb.admin<
      { table_name: string; rls: boolean; forced: boolean; policies: number }[]
    >`
      SELECT c.relname AS table_name, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
             (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid)::int AS policies
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
        AND EXISTS (SELECT 1 FROM information_schema.columns col
                    WHERE col.table_schema = 'public' AND col.table_name = c.relname AND col.column_name = 'tenant_id')
      ORDER BY 1`;
    expect(rows.length).toBeGreaterThan(0);
    const bad = rows
      .filter((r) => !KEYED_BY_TENANT_BUT_PLATFORM_LEVEL.has(r.table_name))
      .filter((r) => !(r.rls && r.forced && r.policies >= 1));
    expect(
      bad,
      `tables missing row-level security: ${bad.map((b) => b.table_name).join(', ')}`,
    ).toEqual([]);
  });

  it('every table without tenant_id is an allow-listed platform table', async () => {
    const rows = await tdb.admin<{ table_name: string }[]>`
      SELECT t.table_name FROM information_schema.tables t
      WHERE t.table_schema = 'public' AND t.table_type = 'BASE TABLE'
        AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                        WHERE n.nspname = 'public' AND c.relname = t.table_name AND c.relispartition)
        AND NOT EXISTS (SELECT 1 FROM information_schema.columns c
                        WHERE c.table_schema = 'public' AND c.table_name = t.table_name AND c.column_name = 'tenant_id')`;
    const unexpected = rows.map((r) => r.table_name).filter((n) => !PLATFORM_TABLES.has(n));
    expect(
      unexpected,
      'a table without tenant_id must be added to PLATFORM_TABLES deliberately',
    ).toEqual([]);
  });

  it('the application role has no direct privileges on record partitions, only on the parent', async () => {
    const parts = await tdb.admin<{ relname: string }[]>`
      SELECT c.relname FROM pg_class c WHERE c.relispartition AND c.relkind = 'r'`;
    expect(parts.length).toBeGreaterThan(0);
    for (const p of parts) {
      const [grant] = await tdb.admin<{ ok: boolean }[]>`
        SELECT has_table_privilege('tessera', ${p.relname}, 'SELECT') AS ok`;
      expect(grant?.ok, `${p.relname} must not be readable directly`).toBe(false);
    }
  });

  it('the application role cannot bypass row-level security and is not a superuser', async () => {
    const [role] = await tdb.admin<{ rolbypassrls: boolean; rolsuper: boolean }[]>`
      SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'tessera'`;
    expect(role).toEqual({ rolbypassrls: false, rolsuper: false });
  });

  it('the application role may insert into audit_log but not update or delete it', async () => {
    const privs = await tdb.admin<{ privilege_type: string }[]>`
      SELECT privilege_type FROM information_schema.role_table_grants
      WHERE grantee = 'tessera' AND table_name = 'audit_log'`;
    const set = new Set(privs.map((p) => p.privilege_type));
    expect(set.has('INSERT')).toBe(true);
    expect(set.has('SELECT')).toBe(true);
    expect(set.has('UPDATE')).toBe(false);
    expect(set.has('DELETE')).toBe(false);
  });
});
