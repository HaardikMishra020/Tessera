import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HOST_A, HOST_B, startHarness, type Harness } from './harness';

let h: Harness;
let adminA: string;
let viewerA: string;
let adminB: string;

beforeAll(async () => {
  h = await startHarness();
  adminA = await h.signIn(HOST_A, 'admin@tenant-a.local');
  viewerA = await h.signIn(HOST_A, 'viewer@tenant-a.local');
  adminB = await h.signIn(HOST_B, 'admin@tenant-b.local');
});
afterAll(async () => {
  await h?.stop();
});

const overview = {
  kind: 'page',
  key: 'overview',
  title: 'Overview',
  permission: 'pages.view',
  filters: [{ dimension: 'activity.region', type: 'in', label: 'Region' }],
  widgets: [
    {
      type: 'kpi_card',
      x: 0,
      y: 0,
      w: 4,
      h: 2,
      query: { metrics: ['total_amount'], dimensions: [] },
      options: { title: 'Total' },
    },
    { type: 'text_block', x: 4, y: 0, w: 8, h: 2, options: { text: 'Welcome' } },
  ],
};

const restricted = {
  kind: 'page',
  key: 'restricted',
  title: 'Restricted',
  permission: 'audit.view',
  widgets: [],
};

const menu = {
  kind: 'menu',
  key: 'main',
  items: [
    { label: 'Overview', pageKey: 'overview' },
    { label: 'Restricted', pageKey: 'restricted' },
    { label: 'Nowhere', pageKey: 'nowhere' },
    {
      label: 'Administration',
      children: [
        { label: 'People', permission: 'users.manage' },
        { label: 'Audit', pageKey: 'restricted' },
      ],
    },
    { label: 'Help' },
  ],
};

type Summary = { key: string; publishedVersion: number | null; draftVersion: number };
type Version = { version: number; state: string; sourceVersion: number | null };

describe('configuration objects (R1.30, R1.32, R1.35)', () => {
  it('a viewer may list but not save, and an unknown kind is refused', async () => {
    expect((await h.as(HOST_A, viewerA).get('/config/pages')).body).toEqual([]);
    const res = await h.as(HOST_A, viewerA).put('/config/pages/overview').send(overview);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: 'forbidden', details: { permission: 'pages.edit' } });
    expect((await h.as(HOST_A, adminA).get('/config/things')).status).toBe(400);
  });

  it('saving a draft creates version 1 that only previewers can see', async () => {
    const saved = await h.as(HOST_A, adminA).put('/config/pages/overview').send(overview);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      kind: 'page',
      key: 'overview',
      name: 'Overview',
      state: 'draft',
      version: 1,
      draftVersion: 1,
      publishedVersion: null,
    });
    expect(saved.body.document.layout).toEqual({ columns: 12 });

    const published = await h.as(HOST_A, viewerA).get('/config/pages/overview');
    expect(published.status).toBe(404);
    const draftAsViewer = await h.as(HOST_A, viewerA).get('/config/pages/overview?state=draft');
    expect(draftAsViewer.status).toBe(403);
    expect(draftAsViewer.body.details).toMatchObject({ permission: 'pages.preview' });
    expect((await h.as(HOST_A, viewerA).get('/config/pages')).body).toEqual([]);

    const draftAsAdmin = await h.as(HOST_A, adminA).get('/config/pages/overview?state=draft');
    expect(draftAsAdmin.status).toBe(200);
    expect(draftAsAdmin.body).toMatchObject({ state: 'draft', version: 1 });
    expect(draftAsAdmin.body.document.title).toBe('Overview');
    expect((await h.as(HOST_A, adminA).get('/config/pages')).body).toMatchObject([
      { key: 'overview', draftVersion: 1, publishedVersion: null },
    ]);
  });

  it('rejects an invalid document with Zod issues, an unregistered permission and a mismatched key', async () => {
    const overflow = await h
      .as(HOST_A, adminA)
      .put('/config/pages/overview')
      .send({ ...overview, widgets: [{ type: 'kpi_card', x: 8, y: 0, w: 8, h: 2 }] });
    expect(overflow.status).toBe(400);
    expect(overflow.body).toMatchObject({ error: 'validation_failed' });
    expect(overflow.body.details.issues).toContainEqual({
      path: 'widgets.0.w',
      message: 'widget overflows the grid',
    });

    const unknown = await h
      .as(HOST_A, adminA)
      .put('/config/pages/overview')
      .send({ ...overview, permission: 'nothing.here' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.details.issues).toEqual([
      { path: 'permission', message: 'nothing.here is not registered' },
    ]);

    const mismatch = await h.as(HOST_A, adminA).put('/config/pages/other').send(overview);
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.details.issues[0].path).toBe('key');

    const wrongKind = await h.as(HOST_A, adminA).put('/config/menus/overview').send(overview);
    expect(wrongKind.status).toBe(400);
  });

  it('validates widgets against the registry: unknown type, options schema and query spec (R1.31)', async () => {
    const unknownType = await h
      .as(HOST_A, adminA)
      .put('/config/pages/overview')
      .send({ ...overview, widgets: [{ type: 'gauge', x: 0, y: 0, w: 4, h: 2 }] });
    expect(unknownType.status).toBe(400);
    expect(unknownType.body.details.issues[0]).toMatchObject({ path: 'widgets.0.type' });

    const badOptions = await h
      .as(HOST_A, adminA)
      .put('/config/pages/overview')
      .send({
        ...overview,
        widgets: [{ type: 'text_block', x: 0, y: 0, w: 4, h: 2, options: { text: '' } }],
      });
    expect(badOptions.status).toBe(400);
    expect(badOptions.body.details.issues[0].path).toBe('widgets.0.options.text');

    const badQuery = await h
      .as(HOST_A, adminA)
      .put('/config/pages/overview')
      .send({
        ...overview,
        widgets: [
          {
            type: 'kpi_card',
            x: 0,
            y: 0,
            w: 4,
            h: 2,
            query: { metrics: ['a', 'b'], dimensions: ['x.y'] },
            options: {},
          },
        ],
      });
    expect(badQuery.status).toBe(400);
    expect(badQuery.body.details.issues.map((i: { path: string }) => i.path)).toEqual(
      expect.arrayContaining(['widgets.0.query.metrics', 'widgets.0.query.dimensions']),
    );
  });

  it('saves with optimistic concurrency', async () => {
    const stale = await h
      .as(HOST_A, adminA)
      .put('/config/pages/overview?version=5')
      .send({ ...overview, title: 'Stale' });
    expect(stale.status).toBe(409);
    expect(stale.body.details).toEqual({ currentVersion: 1 });
    const okRes = await h
      .as(HOST_A, adminA)
      .put('/config/pages/overview?version=1')
      .send({ ...overview, title: 'Overview (second)' });
    expect(okRes.status).toBe(200);
    expect(okRes.body).toMatchObject({ version: 2, name: 'Overview (second)' });
    expect(
      (await h.as(HOST_A, adminA).get('/config/pages/overview?state=draft')).body.document.title,
    ).toBe('Overview (second)');
  });

  it('publishing needs pages.publish, promotes the draft, and the viewer then sees it', async () => {
    expect((await h.as(HOST_A, viewerA).post('/config/pages/overview/publish')).status).toBe(403);
    const published = await h.as(HOST_A, adminA).post('/config/pages/overview/publish');
    expect(published.status).toBe(200);
    expect(published.body).toMatchObject({
      state: 'published',
      version: 2,
      draftVersion: 2,
      publishedVersion: 2,
    });
    const seen = await h.as(HOST_A, viewerA).get('/config/pages/overview');
    expect(seen.status).toBe(200);
    expect(seen.body).toMatchObject({ state: 'published', version: 2 });
    expect(seen.body.document.title).toBe('Overview (second)');
    expect((await h.as(HOST_A, viewerA).get('/config/pages')).body).toMatchObject([
      { key: 'overview', publishedVersion: 2 },
    ]);
    const again = await h.as(HOST_A, adminA).post('/config/pages/overview/publish');
    expect(again.status).toBe(409);
  });

  it('history lists every version with author and time; viewers may not read it', async () => {
    expect((await h.as(HOST_A, viewerA).get('/config/pages/overview/history')).status).toBe(403);
    const res = await h.as(HOST_A, adminA).get('/config/pages/overview/history');
    expect(res.status).toBe(200);
    expect(res.body.map((v: Version) => [v.version, v.state])).toEqual([
      [2, 'published'],
      [2, 'draft'],
      [1, 'draft'],
    ]);
    for (const v of res.body) {
      expect(v.author.type).toBe('user');
      expect(v.author.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(Date.parse(v.createdAt)).not.toBeNaN();
    }
    expect(res.body[2].document.title).toBe('Overview');
  });

  it('rollback makes an older document the published one and the new draft', async () => {
    const third = await h
      .as(HOST_A, adminA)
      .put('/config/pages/overview?version=2')
      .send({ ...overview, title: 'Overview (third)' });
    expect(third.status).toBe(200);
    expect((await h.as(HOST_A, adminA).post('/config/pages/overview/publish')).status).toBe(200);
    expect((await h.as(HOST_A, viewerA).get('/config/pages/overview')).body.document.title).toBe(
      'Overview (third)',
    );

    expect(
      (await h.as(HOST_A, viewerA).post('/config/pages/overview/rollback').send({ version: 1 }))
        .status,
    ).toBe(403);
    expect(
      (await h.as(HOST_A, adminA).post('/config/pages/overview/rollback').send({ version: 99 }))
        .status,
    ).toBe(404);
    expect(
      (await h.as(HOST_A, adminA).post('/config/pages/overview/rollback').send({ version: 'x' }))
        .status,
    ).toBe(400);

    const rolled = await h
      .as(HOST_A, adminA)
      .post('/config/pages/overview/rollback')
      .send({ version: 1 });
    expect(rolled.status).toBe(200);
    expect(rolled.body).toMatchObject({
      state: 'published',
      version: 4,
      draftVersion: 4,
      publishedVersion: 4,
      name: 'Overview',
    });
    expect((await h.as(HOST_A, viewerA).get('/config/pages/overview')).body.document.title).toBe(
      'Overview',
    );
    expect(
      (await h.as(HOST_A, adminA).get('/config/pages/overview?state=draft')).body.document.title,
    ).toBe('Overview');
    const history = await h.as(HOST_A, adminA).get('/config/pages/overview/history');
    expect(history.body[0]).toMatchObject({ version: 4, state: 'rolled_back', sourceVersion: 1 });
  });

  it('a page whose permission the viewer lacks is refused by direct URL and hidden from the list', async () => {
    expect(
      (await h.as(HOST_A, adminA).put('/config/pages/restricted').send(restricted)).status,
    ).toBe(200);
    expect((await h.as(HOST_A, adminA).post('/config/pages/restricted/publish')).status).toBe(200);
    const res = await h.as(HOST_A, viewerA).get('/config/pages/restricted');
    expect(res.status).toBe(403);
    expect(res.body.details).toMatchObject({ permission: 'audit.view' });
    expect(
      (await h.as(HOST_A, viewerA).get('/config/pages')).body.map((p: Summary) => p.key),
    ).toEqual(['overview']);
    expect(
      (await h.as(HOST_A, adminA).get('/config/pages')).body.map((p: Summary) => p.key),
    ).toEqual(['overview', 'restricted']);
    expect((await h.as(HOST_A, adminA).get('/config/pages/restricted')).status).toBe(200);
  });

  it('a visible menu removes the items the caller may not see, recursively', async () => {
    const unknown = await h
      .as(HOST_A, adminA)
      .put('/config/menus/main')
      .send({
        ...menu,
        items: [{ label: 'X', children: [{ label: 'Y', permission: 'no.such' }] }],
      });
    expect(unknown.status).toBe(400);
    expect(unknown.body.details.issues[0].path).toBe('items.0.children.0.permission');

    expect((await h.as(HOST_A, adminA).put('/config/menus/main').send(menu)).status).toBe(200);
    expect((await h.as(HOST_A, adminA).post('/config/menus/main/publish')).status).toBe(200);

    const full = await h.as(HOST_A, viewerA).get('/config/menus/main');
    expect(full.status).toBe(200);
    expect(full.body.document.items).toHaveLength(5);

    const forViewer = await h.as(HOST_A, viewerA).get('/config/menus/main?visible=true');
    expect(forViewer.status).toBe(200);
    expect(forViewer.body.document.items).toEqual([
      { label: 'Overview', pageKey: 'overview' },
      { label: 'Help' },
    ]);

    const forAdmin = await h.as(HOST_A, adminA).get('/config/menus/main?visible=true');
    expect(forAdmin.body.document.items.map((i: { label: string }) => i.label)).toEqual([
      'Overview',
      'Restricted',
      'Administration',
      'Help',
    ]);
    expect(forAdmin.body.document.items[2].children).toHaveLength(2);
  });

  it('filter sets follow the same lifecycle', async () => {
    const saved = await h
      .as(HOST_A, adminA)
      .put('/config/filter-sets/by_region')
      .send({
        kind: 'filter_set',
        key: 'by_region',
        name: 'By region',
        filters: [
          { dimension: 'activity.region', type: 'in', label: 'Region', default: ['north'] },
        ],
      });
    expect(saved.status).toBe(200);
    expect(saved.body.name).toBe('By region');
    expect((await h.as(HOST_A, adminA).post('/config/filter-sets/by_region/publish')).status).toBe(
      200,
    );
    expect((await h.as(HOST_A, viewerA).get('/config/filter-sets/by_region')).status).toBe(200);
  });

  it('tenant B sees nothing of tenant A and may use the same keys', async () => {
    expect((await h.as(HOST_B, adminB).get('/config/pages')).body).toEqual([]);
    expect((await h.as(HOST_B, adminB).get('/config/pages/overview')).status).toBe(404);
    expect((await h.as(HOST_B, adminB).get('/config/pages/overview/history')).status).toBe(404);
    expect((await h.as(HOST_B, adminB).get('/config/menus/main?visible=true')).status).toBe(404);
    const created = await h.as(HOST_B, adminB).put('/config/pages/overview').send(overview);
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ version: 1, publishedVersion: null });
    expect((await h.as(HOST_A, adminA).get('/config/pages/overview')).body.version).toBe(4);
  });

  it('deleting needs pages.edit and removes the object with its history', async () => {
    expect((await h.as(HOST_A, viewerA).delete('/config/pages/restricted')).status).toBe(403);
    expect((await h.as(HOST_A, adminA).delete('/config/pages/restricted')).status).toBe(204);
    expect((await h.as(HOST_A, adminA).get('/config/pages/restricted?state=draft')).status).toBe(
      404,
    );
    expect((await h.as(HOST_A, adminA).delete('/config/pages/restricted')).status).toBe(404);
    const versions = await h.tdb.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM config_object_versions v
      JOIN config_objects o ON o.id = v.object_id WHERE o.key = 'restricted'`;
    expect(versions[0]?.n).toBe(0);
  });

  it('writes audit rows and outbox events for every change', async () => {
    const audit = await h.tdb.admin<{ action: string; n: number }[]>`
      SELECT action, count(*)::int AS n FROM audit_log
      WHERE action LIKE 'config.%' GROUP BY action ORDER BY action`;
    expect(Object.fromEntries(audit.map((r) => [r.action, r.n]))).toEqual({
      'config.delete': 1,
      'config.publish': 5,
      'config.rollback': 1,
      'config.save': 7,
    });
    const events = await h.tdb.admin<{ type: string; n: number }[]>`
      SELECT type, count(*)::int AS n FROM event_outbox
      WHERE type LIKE 'config.%' GROUP BY type ORDER BY type`;
    expect(Object.fromEntries(events.map((r) => [r.type, r.n]))).toEqual({
      'config.changed': 8,
      'config.deleted': 1,
      'config.published': 6,
    });
  });
});
