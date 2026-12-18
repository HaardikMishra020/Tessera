import { createTenantContext } from '@tessera/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeCompiled } from '../src/execute';
import { tenantScope } from '../src/tenant-scope';
import { startTestDatabase, type TestDatabase } from '../src/testing';

let tdb: TestDatabase;
let tenantA: string;

beforeAll(async () => {
  tdb = await startTestDatabase();
  const rows = await tdb.admin<{ id: string }[]>`
    INSERT INTO tenants (slug, name) VALUES ('tenant-a', 'A') RETURNING id`;
  tenantA = rows[0]?.id ?? '';
});
afterAll(async () => {
  await tdb?.stop();
});

describe('executeCompiled', () => {
  it('binds numbered placeholders, including an array for = ANY', async () => {
    const ctx = createTenantContext({ tenantId: tenantA, actorType: 'system' });
    const rows = await tenantScope(tdb.app.db, ctx, (tx) =>
      executeCompiled<{ hit: boolean; miss: boolean; n: string }>(
        tx,
        'SELECT $1 = ANY($2) AS hit, $3 = ANY($2) AS miss, $4::numeric AS n',
        ['north', ['north', 'south'], 'east', 5],
      ),
    );
    expect(rows).toEqual([{ hit: true, miss: false, n: '5' }]);
  });

  it('refuses a placeholder without a parameter', async () => {
    const ctx = createTenantContext({ tenantId: tenantA, actorType: 'system' });
    await expect(
      tenantScope(tdb.app.db, ctx, (tx) => executeCompiled(tx, 'SELECT $2', ['only one'])),
    ).rejects.toThrow('placeholder $2 has no parameter');
  });
});
