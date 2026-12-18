import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tenantScope } from '../src/tenant-scope';
import { auditLog, roles } from '../src/schema';
import { expectDbError, startTestDatabase, type TestDatabase } from '../src/testing';

/**
 * Cross-tenant isolation harness (Spec 01, R1.8 and R1.9). Later tasks copy this pattern for every
 * new tenant-scoped table: write as A, write as B, prove A sees and touches only A.
 */
let tdb: TestDatabase;
let tenantA: string;
let tenantB: string;

beforeAll(async () => {
  tdb = await startTestDatabase();
  const inserted = await tdb.admin<{ id: string; slug: string }[]>`
    INSERT INTO tenants (slug, name) VALUES ('tenant-a', 'Tenant A'), ('tenant-b', 'Tenant B') RETURNING id, slug`;
  tenantA = inserted.find((t) => t.slug === 'tenant-a')?.id ?? '';
  tenantB = inserted.find((t) => t.slug === 'tenant-b')?.id ?? '';
  await tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
    tx.insert(roles).values([
      { tenantId: tenantA, name: 'Viewer' },
      { tenantId: tenantA, name: 'Editor' },
    ]),
  );
  await tenantScope(tdb.app.db, { tenantId: tenantB }, (tx) =>
    tx.insert(roles).values({ tenantId: tenantB, name: 'Viewer' }),
  );
});
afterAll(async () => {
  await tdb?.stop();
});

describe('tenant isolation through the application role', () => {
  it('a tenant scope reads only its own rows', async () => {
    const seenByA = await tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
      tx.select().from(roles),
    );
    const seenByB = await tenantScope(tdb.app.db, { tenantId: tenantB }, (tx) =>
      tx.select().from(roles),
    );
    expect(seenByA.map((r) => r.name).sort()).toEqual(['Editor', 'Viewer']);
    expect(seenByA.every((r) => r.tenantId === tenantA)).toBe(true);
    expect(seenByB.map((r) => r.name)).toEqual(['Viewer']);
  });

  it('the superuser sees every tenant, proving the rows exist and only the policy hides them', async () => {
    const all = await tdb.admin<{ n: number }[]>`SELECT count(*)::int AS n FROM roles`;
    expect(all[0]?.n).toBe(3);
  });

  it('inserting a row for another tenant inside a scope is refused', async () => {
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
        tx.insert(roles).values({ tenantId: tenantB, name: 'Smuggled' }),
      ),
      /row-level security/,
    );
  });

  it('updates and deletes aimed at another tenant touch nothing', async () => {
    const updated = await tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
      tx
        .update(roles)
        .set({ name: 'Renamed' })
        .where(eq(roles.tenantId, tenantB))
        .returning({ id: roles.id }),
    );
    const deleted = await tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
      tx.delete(roles).where(eq(roles.tenantId, tenantB)).returning({ id: roles.id }),
    );
    expect(updated).toEqual([]);
    expect(deleted).toEqual([]);
    const stillThere = await tdb.admin<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM roles WHERE tenant_id = ${tenantB}`;
    expect(stillThere[0]?.n).toBe(1);
  });

  it('a query outside any tenant scope fails loudly instead of returning nothing', async () => {
    await expectDbError(tdb.app.db.select().from(roles), /tenant scope not set/);
  });

  it('the scope setting does not leak to the next transaction on the same pool', async () => {
    await tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) => tx.select().from(roles));
    await expectDbError(tdb.app.db.select().from(roles), /tenant scope not set/);
  });

  it('rejects a malformed tenant id before touching the database', async () => {
    await expect(tenantScope(tdb.app.db, { tenantId: "x' OR 1=1" }, async () => 1)).rejects.toThrow(
      /invalid tenant id/,
    );
  });

  it('audit log rows are tenant-scoped and append-only for the application role', async () => {
    await tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
      tx.insert(auditLog).values({
        tenantId: tenantA,
        actorType: 'system',
        action: 'test.write',
        targetType: 'role',
      }),
    );
    const seenByB = await tenantScope(tdb.app.db, { tenantId: tenantB }, (tx) =>
      tx.select().from(auditLog),
    );
    expect(seenByB).toEqual([]);
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
        tx.delete(auditLog).where(eq(auditLog.tenantId, tenantA)),
      ),
      /permission denied/,
    );
  });
});
