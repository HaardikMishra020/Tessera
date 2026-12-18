import { ConnectorRegistry } from '@tessera/connector-sdk';
import type { LoadedModule } from '@tessera/core';
import type { WidgetTypeSchema } from '@tessera/widgets/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { HOST_A, HOST_B, startHarness, type Harness } from './harness';

/**
 * Module widget types in the API's page validation (Spec 06, T6.2; R6.2, R6.4). A fixture
 * customer module contributes one widget type through its main manifest (options schema and query
 * spec, no React) and a page using it. The validator must know the type, and a tenant may save or
 * publish a page with it only while the module is enabled.
 */
const deltaCard: WidgetTypeSchema = {
  key: 'fixture_delta',
  name: 'Fixture delta',
  optionsSchema: z.object({ metric: z.string().min(1), comparison: z.enum(['previous', 'year']) }),
  querySpec: { query: 'required', metrics: 'one', dimensions: 'none', time: 'required' },
};

const query = {
  metrics: ['total'],
  time: { from: '2026-01-01', to: '2026-03-01', grain: 'month' },
};

function page(key: string, options: unknown) {
  return {
    kind: 'page',
    key,
    title: 'Delta',
    permission: 'pages.view',
    widgets: [{ type: 'fixture_delta', x: 0, y: 0, w: 4, h: 2, options, query }],
  };
}

const seededPage = page('fixture_delta_page', { metric: 'total', comparison: 'previous' });

const moduleMenu = {
  kind: 'menu',
  key: 'fixture_deltas_menu',
  items: [{ label: 'Delta', pageKey: 'fixture_delta_page', permission: 'pages.view' }],
};

const modules: LoadedModule[] = [
  {
    packageName: '@fixture/deltas',
    manifest: {
      key: 'fixture_deltas',
      name: 'Fixture deltas',
      version: '1.0.0',
      widgetTypes: [deltaCard],
      pages: [seededPage],
      menus: [moduleMenu],
    },
  },
];

let h: Harness;
let adminA: string;
let adminB: string;

beforeAll(async () => {
  h = await startHarness({ modules, connectors: new ConnectorRegistry() });
  adminA = await h.signIn(HOST_A, 'admin@tenant-a.local');
  adminB = await h.signIn(HOST_B, 'admin@tenant-b.local');
  // The tenant's own main menu, which the portal shows; seeding never touches it.
  const main = { kind: 'menu', key: 'main', items: [{ label: 'Help' }] };
  expect((await h.as(HOST_A, adminA).put('/config/menus/main').send(main)).status).toBe(200);
  expect((await h.as(HOST_A, adminA).post('/config/menus/main/publish')).status).toBe(200);
});

async function mainMenuLabels(): Promise<string[]> {
  const res = await h.as(HOST_A, adminA).get('/config/menus/main?visible=true');
  expect(res.status).toBe(200);
  return (res.body.document.items as { label: string }[]).map((i) => i.label);
}
afterAll(async () => {
  await h?.stop();
});

describe('module widget types and menus per tenant (R6.2)', () => {
  it('hides the type and refuses a page using it before the module is enabled', async () => {
    const enabled = await h.as(HOST_A, adminA).get('/modules/enabled');
    expect(enabled.body.hidden.widgetTypes).toEqual(['fixture_delta']);
    const res = await h
      .as(HOST_A, adminA)
      .put('/config/pages/mine')
      .send(page('mine', { metric: 'total', comparison: 'previous' }));
    expect(res.status).toBe(400);
    expect(res.body.details.issues).toEqual([
      {
        path: 'widgets.0.type',
        message:
          'widget type "fixture_delta" belongs to a module that is not enabled for this tenant',
      },
    ]);
  });

  it('seeds the module page using its own widget type on enable', async () => {
    const res = await h.as(HOST_A, adminA).post('/modules/fixture_deltas/enable');
    expect(res.status).toBe(200);
    expect(res.body.seeded).toMatchObject([
      { kind: 'page', key: 'fixture_delta_page', outcome: 'seeded' },
      { kind: 'menu', key: 'fixture_deltas_menu', outcome: 'seeded' },
    ]);
    const draft = await h.as(HOST_A, adminA).get('/config/pages/fixture_delta_page?state=draft');
    expect(draft.body.document).toMatchObject(seededPage);
    expect((await h.as(HOST_A, adminA).get('/modules/enabled')).body.hidden.widgetTypes).toEqual(
      [],
    );
  });

  it('validates the module type options and query once enabled', async () => {
    const ok = await h
      .as(HOST_A, adminA)
      .put('/config/pages/mine')
      .send(page('mine', { metric: 'total', comparison: 'year' }));
    expect(ok.status).toBe(200);
    const bad = await h
      .as(HOST_A, adminA)
      .put('/config/pages/mine')
      .send({
        ...page('mine', { metric: 'total', comparison: 'tomorrow' }),
        widgets: [
          {
            type: 'fixture_delta',
            x: 0,
            y: 0,
            w: 4,
            h: 2,
            options: { metric: 'total', comparison: 'tomorrow' },
            query: { metrics: ['total'] },
          },
        ],
      });
    expect(bad.status).toBe(400);
    expect((bad.body.details.issues as { path: string }[]).map((i) => i.path)).toEqual([
      'widgets.0.options.comparison',
      'widgets.0.query.time',
    ]);
    const unknown = await h
      .as(HOST_A, adminA)
      .put('/config/pages/mine')
      .send({ ...page('mine', {}), widgets: [{ type: 'no_such_type', x: 0, y: 0, w: 4, h: 2 }] });
    expect(unknown.status).toBe(400);
    expect(unknown.body.details.issues[0]).toMatchObject({ path: 'widgets.0.type' });
  });

  it('appends the published menu of an enabled module to the visible main menu', async () => {
    expect(await mainMenuLabels()).toEqual(['Help']);
    for (const path of ['/config/pages/fixture_delta_page', '/config/menus/fixture_deltas_menu'])
      expect((await h.as(HOST_A, adminA).post(`${path}/publish`)).status).toBe(200);
    expect(await mainMenuLabels()).toEqual(['Help', 'Delta']);
    // The stored main menu is unchanged; only the visible view carries the module entries.
    const stored = await h.as(HOST_A, adminA).get('/config/menus/main');
    expect(stored.body.document.items).toEqual([{ label: 'Help' }]);
  });

  it('another tenant without the module may not use its type', async () => {
    const res = await h
      .as(HOST_B, adminB)
      .put('/config/pages/mine')
      .send(page('mine', { metric: 'total', comparison: 'previous' }));
    expect(res.status).toBe(400);
    expect(res.body.details.issues[0]).toMatchObject({ path: 'widgets.0.type' });
  });

  it('refuses saving and publishing the type once the module is disabled', async () => {
    expect((await h.as(HOST_A, adminA).post('/modules/fixture_deltas/disable')).status).toBe(200);
    expect(await mainMenuLabels()).toEqual(['Help']);
    const save = await h
      .as(HOST_A, adminA)
      .put('/config/pages/mine')
      .send(page('mine', { metric: 'total', comparison: 'previous' }));
    expect(save.status).toBe(400);
    expect(save.body.details.issues[0]).toMatchObject({ path: 'widgets.0.type' });
    const publish = await h.as(HOST_A, adminA).post('/config/pages/mine/publish');
    expect(publish.status).toBe(400);
    expect((await h.as(HOST_A, adminA).get('/modules/enabled')).body.hidden.widgetTypes).toEqual([
      'fixture_delta',
    ]);
  });
});
