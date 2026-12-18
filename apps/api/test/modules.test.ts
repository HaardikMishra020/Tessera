import { ConnectorRegistry, type ConnectorDefinition } from '@tessera/connector-sdk';
import { createTenantContext, ForbiddenError, type LoadedModule } from '@tessera/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ModulesService } from '../src/tenant-modules/modules.service';
import { HOST_A, HOST_B, startHarness, type Harness } from './harness';

/**
 * Modules per tenant (Spec 06, T6.1; R6.1 to R6.5) with fixture modules: one platform module that
 * contributes a connector, and one customer module that contributes a page, a menu, a connector
 * and a permission. No real customer module is involved (that is T6.3).
 */
function connector(key: string): ConnectorDefinition<{ url: string }> {
  return {
    key,
    name: key,
    description: 'An in-process fixture',
    configSchema: z.object({ url: z.string() }),
    secretFields: [],
    test: async () => ({ ok: true, message: 'fixture' }),
    fetch: async function* () {
      yield { records: [], checkpoint: null, done: true };
    },
  };
}

const fixturePage = {
  kind: 'page',
  key: 'fixture_overview',
  title: 'Fixture overview',
  permission: 'pages.view',
  widgets: [{ type: 'text_block', x: 0, y: 0, w: 12, h: 2, options: { text: 'From a module' } }],
};
const fixtureMenu = {
  kind: 'menu',
  key: 'fixture_menu',
  items: [{ label: 'Fixture', pageKey: 'fixture_overview' }],
};

const modules: LoadedModule[] = [
  {
    packageName: '@fixture/platform',
    manifest: {
      key: 'platform_fixture',
      name: 'Platform fixture',
      version: '1.0.0',
      platform: true,
      connectors: [connector('platform_feed')],
    },
  },
  {
    packageName: '@fixture/insights',
    manifest: {
      key: 'fixture_insights',
      name: 'Fixture insights',
      version: '1.2.0',
      pages: [fixturePage],
      menus: [fixtureMenu],
      connectors: [connector('insights_feed')],
      permissions: [{ key: 'fixture_insights.view', description: 'Open fixture insights' }],
    },
  },
];

let h: Harness;
let adminA: string;
let viewerA: string;
let adminB: string;
let tenantA: string;

type ModuleView = { key: string; enabled: boolean; canDisable: boolean; platform: boolean };
type Seeded = { kind: string; key: string; outcome: string };

async function count(table: 'audit_log' | 'event_outbox', type: string): Promise<number> {
  const column = table === 'audit_log' ? 'action' : 'type';
  const [row] = await h.tdb.admin<{ n: number }[]>`
    SELECT count(*)::int AS n FROM ${h.tdb.admin(table)}
    WHERE tenant_id = ${tenantA} AND ${h.tdb.admin(column)} = ${type}`;
  return row?.n ?? 0;
}

async function connectorKeys(host: string, cookie: string): Promise<string[]> {
  const res = await h.as(host, cookie).get('/connectors');
  expect(res.status).toBe(200);
  return (res.body as { key: string }[]).map((c) => c.key).sort();
}

beforeAll(async () => {
  h = await startHarness({ modules, connectors: new ConnectorRegistry() });
  adminA = await h.signIn(HOST_A, 'admin@tenant-a.local');
  viewerA = await h.signIn(HOST_A, 'viewer@tenant-a.local');
  adminB = await h.signIn(HOST_B, 'admin@tenant-b.local');
  const [t] = await h.tdb.admin<{ id: string }[]>`SELECT id FROM tenants WHERE slug = 'tenant-a'`;
  tenantA = t?.id ?? '';
  // The tenant's own main menu points at the module's page; only that entry may disappear.
  const main = {
    kind: 'menu',
    key: 'main',
    items: [{ label: 'Fixture', pageKey: 'fixture_overview' }, { label: 'Help' }],
  };
  expect((await h.as(HOST_A, adminA).put('/config/menus/main').send(main)).status).toBe(200);
  expect((await h.as(HOST_A, adminA).post('/config/menus/main/publish')).status).toBe(200);
});
afterAll(async () => {
  await h?.stop();
});

describe('modules per tenant (R6.1 to R6.5)', () => {
  it('refuses a user without modules.manage', async () => {
    const list = await h.as(HOST_A, viewerA).get('/modules');
    expect(list.status).toBe(403);
    expect(list.body).toMatchObject({ details: { permission: 'modules.manage' } });
    const enable = await h.as(HOST_A, viewerA).post('/modules/fixture_insights/enable');
    expect(enable.status).toBe(403);
    const disable = await h.as(HOST_A, viewerA).post('/modules/fixture_insights/disable');
    expect(disable.status).toBe(403);
    expect(await count('audit_log', 'modules.enable')).toBe(0);
  });

  it('lists loaded modules; platform modules are enabled and cannot be disabled', async () => {
    const res = await h.as(HOST_A, adminA).get('/modules');
    expect(res.status).toBe(200);
    expect(
      (res.body as ModuleView[]).map(({ key, enabled, canDisable, platform }) => ({
        key,
        enabled,
        canDisable,
        platform,
      })),
    ).toEqual([
      { key: 'platform_fixture', enabled: true, canDisable: false, platform: true },
      { key: 'fixture_insights', enabled: false, canDisable: true, platform: false },
    ]);
    expect(res.body[1].contributes).toMatchObject({
      pages: ['fixture_overview'],
      menus: ['fixture_menu'],
      connectors: ['insights_feed'],
      permissions: ['fixture_insights.view'],
    });
    const refused = await h.as(HOST_A, adminA).post('/modules/platform_fixture/disable');
    expect(refused.status).toBe(409);
    expect((await h.as(HOST_A, adminA).post('/modules/no_such_module/enable')).status).toBe(404);
    expect(await connectorKeys(HOST_A, adminA)).toEqual(['platform_feed']);
  });

  it('enabling seeds pages and menus as drafts once, with audit rows and an event', async () => {
    const first = await h.as(HOST_A, adminA).post('/modules/fixture_insights/enable');
    expect(first.status).toBe(200);
    expect(first.body.module).toMatchObject({ key: 'fixture_insights', enabled: true });
    expect(
      (first.body.seeded as Seeded[]).map(({ kind, key, outcome }) => [kind, key, outcome]),
    ).toEqual([
      ['page', 'fixture_overview', 'seeded'],
      ['menu', 'fixture_menu', 'seeded'],
    ]);
    const rows = await h.tdb.admin<
      { key: string; module_key: string; published: unknown; draft_version: number }[]
    >`SELECT key, module_key, published, draft_version FROM config_objects
      WHERE tenant_id = ${tenantA} AND module_key IS NOT NULL ORDER BY key`;
    expect(rows).toEqual([
      { key: 'fixture_menu', module_key: 'fixture_insights', published: null, draft_version: 1 },
      {
        key: 'fixture_overview',
        module_key: 'fixture_insights',
        published: null,
        draft_version: 1,
      },
    ]);
    expect(await count('audit_log', 'modules.enable')).toBe(1);
    expect(await count('audit_log', 'config.seed')).toBe(2);
    expect(await count('event_outbox', 'modules.enabled')).toBe(1);

    const second = await h.as(HOST_A, adminA).post('/modules/fixture_insights/enable');
    expect(second.status).toBe(200);
    expect(second.body.seeded).toEqual([]);
    expect(await count('audit_log', 'config.seed')).toBe(2);
    expect(await count('audit_log', 'modules.enable')).toBe(1);
    const [n] = await h.tdb.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM config_objects WHERE tenant_id = ${tenantA} AND module_key IS NOT NULL`;
    expect(n?.n).toBe(2);
    expect(await connectorKeys(HOST_A, adminA)).toEqual(['insights_feed', 'platform_feed']);
  });

  it('another tenant sees neither the module state nor its drafts', async () => {
    const modulesB = await h.as(HOST_B, adminB).get('/modules');
    expect((modulesB.body as ModuleView[]).find((m) => m.key === 'fixture_insights')?.enabled).toBe(
      false,
    );
    const pagesB = await h.as(HOST_B, adminB).get('/config/pages');
    expect(pagesB.body).toEqual([]);
    expect(await connectorKeys(HOST_B, adminB)).toEqual(['platform_feed']);
  });

  it('a published module page reaches the portal while the module is enabled', async () => {
    for (const path of ['/config/pages/fixture_overview', '/config/menus/fixture_menu'])
      expect((await h.as(HOST_A, adminA).post(`${path}/publish`)).status).toBe(200);
    expect((await h.as(HOST_A, viewerA).get('/config/pages/fixture_overview')).status).toBe(200);
    const main = await h.as(HOST_A, viewerA).get('/config/menus/main?visible=true');
    expect(main.body.document.items.map((i: { label: string }) => i.label)).toEqual([
      'Fixture',
      'Help',
    ]);
    const enabled = await h.as(HOST_A, viewerA).get('/modules/enabled');
    expect(enabled.status).toBe(200);
    expect(enabled.body.modules.map((m: { key: string }) => m.key)).toEqual([
      'platform_fixture',
      'fixture_insights',
    ]);
    expect(enabled.body.hidden.pages).toEqual([]);
  });

  it('disabling hides pages, menu entries and connectors and keeps the data', async () => {
    const res = await h.as(HOST_A, adminA).post('/modules/fixture_insights/disable');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ key: 'fixture_insights', enabled: false });
    expect(await count('audit_log', 'modules.disable')).toBe(1);
    expect(await count('event_outbox', 'modules.disabled')).toBe(1);

    expect((await h.as(HOST_A, viewerA).get('/config/pages/fixture_overview')).status).toBe(404);
    expect((await h.as(HOST_A, viewerA).get('/config/menus/fixture_menu')).status).toBe(404);
    const pages = await h.as(HOST_A, adminA).get('/config/pages');
    expect((pages.body as { key: string }[]).map((p) => p.key)).not.toContain('fixture_overview');
    const main = await h.as(HOST_A, viewerA).get('/config/menus/main?visible=true');
    expect(main.body.document.items.map((i: { label: string }) => i.label)).toEqual(['Help']);
    expect(await connectorKeys(HOST_A, adminA)).toEqual(['platform_feed']);
    const enabled = await h.as(HOST_A, viewerA).get('/modules/enabled');
    expect(enabled.body.hidden).toMatchObject({
      pages: ['fixture_overview'],
      menus: ['fixture_menu'],
      connectors: ['insights_feed'],
      permissions: ['fixture_insights.view'],
    });

    // The configuration is kept, published version included, and previewers can still open the draft.
    const kept = await h.tdb.admin<{ key: string; published_version: number | null }[]>`
      SELECT key, published_version FROM config_objects
      WHERE tenant_id = ${tenantA} AND module_key = 'fixture_insights' ORDER BY key`;
    expect(kept).toEqual([
      { key: 'fixture_menu', published_version: 1 },
      { key: 'fixture_overview', published_version: 1 },
    ]);
    const draft = await h.as(HOST_A, adminA).get('/config/pages/fixture_overview?state=draft');
    expect(draft.status).toBe(200);

    // Disabling twice changes nothing.
    expect((await h.as(HOST_A, adminA).post('/modules/fixture_insights/disable')).status).toBe(200);
    expect(await count('audit_log', 'modules.disable')).toBe(1);
  });

  it('re-enabling restores the pages unchanged and seeds nothing', async () => {
    const res = await h.as(HOST_A, adminA).post('/modules/fixture_insights/enable');
    expect(res.status).toBe(200);
    expect(res.body.seeded).toEqual([]);
    const page = await h.as(HOST_A, viewerA).get('/config/pages/fixture_overview');
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({ version: 1, document: fixturePage });
    expect(await count('audit_log', 'config.seed')).toBe(2);
    expect(await count('audit_log', 'modules.enable')).toBe(2);
  });

  it('offers module permissions to roles only while the module is enabled', async () => {
    const service = h.app.get(ModulesService);
    const ctx = createTenantContext({ tenantId: tenantA, actorType: 'system' });
    const enabled = (await service.permissionsForTenant(ctx)).map((p) => p.key);
    expect(enabled).toContain('fixture_insights.view');
    expect(enabled).toContain('modules.manage');
    expect((await h.as(HOST_A, adminA).post('/modules/fixture_insights/disable')).status).toBe(200);
    const disabled = (await service.permissionsForTenant(ctx)).map((p) => p.key);
    expect(disabled).not.toContain('fixture_insights.view');
    expect(disabled).toContain('pages.view');
  });

  it('never lets an AI actor enable or disable a module (R6.5)', async () => {
    const service = h.app.get(ModulesService);
    const ai = createTenantContext({
      tenantId: tenantA,
      actorType: 'ai',
      permissions: ['modules.manage'],
    });
    await expect(service.enable(ai, 'fixture_insights')).rejects.toBeInstanceOf(ForbiddenError);
    await expect(service.disable(ai, 'fixture_insights')).rejects.toBeInstanceOf(ForbiddenError);
  });
});
