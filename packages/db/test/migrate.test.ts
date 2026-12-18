import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/migrate';
import { startTestDatabase, type TestDatabase } from '../src/testing';

let tdb: TestDatabase;
beforeAll(async () => {
  tdb = await startTestDatabase();
});
afterAll(async () => {
  await tdb?.stop();
});

describe('migration runner', () => {
  it('is idempotent: a second run applies nothing', async () => {
    expect(await migrate(tdb.admin)).toEqual([]);
  });

  it('refuses to continue when an applied migration file was edited', async () => {
    await tdb.admin`UPDATE schema_migrations SET checksum = 'tampered' WHERE name LIKE '0001%'`;
    await expect(migrate(tdb.admin)).rejects.toThrow(/edited after it was applied/);
  });
});
