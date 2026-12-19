import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HOST_A, HOST_B, startHarness, type Harness } from './harness';

/**
 * The configuration import (Spec 09, T9.1; R9.17 to R9.25): a bundle written in dependency order
 * through the single-save services, a dry run that keeps nothing, every problem of a refused
 * bundle listed by member, item and path, conflicts in `create` mode and updates in `replace`
 * mode, a failing write that rolls everything back and names the document, the per-member
 * permission check, the audit rows and tenant isolation.
 */
let h: Harness;
let adminA: string;
let adminB: string;
let tenantA: string;

type Result = { member: string; item: number; key: string; action: string };
type Problem = { member: string; item: number; key: string | null; path: string; message: string };

const childType = {
  key: 'example_child',
  name: 'Example child',
  fields: [
    { key: 'ref', name: 'Reference', type: 'text', required: true },
    { key: 'parent', name: 'Parent', type: 'reference', referenceTo: 'example' },
  ],
  naturalKey: ['ref'],
};
const parentType = {
  key: 'example',
  name: 'Example',
  fields: [
    { key: 'ref', name: 'Reference', type: 'text', required: true },
    { key: 'occurred_on', name: 'Date', type: 'date' },
    { key: 'status', name: 'Status', type: 'category', values: ['open', 'closed'] },
    { key: 'amount', name: 'Amount', type: 'money', currency: 'GBP' },
  ],
  naturalKey: ['ref'],
  timeField: 'occurred_on',
};
const statusDimension = {
  key: 'example.status',
  name: 'Status',
  entityType: 'example',
  field: 'status',
};
const ratio = {
  key: 'amount_per_row',
  name: 'Amount per row',
  formula: 'amount_total / row_count',
};
const amountTotal = {
  key: 'amount_total',
  name: 'Total amount',
  entityType: 'example',
  aggregation: 'sum',
  field: 'amount',
  filters: [{ ref: 'example.status', op: 'in', value: ['open'] }],
  format: { kind: 'money', currency: 'GBP' },
};
const rowCount = { key: 'row_count', name: 'Rows', entityType: 'example', aggregation: 'count' };
const filterSet = {
  kind: 'filter_set',
  key: 'example_filters',
  name: 'Example filters',
  filters: [{ dimension: 'example.status', type: 'in', label: 'Status' }],
};
const rates = {
  kind: 'fx_rates',
  key: 'example_rates',
  name: 'Example rates',
  baseCurrency: 'GBP',
  rates: [{ currency: 'EUR', validFrom: '2026-01-01', rate: '0.85' }],
};
const page = {
  kind: 'page',
  key: 'example_page',
  title: 'Example',
  permission: 'pages.view',
  widgets: [
    {
      type: 'kpi_card',
      x: 0,
      y: 0,
      w: 4,
      h: 2,
      query: { metrics: ['amount_total'], dimensions: [] },
      options: { title: 'Total' },
    },
  ],
};
const menu = {
  kind: 'menu',
  key: 'example_menu',
  items: [{ label: 'Example', pageKey: 'example_page' }],
};

/** Dependents listed before what they depend on, so only the import's ordering makes it work. */
const bundle = {
  menus: [menu],
  pages: [page],
  fxRates: [rates],
  filterSets: [filterSet],
  metrics: [ratio, amountTotal, rowCount],
  dimensions: [statusDimension],
  entityTypes: [childType, parentType],
};

/** The write order of R9.21, with each document's 1-based position in its member. */
const WRITE_ORDER: [string, number, string][] = [
  ['entityTypes', 2, 'example'],
  ['entityTypes', 1, 'example_child'],
  ['dimensions', 1, 'example.status'],
  ['metrics', 2, 'amount_total'],
  ['metrics', 3, 'row_count'],
  ['metrics', 1, 'amount_per_row'],
  ['filterSets', 1, 'example_filters'],
  ['fxRates', 1, 'example_rates'],
  ['pages', 1, 'example_page'],
  ['menus', 1, 'example_menu'],
];

const referenceDimension = {
  key: 'example.ref',
  name: 'Reference',
  entityType: 'example',
  field: 'ref',
};

async function lastAuditId(): Promise<string> {
  const [row] = await h.tdb.admin<
    { id: string | null }[]
  >`SELECT max(id)::text AS id FROM audit_log`;
  return row?.id ?? '0';
}

async function auditSince(id: string) {
  return h.tdb.admin<{ action: string; target_type: string; after: unknown }[]>`
    SELECT action, target_type, after FROM audit_log
    WHERE id > ${id}::bigint AND tenant_id = ${tenantA} ORDER BY id`;
}

async function exists(cookie: string, host: string): Promise<Record<string, boolean>> {
  const a = h.as(host, cookie);
  const definitions = (await a.get('/semantic/definitions')).body as { key: string }[];
  const pages = (await a.get('/config/pages')).body as { key: string }[];
  const menus = (await a.get('/config/menus')).body as { key: string }[];
  return {
    entityType: (await a.get('/entity-types/example')).status === 200,
    childType: (await a.get('/entity-types/example_child')).status === 200,
    definitions: definitions.some((d) => ['example.status', 'amount_total'].includes(d.key)),
    page: pages.some((p) => p.key === 'example_page'),
    menu: menus.some((m) => m.key === 'example_menu'),
  };
}

const NOTHING = {
  entityType: false,
  childType: false,
  definitions: false,
  page: false,
  menu: false,
};

beforeAll(async () => {
  h = await startHarness();
  adminA = await h.signIn(HOST_A, 'admin@tenant-a.local');
  adminB = await h.signIn(HOST_B, 'admin@tenant-b.local');
  const [tenant] = await h.tdb.admin<
    { id: string }[]
  >`SELECT id FROM tenants WHERE slug = 'tenant-a'`;
  tenantA = tenant?.id ?? '';
});
afterAll(async () => {
  await h?.stop();
});

describe('configuration import (Spec 09, R9.17 to R9.25)', () => {
  it('refuses a bad mode or dryRun, and a bundle with an unknown member', async () => {
    const a = h.as(HOST_A, adminA);
    expect((await a.post('/config/import?mode=merge').send(bundle)).status).toBe(400);
    expect((await a.post('/config/import?dryRun=yes').send(bundle)).status).toBe(400);
    const unknown = await a.post('/config/import').send({ ...bundle, widgets: [{}] });
    expect(unknown.status).toBe(422);
    expect(unknown.body).toMatchObject({ error: 'validation', problems: [] });
    expect(unknown.body.details.issues[0].message).toMatch(/widgets/);
  });

  it('a dry run reports every document in write order and keeps nothing', async () => {
    const before = await lastAuditId();
    const res = await h.as(HOST_A, adminA).post('/config/import?dryRun=true').send(bundle);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ dryRun: true, mode: 'create' });
    expect((res.body.results as Result[]).map((r) => [r.member, r.item, r.key])).toEqual(
      WRITE_ORDER,
    );
    expect((res.body.results as Result[]).every((r) => r.action === 'created')).toBe(true);
    expect(await exists(adminA, HOST_A)).toEqual(NOTHING);
    expect(await auditSince(before)).toEqual([]);
  });

  it('creates a bundle in dependency order, with configuration objects as drafts', async () => {
    const before = await lastAuditId();
    const res = await h.as(HOST_A, adminA).post('/config/import').send(bundle);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.dryRun).toBe(false);
    expect(res.body.results).toEqual(
      WRITE_ORDER.map(([member, item, key]) => ({ member, item, key, action: 'created' })),
    );

    const a = h.as(HOST_A, adminA);
    const parent = await a.get('/entity-types/example');
    expect(parent.body).toMatchObject({ key: 'example', version: 1 });
    expect((await a.get('/entity-types/example_child')).status).toBe(200);
    const definitions = (await a.get('/semantic/definitions')).body as { key: string }[];
    expect(definitions.map((d) => d.key).sort()).toEqual(
      ['amount_per_row', 'amount_total', 'example.status', 'row_count'].sort(),
    );
    for (const [segment, key] of [
      ['pages', 'example_page'],
      ['menus', 'example_menu'],
      ['filter-sets', 'example_filters'],
      ['fx-rates', 'example_rates'],
    ] as const) {
      const draft = await a.get(`/config/${segment}/${key}?state=draft`);
      expect(draft.body, `${segment}/${key}`).toMatchObject({
        draftVersion: 1,
        publishedVersion: null,
      });
    }

    // R9.21, R9.23: each object's own audit row from its service, then one import row.
    const audit = await auditSince(before);
    expect(audit.map((r) => r.action)).toEqual([
      'entity_types.create',
      'entity_types.create',
      'semantic.create',
      'semantic.create',
      'semantic.create',
      'semantic.create',
      'config.save',
      'config.save',
      'config.save',
      'config.save',
      'config.import',
    ]);
    expect(audit.at(-1)).toMatchObject({
      target_type: 'config_import',
      after: {
        mode: 'create',
        counts: {
          entityTypes: 2,
          dimensions: 1,
          metrics: 3,
          pages: 1,
          menus: 1,
          filterSets: 1,
          fxRates: 1,
        },
      },
    });
  });

  it('in create mode, lists every existing key as a conflict and writes nothing', async () => {
    const before = await lastAuditId();
    const res = await h.as(HOST_A, adminA).post('/config/import').send(bundle);
    expect(res.status).toBe(422);
    const problems = res.body.problems as Problem[];
    expect(problems).toHaveLength(10);
    expect(problems.every((p) => p.message === 'already exists' && p.path === 'key')).toBe(true);
    expect(problems).toContainEqual({
      member: 'metrics',
      item: 1,
      key: 'amount_per_row',
      path: 'key',
      message: 'already exists',
    });
    expect(res.body.details.issues).toContainEqual({
      path: 'entityTypes[2].key',
      message: 'already exists',
    });
    expect(await auditSince(before)).toEqual([]);
  });

  it('in replace mode, updates the entity type at its version and writes new drafts', async () => {
    const changed = {
      entityTypes: [
        {
          ...parentType,
          fields: [...parentType.fields, { key: 'note', name: 'Note', type: 'text' }],
        },
      ],
      metrics: [
        { ...rowCount, name: 'Row count' },
        { key: 'new_count', name: 'New', entityType: 'example', aggregation: 'count' },
      ],
      pages: [{ ...page, title: 'Example, revised' }],
    };
    const res = await h.as(HOST_A, adminA).post('/config/import?mode=replace').send(changed);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ dryRun: false, mode: 'replace' });
    expect(res.body.results).toEqual([
      { member: 'entityTypes', item: 1, key: 'example', action: 'replaced' },
      { member: 'metrics', item: 1, key: 'row_count', action: 'replaced' },
      { member: 'metrics', item: 2, key: 'new_count', action: 'created' },
      { member: 'pages', item: 1, key: 'example_page', action: 'replaced' },
    ]);
    const a = h.as(HOST_A, adminA);
    const parent = await a.get('/entity-types/example');
    expect(parent.body.version).toBe(2);
    expect(parent.body.definition.fields.map((f: { key: string }) => f.key)).toContain('note');
    const draft = await a.get('/config/pages/example_page?state=draft');
    expect(draft.body).toMatchObject({ draftVersion: 2, publishedVersion: null });
    expect(draft.body.document.title).toBe('Example, revised');
    const metrics = (await a.get('/semantic/definitions/metrics')).body as {
      key: string;
      version: number;
      definition: { name: string };
    }[];
    expect(metrics.find((m) => m.key === 'row_count')).toMatchObject({
      version: 2,
      definition: { name: 'Row count' },
    });
  });

  it('refuses with 422 listing every bad document by member, item and path', async () => {
    const before = await lastAuditId();
    const res = await h
      .as(HOST_A, adminA)
      .post('/config/import')
      .send({
        dimensions: [
          referenceDimension,
          { key: 'example.occurred_on', name: 'Date', entityType: 'example' },
          { ...referenceDimension, name: 'Again' },
        ],
        metrics: [{ key: 'bad_sum', name: 'Bad', entityType: 'example', aggregation: 'sum' }],
        pages: [{ kind: 'page', key: 'other_page', permission: 'nothing.registered', widgets: [] }],
      });
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('validation');
    expect(res.body.message).toMatch(/4 problems/);
    const problems = res.body.problems as Problem[];
    expect(problems).toEqual([
      expect.objectContaining({
        member: 'dimensions',
        item: 2,
        key: 'example.occurred_on',
        path: 'field',
      }),
      {
        member: 'dimensions',
        item: 3,
        key: 'example.ref',
        path: 'key',
        message: 'the key example.ref is also used by item 1',
      },
      {
        member: 'metrics',
        item: 1,
        key: 'bad_sum',
        path: 'field',
        message: 'sum needs a field',
      },
      {
        member: 'pages',
        item: 1,
        key: 'other_page',
        path: 'permission',
        message: 'nothing.registered is not registered',
      },
    ]);
    expect(res.body.details.issues).toContainEqual({
      path: 'metrics[1].field',
      message: 'sum needs a field',
    });
    expect(await auditSince(before)).toEqual([]);
    const definitions = (await h.as(HOST_A, adminA).get('/semantic/definitions')).body as {
      key: string;
    }[];
    expect(definitions.map((d) => d.key)).not.toContain('example.ref');
  });

  it('refuses formulas that refer to each other in a cycle', async () => {
    const res = await h
      .as(HOST_A, adminA)
      .post('/config/import?dryRun=true')
      .send({
        metrics: [
          { key: 'loop_a', name: 'Loop A', formula: 'loop_b + 1' },
          { key: 'loop_b', name: 'Loop B', formula: 'loop_a * 2' },
        ],
      });
    expect(res.status).toBe(422);
    const message = 'refers to itself through a cycle: loop_a \u2192 loop_b \u2192 loop_a';
    expect(res.body.problems).toEqual([
      { member: 'metrics', item: 1, key: 'loop_a', path: 'formula', message },
      { member: 'metrics', item: 2, key: 'loop_b', path: 'formula', message },
    ]);
  });

  it('rolls everything back when a write fails, naming the document', async () => {
    const before = await lastAuditId();
    const res = await h
      .as(HOST_A, adminA)
      .post('/config/import')
      .send({
        entityTypes: [
          {
            key: 'example_other',
            name: 'Other',
            fields: [{ key: 'ref', name: 'Reference', type: 'text' }],
            naturalKey: ['ref'],
          },
        ],
        dimensions: [
          referenceDimension,
          { key: 'example.nowhere', name: 'Nowhere', entityType: 'example', field: 'nowhere' },
        ],
        filterSets: [{ ...filterSet, key: 'other_filters' }],
      });
    // The semantic model check refuses the dimension during the write (R9.22).
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/^Import rolled back: dimensions item 2 \(example\.nowhere\)/);
    expect(res.body.details.failed).toEqual({
      member: 'dimensions',
      item: 2,
      key: 'example.nowhere',
    });
    expect(res.body.problems).toEqual([
      expect.objectContaining({ member: 'dimensions', item: 2, key: 'example.nowhere' }),
    ]);
    expect(res.body.problems[0].message).toMatch(/nowhere/);
    expect(res.body.details.issues[0].path).toMatch(/^dimensions\[2\]/);

    const a = h.as(HOST_A, adminA);
    expect((await a.get('/entity-types/example_other')).status).toBe(404);
    const definitions = (await a.get('/semantic/definitions')).body as { key: string }[];
    expect(definitions.map((d) => d.key)).not.toContain('example.ref');
    expect((await a.get('/config/filter-sets/other_filters?state=draft')).status).toBe(404);
    expect(await auditSince(before)).toEqual([]);
  });

  it('refuses the whole request with 403 when one member needs a permission the caller lacks', async () => {
    const roles = (await h.as(HOST_A, adminA).get('/roles')).body as {
      id: string;
      name: string;
    }[];
    const editorRole = roles.find((r) => r.name === 'Editor');
    const created = await h
      .as(HOST_A, adminA)
      .post('/users')
      .send({
        email: 'importer@tenant-a.local',
        password: 'importer-password',
        roleIds: [editorRole?.id],
      });
    expect(created.status).toBe(201);
    const editor = await h.signIn(HOST_A, 'importer@tenant-a.local', 'importer-password');
    const before = await lastAuditId();

    const refused = await h
      .as(HOST_A, editor)
      .post('/config/import')
      .send({
        entityTypes: [{ ...parentType, key: 'example_more' }],
        dimensions: [referenceDimension],
      });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({
      error: 'forbidden',
      details: { permission: 'entity_types.manage' },
    });
    expect(await auditSince(before)).toEqual([]);

    // The members the Editor role may save are imported.
    const allowed = await h
      .as(HOST_A, editor)
      .post('/config/import')
      .send({ dimensions: [referenceDimension] });
    expect(allowed.status, JSON.stringify(allowed.body)).toBe(200);
    expect(allowed.body.results).toEqual([
      { member: 'dimensions', item: 1, key: 'example.ref', action: 'created' },
    ]);
  });

  it("keeps one tenant's import invisible to the other", async () => {
    expect(await exists(adminB, HOST_B)).toEqual(NOTHING);
    // The same keys are free in tenant-b: its dry run finds no conflicts.
    const res = await h.as(HOST_B, adminB).post('/config/import?dryRun=true').send(bundle);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((res.body.results as Result[]).every((r) => r.action === 'created')).toBe(true);
    const tenantB = await h.tdb.admin<{ n: number }[]>`
      SELECT count(*)::int AS n FROM audit_log a JOIN tenants t ON t.id = a.tenant_id
      WHERE t.slug = 'tenant-b' AND a.action = 'config.import'`;
    expect(tenantB[0]?.n).toBe(0);
  });
});
