import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OnboardingRepository, type OnboardingState } from '../src/repositories/onboarding';
import { TenantSettingsRepository } from '../src/repositories/tenant-settings';
import { tenantScope } from '../src/tenant-scope';
import { provisionTenant } from '../src/tenants';
import { startTestDatabase, type TestDatabase } from '../src/testing';

/**
 * Onboarding counts (Spec 05, T5.3, R5.2, R5.3) from seeded states: a fresh tenant, a partly set up
 * one and a fully set up one. Fixture rows are written with the superuser; the repository reads
 * through the application role inside tenantScope, so the counts also prove isolation.
 */
let tdb: TestDatabase;
const ids: Record<'fresh' | 'partial' | 'full', string> = { fresh: '', partial: '', full: '' };

async function provision(slug: string, extraUsers: number): Promise<string> {
  const users = [
    { email: `admin@${slug}.local`, passwordHash: 'x', roleName: 'Tenant Admin' },
    ...Array.from({ length: extraUsers }, (_, i) => ({
      email: `user${i}@${slug}.local`,
      passwordHash: 'x',
      roleName: 'Viewer',
    })),
  ];
  const t = await provisionTenant(tdb.app.db, { slug, name: slug, users });
  return t.id;
}

async function entityType(tenantId: string): Promise<string> {
  const [row] = await tdb.admin<{ id: string }[]>`
    INSERT INTO entity_types (tenant_id, key, name, definition)
    VALUES (${tenantId}, 'thing', 'Thing', '{}'::jsonb) RETURNING id`;
  return row?.id ?? '';
}

async function source(tenantId: string, connectorType: string, name: string): Promise<string> {
  const [row] = await tdb.admin<{ id: string }[]>`
    INSERT INTO data_sources (tenant_id, connector_type, name)
    VALUES (${tenantId}, ${connectorType}, ${name}) RETURNING id`;
  return row?.id ?? '';
}

async function run(
  tenantId: string,
  sourceId: string,
  status: string,
  written: number,
): Promise<string> {
  const [row] = await tdb.admin<{ id: string }[]>`
    INSERT INTO connector_runs (tenant_id, source_id, trigger, status, written)
    VALUES (${tenantId}, ${sourceId}, 'manual', ${status}, ${written}) RETURNING id`;
  const runId = row?.id ?? '';
  for (let i = 0; i < written; i++) {
    await tdb.admin`
      INSERT INTO raw_records (tenant_id, source_id, run_id, content_hash, payload)
      VALUES (${tenantId}, ${sourceId}, ${runId}, ${`${runId}-${i}`}, '{}'::jsonb)`;
  }
  return runId;
}

async function parser(tenantId: string, entityTypeId: string, sourceId: string): Promise<void> {
  await tdb.admin`
    INSERT INTO parsers (tenant_id, kind, entity_type_id, source_id, definition)
    VALUES (${tenantId}, 'mapping', ${entityTypeId}, ${sourceId}, '{}'::jsonb)`;
}

async function published(tenantId: string, kind: 'page' | 'menu', key: string): Promise<void> {
  await tdb.admin`
    INSERT INTO config_objects (tenant_id, kind, key, name, draft, published, published_version)
    VALUES (${tenantId}, ${kind}, ${key}, ${key}, '{}'::jsonb, '{}'::jsonb, 1)`;
}

async function stateOf(tenantId: string): Promise<OnboardingState> {
  return tenantScope(tdb.app.db, { tenantId }, (tx) =>
    new OnboardingRepository(tx, tenantId).state(),
  );
}

beforeAll(async () => {
  tdb = await startTestDatabase();
  ids.fresh = await provision('fresh', 0);
  ids.partial = await provision('partial', 0);
  ids.full = await provision('full', 1);

  // Partly set up: an entity type, an upload source with a run but no parser, a draft page.
  await entityType(ids.partial);
  const pUpload = await source(ids.partial, 'upload', 'Uploads: thing');
  await run(ids.partial, pUpload, 'failed', 0);
  await tdb.admin`
    INSERT INTO config_objects (tenant_id, kind, key, name, draft)
    VALUES (${ids.partial}, 'page', 'draft_only', 'Draft', '{}'::jsonb)`;

  // Fully set up: a REST-like source and an upload, both mapped and run, records, pages, menu.
  const fEt = await entityType(ids.full);
  const fRest = await source(ids.full, 'rest_fixture', 'Feed');
  const fUpload = await source(ids.full, 'upload', 'Uploads: thing');
  await source(ids.full, 'rest_fixture', 'Retired');
  await tdb.admin`UPDATE data_sources SET status = 'archived' WHERE name = 'Retired'`;
  await run(ids.full, fRest, 'succeeded', 2);
  await run(ids.full, fUpload, 'succeeded', 1);
  await run(ids.full, fRest, 'failed', 0);
  await parser(ids.full, fEt, fRest);
  await parser(ids.full, fEt, fUpload);
  await tdb.admin`
    INSERT INTO records (tenant_id, entity_type_id, data, natural_key_hash)
    VALUES (${ids.full}, ${fEt}, '{}'::jsonb, 'k1'), (${ids.full}, ${fEt}, '{}'::jsonb, 'k2')`;
  await published(ids.full, 'page', 'overview');
  await published(ids.full, 'menu', 'main');
});
afterAll(async () => {
  await tdb?.stop();
});

describe('OnboardingRepository.state', () => {
  const cases: { name: keyof typeof ids; expected: Omit<OnboardingState, 'tenant'> }[] = [
    {
      name: 'fresh',
      expected: {
        entityTypes: 0,
        sources: 0,
        uploadSources: 0,
        uploadSourcesWithRecords: 0,
        sourcesWithRuns: 0,
        sourcesWithRunsAndParser: 0,
        succeededRunsWithRecords: 0,
        records: 0,
        publishedPages: 0,
        publishedMenus: 0,
        users: 1,
        usersWithRoleBesidesFirst: 0,
      },
    },
    {
      name: 'partial',
      expected: {
        entityTypes: 1,
        sources: 0,
        uploadSources: 1,
        uploadSourcesWithRecords: 0,
        sourcesWithRuns: 1,
        sourcesWithRunsAndParser: 0,
        succeededRunsWithRecords: 0,
        records: 0,
        publishedPages: 0,
        publishedMenus: 0,
        users: 1,
        usersWithRoleBesidesFirst: 0,
      },
    },
    {
      name: 'full',
      expected: {
        entityTypes: 1,
        sources: 1,
        uploadSources: 1,
        uploadSourcesWithRecords: 1,
        sourcesWithRuns: 2,
        sourcesWithRunsAndParser: 2,
        succeededRunsWithRecords: 2,
        records: 2,
        publishedPages: 1,
        publishedMenus: 1,
        users: 2,
        usersWithRoleBesidesFirst: 1,
      },
    },
  ];

  it.each(cases)('counts the $name tenant', async ({ name, expected }) => {
    const { tenant, ...counts } = await stateOf(ids[name]);
    expect(tenant).toEqual({ slug: name, name, status: 'active', routed: true });
    expect(counts).toEqual(expected);
  });

  it('a tenant sees none of another tenant rows (isolation)', async () => {
    // Every row of `full` would show up in `fresh` if the scope leaked.
    const { tenant, ...counts } = await stateOf(ids.fresh);
    expect(tenant?.slug).toBe('fresh');
    expect(counts.records + counts.sources + counts.publishedPages + counts.entityTypes).toBe(0);
  });

  it('settings updates for onboarding keep the other tenant settings', async () => {
    await tdb.admin`
      UPDATE tenants SET settings = '{"reportingCurrency":"EUR","ai":{"monthlyTokenLimit":1000}}'::jsonb
      WHERE id = ${ids.partial}`;
    await tenantScope(tdb.app.db, { tenantId: ids.partial }, (tx) =>
      new TenantSettingsRepository(tx, ids.partial).update({
        onboarding: {
          notNeeded: {
            modules: { actorType: 'system', actorId: null, at: '2026-12-18T10:00:00.000Z' },
          },
        },
      }),
    );
    const [row] = await tdb.admin<{ settings: Record<string, unknown> }[]>`
      SELECT settings FROM tenants WHERE id = ${ids.partial}`;
    expect(row?.settings).toEqual({
      reportingCurrency: 'EUR',
      ai: { monthlyTokenLimit: 1000 },
      onboarding: {
        notNeeded: {
          modules: { actorType: 'system', actorId: null, at: '2026-12-18T10:00:00.000Z' },
        },
      },
    });
  });
});
