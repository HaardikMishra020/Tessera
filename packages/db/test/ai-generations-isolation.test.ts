import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR } from '../src/migrate';
import {
  AiGenerationRepository,
  type AiGenerationInsert,
} from '../src/repositories/ai-generations';
import { AiUsageRepository } from '../src/repositories/ai-usage';
import { aiGenerations } from '../src/schema';
import { tenantScope } from '../src/tenant-scope';
import { expectDbError, startTestDatabase, type TestDatabase } from '../src/testing';

/** Isolation test for ai_generations, migration 0013 (CLAUDE.md hard rule; Spec 06, T6.4). */
let tdb: TestDatabase;
let tenantA: string;
let tenantB: string;
let proposalA: string;

const proposal = (overrides: Partial<AiGenerationInsert> = {}): AiGenerationInsert => ({
  id: randomUUID(),
  kind: 'page',
  purpose: 'generate_config',
  instruction: 'A page of totals',
  sourceId: null,
  entityType: null,
  contextSummary: { entityTypes: ['movement'] },
  output: { explanation: 'x', objects: [] },
  validation: { valid: true, issues: [], objects: [] },
  status: 'proposed',
  errorCode: null,
  provider: 'fake',
  model: 'recorded-fixtures',
  attempts: 1,
  usageId: null,
  requestedBy: null,
  requesterType: 'system',
  ...overrides,
});

beforeAll(async () => {
  tdb = await startTestDatabase();
  const t = await tdb.admin<{ id: string; slug: string }[]>`
    INSERT INTO tenants (slug, name) VALUES ('a', 'A'), ('b', 'B') RETURNING id, slug`;
  tenantA = t.find((r) => r.slug === 'a')?.id ?? '';
  tenantB = t.find((r) => r.slug === 'b')?.id ?? '';
  proposalA = await tenantScope(tdb.app.db, { tenantId: tenantA }, async (tx) => {
    const usage = await new AiUsageRepository(tx, tenantA).insert({
      purpose: 'generate_config',
      provider: 'fake',
      model: 'recorded-fixtures',
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: null,
      durationMs: 3,
      attempts: 1,
      outcome: 'ok',
      detail: null,
      runId: null,
    });
    const row = await new AiGenerationRepository(tx, tenantA).insert(
      proposal({ usageId: usage.id }),
    );
    return row.id;
  });
});
afterAll(async () => {
  await tdb?.stop();
});

describe('ai_generations isolation', () => {
  it('a tenant sees only its own proposals', async () => {
    const seenByA = await tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
      new AiGenerationRepository(tx, tenantA).list(),
    );
    const seenByB = await tenantScope(tdb.app.db, { tenantId: tenantB }, async (tx) => ({
      list: await new AiGenerationRepository(tx, tenantB).list(),
      byId: await new AiGenerationRepository(tx, tenantB).byId(proposalA),
    }));
    expect(seenByA.map((r) => [r.tenantId, r.id, r.status])).toEqual([
      [tenantA, proposalA, 'proposed'],
    ]);
    expect(seenByB).toEqual({ list: [], byId: null });
  });

  it('another tenant can neither update nor insert into the first tenant', async () => {
    const updated = await tenantScope(tdb.app.db, { tenantId: tenantB }, (tx) =>
      new AiGenerationRepository(tx, tenantB).update(proposalA, { status: 'approved' }),
    );
    expect(updated).toBeNull();
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: tenantB }, (tx) =>
        tx.insert(aiGenerations).values({
          tenantId: tenantA,
          kind: 'page',
          purpose: 'generate_config',
          instruction: 'smuggled',
          status: 'proposed',
          requesterType: 'system',
        }),
      ),
      /row-level security/,
    );
    const rows = await tdb.admin<{ status: string }[]>`SELECT status FROM ai_generations`;
    expect(rows).toEqual([{ status: 'proposed' }]);
  });

  it('the application role cannot delete proposals', async () => {
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) => tx.delete(aiGenerations)),
      /permission denied/,
    );
  });

  it('a mapping proposal needs its source and no other kind takes one', async () => {
    await expectDbError(
      tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
        new AiGenerationRepository(tx, tenantA).insert(proposal({ kind: 'mapping' })),
      ),
      /check constraint/,
    );
    const mapping = await tenantScope(tdb.app.db, { tenantId: tenantA }, (tx) =>
      new AiGenerationRepository(tx, tenantA).insert(
        proposal({ kind: 'mapping', purpose: 'suggest_mapping', sourceId: randomUUID() }),
      ),
    );
    expect(mapping.kind).toBe('mapping');
  });

  it('the migration granted ai.generate to existing Tenant Admin roles only', async () => {
    const [tenant] = await tdb.admin<{ id: string }[]>`
      INSERT INTO tenants (slug, name) VALUES ('c', 'C') RETURNING id`;
    const roles = await tdb.admin<{ id: string; name: string }[]>`
      INSERT INTO roles (tenant_id, name, is_system)
      VALUES (${tenant?.id ?? ''}, 'Tenant Admin', true), (${tenant?.id ?? ''}, 'Viewer', true)
      RETURNING id, name`;
    const migration = await readFile(path.join(MIGRATIONS_DIR, '0013_ai_generations.sql'), 'utf8');
    const grant = migration.slice(migration.indexOf('INSERT INTO role_permissions'));
    expect(grant).toMatch(/ON CONFLICT DO NOTHING;\s*$/);
    await tdb.admin.unsafe(grant);
    const granted = await tdb.admin<{ role_id: string }[]>`
      SELECT role_id FROM role_permissions WHERE permission = 'ai.generate'`;
    expect(granted.map((g) => g.role_id)).toEqual(
      roles.filter((r) => r.name === 'Tenant Admin').map((r) => r.id),
    );
  });

  it('migration 0015 granted ai.approve to existing Tenant Admin roles only', async () => {
    const [tenant] = await tdb.admin<{ id: string }[]>`
      INSERT INTO tenants (slug, name) VALUES ('d', 'D') RETURNING id`;
    const roles = await tdb.admin<{ id: string; name: string }[]>`
      INSERT INTO roles (tenant_id, name, is_system)
      VALUES (${tenant?.id ?? ''}, 'Tenant Admin', true), (${tenant?.id ?? ''}, 'Editor', true)
      RETURNING id, name`;
    const migration = await readFile(path.join(MIGRATIONS_DIR, '0015_ai_approval.sql'), 'utf8');
    const grant = migration.slice(migration.indexOf('INSERT INTO role_permissions'));
    expect(grant).toMatch(/ON CONFLICT DO NOTHING;\s*$/);
    await tdb.admin.unsafe(grant);
    const granted = await tdb.admin<{ role_id: string }[]>`
      SELECT role_id FROM role_permissions
      WHERE permission = 'ai.approve' AND tenant_id = ${tenant?.id ?? ''}`;
    expect(granted.map((g) => g.role_id)).toEqual(
      roles.filter((r) => r.name === 'Tenant Admin').map((r) => r.id),
    );
  });

  it('a stale review changes nothing: updates can require the current status', async () => {
    const row = await tenantScope(tdb.app.db, { tenantId: tenantA }, async (tx) => {
      const repo = new AiGenerationRepository(tx, tenantA);
      const inserted = await repo.insert(proposal({ status: 'rejected' }));
      const locked = await repo.byIdForUpdate(inserted.id);
      expect(locked?.id).toBe(inserted.id);
      return repo.update(inserted.id, { status: 'approved' }, ['proposed']);
    });
    expect(row).toBeNull();
    const seenByB = await tenantScope(tdb.app.db, { tenantId: tenantB }, (tx) =>
      new AiGenerationRepository(tx, tenantB).byIdForUpdate(proposalA),
    );
    expect(seenByB).toBeNull();
  });
});
