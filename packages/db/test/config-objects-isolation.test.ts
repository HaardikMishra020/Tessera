import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Menu } from '@tessera/schemas';
import { ConfigObjectRepository } from '../src/repositories/config-objects';
import { configObjects, configObjectVersions } from '../src/schema';
import { tenantScope } from '../src/tenant-scope';
import { expectDbError, startTestDatabase, type TestDatabase } from '../src/testing';

/** Isolation test for the configuration object tables of migration 0007 (CLAUDE.md hard rule). */
let tdb: TestDatabase;
let tenantA: string;
let tenantB: string;
let objectA: string;

const menu: Menu = { kind: 'menu', key: 'main', items: [{ label: 'Home', pageKey: 'home' }] };

beforeAll(async () => {
  tdb = await startTestDatabase();
  const t = await tdb.admin<{ id: string; slug: string }[]>`
    INSERT INTO tenants (slug, name) VALUES ('a', 'A'), ('b', 'B') RETURNING id, slug`;
  tenantA = t.find((r) => r.slug === 'a')?.id ?? '';
  tenantB = t.find((r) => r.slug === 'b')?.id ?? '';
  for (const tenantId of [tenantA, tenantB]) {
    await tenantScope(tdb.app.db, { tenantId }, async (tx) => {
      const repo = new ConfigObjectRepository(tx, tenantId);
      const row = await repo.insert({ kind: 'menu', key: 'main', name: 'main', draft: menu });
      await repo.appendVersion({
        objectId: row.id,
        version: 1,
        state: 'draft',
        document: menu,
        actorType: 'system',
        actorId: null,
      });
      if (tenantId === tenantA) objectA = row.id;
    });
  }
});
afterAll(async () => {
  await tdb?.stop();
});

describe('config object isolation', () => {
  it('the same key exists in both tenants and each scope sees only its own object and history', async () => {
    const seenByA = await tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
      new ConfigObjectRepository(tx, tenantA).list(),
    );
    const seenByB = await tenantScope(tdb.app.db, { tenantId: tenantB }, (tx) =>
      new ConfigObjectRepository(tx, tenantB).list(),
    );
    expect(seenByA.map((r) => r.tenantId)).toEqual([tenantA]);
    expect(seenByB.map((r) => r.tenantId)).toEqual([tenantB]);
    const historySeenByB = await tenantScope(tdb.app.db, { tenantId: tenantB }, (tx) =>
      new ConfigObjectRepository(tx, tenantB).history(objectA),
    );
    expect(historySeenByB).toEqual([]);
    const all = await tdb.admin<{ n: number }[]>`SELECT count(*)::int AS n FROM config_objects`;
    expect(all[0]?.n).toBe(2);
  });

  it('writing a row for another tenant is refused by the policy', async () => {
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
        tx.insert(configObjects).values({
          tenantId: tenantB,
          kind: 'menu',
          key: 'smuggled',
          name: 'smuggled',
          draft: menu,
        }),
      ),
      /row-level security/,
    );
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: tenantB }, (tx) =>
        tx.insert(configObjectVersions).values({
          tenantId: tenantB,
          objectId: objectA,
          version: 2,
          state: 'draft',
          document: menu,
          actorType: 'system',
        }),
      ),
      /violates foreign key constraint/,
    );
  });

  it('updates and deletes aimed at another tenant touch nothing', async () => {
    const updated = await tenantScope(tdb.app.db, { tenantId: tenantB }, (tx) =>
      tx
        .update(configObjects)
        .set({ name: 'renamed' })
        .where(eq(configObjects.tenantId, tenantA))
        .returning({ id: configObjects.id }),
    );
    const deleted = await tenantScope(tdb.app.db, { tenantId: tenantB }, (tx) =>
      tx
        .delete(configObjects)
        .where(eq(configObjects.id, objectA))
        .returning({ id: configObjects.id }),
    );
    expect(updated).toEqual([]);
    expect(deleted).toEqual([]);
    const still = await tdb.admin<
      { name: string }[]
    >`SELECT name FROM config_objects WHERE id = ${objectA}`;
    expect(still[0]?.name).toBe('main');
  });

  it('history is append-only for the application role', async () => {
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
        tx.delete(configObjectVersions).where(eq(configObjectVersions.objectId, objectA)),
      ),
      /permission denied/,
    );
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
        tx
          .update(configObjectVersions)
          .set({ state: 'published' })
          .where(eq(configObjectVersions.objectId, objectA)),
      ),
      /permission denied/,
    );
  });

  it('deleting an object removes its history through the cascade', async () => {
    const deleted = await tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
      new ConfigObjectRepository(tx, tenantA).delete(objectA),
    );
    expect(deleted).toBe(true);
    const left = await tdb.admin<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM config_object_versions WHERE object_id = ${objectA}`;
    expect(left[0]?.n).toBe(0);
  });

  it('an AI version names its proposal; other versions cannot (migration 0015)', async () => {
    const generationId = '00000000-0000-4000-8000-0000000000aa';
    const { objectId, row } = await tenantScope(tdb.app.db, { tenantId: tenantA }, async (tx) => {
      const repo = new ConfigObjectRepository(tx, tenantA);
      const object = await repo.insert({ kind: 'menu', key: 'ai', name: 'ai', draft: menu });
      const version = await repo.appendVersion({
        objectId: object.id,
        version: 1,
        state: 'draft',
        document: menu,
        actorType: 'ai',
        actorId: null,
        generationId,
      });
      return { objectId: object.id, row: version };
    });
    expect(row).toMatchObject({ actorType: 'ai', generationId });
    const history = await tenantScope(tdb.app.db, { tenantId: tenantB }, (tx) =>
      new ConfigObjectRepository(tx, tenantB).history(objectId),
    );
    expect(history).toEqual([]);
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
        new ConfigObjectRepository(tx, tenantA).appendVersion({
          objectId,
          version: 2,
          state: 'draft',
          document: menu,
          actorType: 'user',
          actorId: generationId,
          generationId,
        }),
      ),
      /config_object_versions_generation_ai_check/,
    );
  });
});
