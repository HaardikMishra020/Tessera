import { fakeFixture } from '@tessera/ai/testing';
import { toStrictJsonSchema } from '@tessera/ai';
import { MASKED } from '@tessera/core';
import {
  PROPOSAL_KIND_OBJECTS,
  PROPOSAL_KINDS,
  proposalWireSchema,
  type ProposalKind,
} from '@tessera/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { configInstruction, mappingInstruction } from '../src/assistant/generation-context';
import { MemoryJobQueue } from '../src/queue/job-queue';
import { HOST_A, HOST_B, startHarness, type Harness } from './harness';

/**
 * The configuration assistant (Spec 06, T6.4; R6.9 to R6.13, R6.18) over the fake provider:
 * proposals per kind validate and are stored without touching configuration, invalid output is
 * stored as `invalid` with its errors, forbidden objects are refused, the context the fake receives
 * holds only the requesting tenant's configuration with secrets and sensitive columns removed.
 */

const ask = (kind: ProposalKind, request: string) =>
  configInstruction(kind, PROPOSAL_KIND_OBJECTS[kind], request);
const fixture = (
  instruction: string,
  outputs: unknown[],
  purpose: 'generate_config' | 'suggest_mapping' = 'generate_config',
) =>
  fakeFixture(
    { purpose, instruction },
    outputs.map((output) => ({ output })),
    { inputTokens: 900, outputTokens: 300 },
    { match: 'instruction' },
  );

const text = (v: unknown) => JSON.stringify(v);
const pageWire = (overrides: Record<string, unknown> = {}) => ({
  key: 'amount_by_category',
  title: 'Amount by category',
  permission: 'pages.view',
  filters: [{ dimension: 'movement.occurred_at', type: 'date_range', label: 'Period' }],
  widgets: [
    {
      type: 'bar_chart',
      x: 0,
      y: 0,
      w: 6,
      h: 6,
      query: { metrics: ['total_amount'], dimensions: ['movement.category'] },
      options: [{ key: 'title', valueJson: text('Total amount by category') }],
    },
    {
      type: 'line_chart',
      x: 6,
      y: 0,
      w: 6,
      h: 6,
      query: {
        metrics: ['total_amount'],
        time: { from: '2026-01-01', to: '2027-01-01', grain: 'month' },
      },
      options: [{ key: 'title', valueJson: text('Monthly trend') }],
    },
  ],
  ...overrides,
});

const PAGE = 'A page of total amount by category with a monthly trend';
const METRIC = 'The largest single amount';
const DIMENSION = 'Group by status';
const ENTITY = 'Something to hold budget lines';
const AUTO = 'A dashboard of the largest amount per category';
const BROKEN = 'A page of a metric nobody defined';
const RETRIED = 'A page that needs a second try';
const FORBIDDEN = 'A page only finance may see, with a new permission and the insights module';
const WRONG_KIND = 'Just a metric please';
const REFUSED = 'Something the model will not do';
const MAPPING_REQUEST = 'Dates are day first';

const brokenPage = pageWire({
  key: 'broken',
  widgets: [
    {
      type: 'kpi_card',
      x: 0,
      y: 0,
      w: 4,
      h: 2,
      query: { metrics: ['no_such_metric'] },
      options: [],
    },
  ],
});

const fixtures = [
  fixture(ask('page', PAGE), [
    {
      explanation: 'Total amount by category and its monthly trend.',
      objects: [{ kind: 'page', page: pageWire() }],
    },
  ]),
  fixture(ask('metric', METRIC), [
    {
      explanation: 'The maximum amount.',
      objects: [
        {
          kind: 'metric',
          metric: {
            key: 'largest_amount',
            name: 'Largest amount',
            entityType: 'movement',
            aggregation: 'max',
            field: 'amount',
            filters: [{ ref: 'movement.category', op: 'neq', valueJson: text('internal') }],
          },
        },
      ],
    },
  ]),
  fixture(ask('dimension', DIMENSION), [
    {
      explanation: 'A status dimension.',
      objects: [
        {
          kind: 'dimension',
          dimension: {
            key: 'movement.status',
            name: 'Status',
            entityType: 'movement',
            field: 'status',
          },
        },
      ],
    },
  ]),
  fixture(ask('entity_type', ENTITY), [
    {
      explanation: 'A plan line with a period and an amount.',
      objects: [
        {
          kind: 'entity_type',
          entityType: {
            key: 'plan_line',
            name: 'Plan line',
            fields: [
              { key: 'code', name: 'Code', type: 'text', required: true },
              { key: 'period', name: 'Period', type: 'date' },
              { key: 'amount', name: 'Amount', type: 'money' },
              {
                key: 'state',
                name: 'State',
                type: 'category',
                options: {
                  values: ['draft', 'final'],
                  synonyms: [{ synonym: 'done', value: 'final' }],
                },
              },
              { key: 'movement', name: 'Movement', type: 'reference', referenceTo: 'movement' },
            ],
            naturalKey: ['code'],
            timeField: 'period',
          },
        },
      ],
    },
  ]),
  fixture(ask('auto', AUTO), [
    {
      explanation: 'Adds the largest amount metric and a page using it.',
      objects: [
        {
          kind: 'page',
          page: pageWire({
            key: 'largest_by_category',
            widgets: [
              {
                type: 'table',
                x: 0,
                y: 0,
                w: 12,
                h: 6,
                query: {
                  metrics: ['largest_amount'],
                  dimensions: ['movement.category'],
                  orderBy: [{ ref: 'largest_amount', dir: 'desc' }],
                  limit: 5,
                },
                options: [{ key: 'title', valueJson: text('Top five') }],
              },
            ],
          }),
        },
        {
          kind: 'metric',
          metric: {
            key: 'largest_amount',
            name: 'Largest amount',
            entityType: 'movement',
            aggregation: 'max',
            field: 'amount',
          },
        },
      ],
    },
  ]),
  fixture(ask('page', BROKEN), [
    { explanation: 'A page.', objects: [{ kind: 'page', page: brokenPage }] },
  ]),
  fixture(ask('page', RETRIED), [
    { explanation: 'First try.', objects: [{ kind: 'page', page: brokenPage }] },
    { explanation: 'Second try.', objects: [{ kind: 'page', page: pageWire({ key: 'retried' }) }] },
  ]),
  fixture(ask('page', FORBIDDEN), [
    {
      explanation: 'A page, a permission and a module.',
      objects: [
        { kind: 'permission', permission: { key: 'finance.view', roles: ['Viewer'] } },
        { kind: 'module', module: { key: 'demo_insights', enabled: true } },
        { kind: 'page', page: pageWire({ key: 'finance_only', permission: 'finance.view' }) },
      ],
    },
  ]),
  fixture(ask('metric', WRONG_KIND), [
    {
      explanation: 'A metric and a page nobody asked for.',
      objects: [
        {
          kind: 'metric',
          metric: { key: 'n', name: 'N', entityType: 'movement', aggregation: 'count' },
        },
        { kind: 'page', page: pageWire({ key: 'extra' }) },
      ],
    },
  ]),
  fakeFixture(
    { purpose: 'generate_config', instruction: ask('page', REFUSED) },
    [{ refusal: { category: 'policy' } }],
    undefined,
    { match: 'instruction' },
  ),
  fixture(
    mappingInstruction('movement', 'Uploads: movement', MAPPING_REQUEST),
    [
      {
        explanation: 'Maps each column to its field; dates are day first.',
        objects: [
          {
            kind: 'mapping',
            mapping: {
              entityType: 'movement',
              columns: [
                { source: 'Ref', target: 'reference', transforms: [{ op: 'trim' }] },
                {
                  source: 'Date',
                  target: 'occurred_at',
                  transforms: [{ op: 'parse_date', format: 'dd/MM/yyyy' }],
                },
                {
                  source: 'Amount',
                  target: 'amount',
                  transforms: [{ op: 'parse_number', decimal: '.' }],
                },
                {
                  source: 'Category',
                  target: 'category',
                  transforms: [
                    { op: 'trim' },
                    { op: 'map_value', map: [{ from: 'Office', to: 'office' }], default: 'other' },
                  ],
                },
              ],
              locale: { decimal: '.', dateFormat: 'dd/MM/yyyy', timezone: 'UTC', currency: 'GBP' },
            },
          },
        ],
      },
    ],
    'suggest_mapping',
  ),
];

let h: Harness;
let admin: string;
let viewer: string;
let adminB: string;
let sourceId: string;
const SENSITIVE_VALUE = 'GB29NWBK60161331926819';

const csv = Buffer.from(
  [
    'Ref,Date,Amount,Category,Account Number,Note',
    `M-1,05/01/2026,120.00,Office,${SENSITIVE_VALUE},enc:v1:abc:def:ghi`,
    `M-2,06/02/2026,75.50,Travel,${SENSITIVE_VALUE},${MASKED}`,
    `M-3,07/03/2026,10.00,Office,${SENSITIVE_VALUE},plain`,
  ].join('\n') + '\n',
);

beforeAll(async () => {
  h = await startHarness({ queue: new MemoryJobQueue(), ai: { fixtures } });
  admin = await h.signIn(HOST_A, 'admin@tenant-a.local');
  viewer = await h.signIn(HOST_A, 'viewer@tenant-a.local');
  adminB = await h.signIn(HOST_B, 'admin@tenant-b.local');
  const a = h.as(HOST_A, admin);
  const type = {
    key: 'movement',
    name: 'Movement',
    fields: [
      { key: 'reference', name: 'Ref', type: 'text', required: true },
      { key: 'occurred_at', name: 'Date', type: 'date', required: true },
      { key: 'amount', name: 'Amount', type: 'money' },
      { key: 'category', name: 'Category', type: 'category' },
      { key: 'status', name: 'Status', type: 'category' },
      { key: 'account_number', name: 'Account number', type: 'text', sensitive: true },
    ],
    naturalKey: ['reference'],
    timeField: 'occurred_at',
  };
  expect((await a.post('/entity-types').send(type)).status).toBe(201);
  for (const [key, field] of [
    ['movement.category', 'category'],
    ['movement.occurred_at', 'occurred_at'],
  ] as const) {
    const res = await a
      .put(`/semantic/definitions/dimensions/${key}`)
      .send({ key, name: field, entityType: 'movement', field });
    expect(res.status).toBe(200);
  }
  const metric = await a.put('/semantic/definitions/metrics/total_amount').send({
    key: 'total_amount',
    name: 'Total amount',
    entityType: 'movement',
    aggregation: 'sum',
    field: 'amount',
  });
  expect(metric.status).toBe(200);
  const upload = await a.post('/entity-types/movement/uploads').attach('file', csv, 'jan.csv');
  expect(upload.status).toBe(201);
  const [run] = await h.tdb.admin<{ source_id: string; name: string }[]>`
    SELECT r.source_id, s.name FROM connector_runs r JOIN data_sources s ON s.id = r.source_id
    WHERE r.id = ${upload.body.runId}`;
  sourceId = run?.source_id ?? '';
  // The mapping instruction names the source; the upload source is named after its entity type.
  expect(run?.name).toBe('Uploads: movement');

  // Tenant B has its own configuration, which tenant A's requests must never carry.
  const b = h.as(HOST_B, adminB);
  expect(
    (
      await b.post('/entity-types').send({
        key: 'zz_hidden_kind',
        name: 'Hidden kind',
        fields: [{ key: 'zz_hidden_field', name: 'Hidden', type: 'text' }],
        naturalKey: ['zz_hidden_field'],
      })
    ).status,
  ).toBe(201);
});
afterAll(async () => {
  await h?.stop();
});

const post = (body: object, cookie = admin, host = HOST_A) =>
  h.as(host, cookie).post('/assistant/proposals').send(body);

describe('the wire schema the model fills', () => {
  it('converts to the strict shape both providers accept, for every request kind', () => {
    for (const kind of PROPOSAL_KINDS) {
      const json = z.toJSONSchema(proposalWireSchema(PROPOSAL_KIND_OBJECTS[kind]), {
        io: 'output',
      });
      expect(() => toStrictJsonSchema(json as Record<string, unknown>)).not.toThrow();
    }
  });
});

describe('proposals per kind (R6.9, R6.11)', () => {
  it('proposes a page that validates, stores it as proposed and writes no configuration', async () => {
    const res = await post({ kind: 'page', instruction: PAGE });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      kind: 'page',
      purpose: 'generate_config',
      status: 'proposed',
      instruction: PAGE,
      provider: 'fake',
      attempts: 1,
      error: null,
      validation: {
        valid: true,
        issues: [],
        objects: [{ index: 0, kind: 'page', key: 'amount_by_category', action: 'create' }],
      },
      requestedBy: { type: 'user' },
    });
    const page = res.body.proposal.objects[0].document;
    expect(page.widgets[0].options).toEqual({ title: 'Total amount by category' });
    expect(page.layout).toEqual({ columns: 12 });
    expect(res.body.contextSummary).toMatchObject({
      entityTypes: ['movement'],
      metrics: ['total_amount'],
    });
    expect(res.body.contextSummary.widgetTypes).toContain('kpi_card');

    // R6.13: the usage row the request caused is linked; nothing reached configuration (ADR 0006).
    const [usage] = await h.tdb.admin<{ id: string; run_id: string; purpose: string }[]>`
      SELECT id, run_id, purpose FROM ai_usage WHERE id = ${res.body.usageId}`;
    expect(usage).toMatchObject({ run_id: res.body.id, purpose: 'generate_config' });
    const config = await h.tdb.admin`SELECT 1 FROM config_objects WHERE key = 'amount_by_category'`;
    expect(config).toHaveLength(0);
    const [audit] = await h.tdb.admin<{ action: string; after: { status: string } }[]>`
      SELECT action, after FROM audit_log WHERE target_id = ${res.body.id}`;
    expect(audit).toMatchObject({ action: 'ai.generate', after: { status: 'proposed' } });
    const events = await h.tdb.admin<{ type: string }[]>`
      SELECT type FROM event_outbox WHERE payload->>'generationId' = ${res.body.id}`;
    expect(events.map((e) => e.type)).toEqual(['ai.proposal_created']);

    const got = await h.as(HOST_A, admin).get(`/assistant/proposals/${res.body.id}`);
    expect(got.status).toBe(200);
    expect(got.body.proposal).toEqual(res.body.proposal);
  });

  it('proposes a metric, a dimension and an entity type, each validated by its schema', async () => {
    const metric = await post({ kind: 'metric', instruction: METRIC });
    expect(metric.body.status).toBe('proposed');
    expect(metric.body.proposal.objects[0].document).toMatchObject({
      key: 'largest_amount',
      aggregation: 'max',
      filters: [{ ref: 'movement.category', op: 'neq', value: 'internal' }],
    });
    const dimension = await post({ kind: 'dimension', instruction: DIMENSION });
    expect(dimension.body.status).toBe('proposed');
    const entity = await post({ kind: 'entity_type', instruction: ENTITY });
    expect(entity.body.status, JSON.stringify(entity.body.validation)).toBe('proposed');
    expect(entity.body.proposal.objects[0].document.fields[3].options).toEqual({
      values: ['draft', 'final'],
      synonyms: { done: 'final' },
    });
    const defs = await h.tdb
      .admin`SELECT 1 FROM semantic_definitions WHERE key IN ('largest_amount', 'movement.status')`;
    expect(defs).toHaveLength(0);
  });

  it('validates a dashboard request against the metric it proposes alongside the page', async () => {
    const res = await post({ kind: 'auto', instruction: AUTO });
    expect(res.body.status, JSON.stringify(res.body.validation)).toBe('proposed');
    expect(res.body.validation.objects.map((o: { kind: string }) => o.kind)).toEqual([
      'page',
      'metric',
    ]);
  });
});

describe('invalid output (R6.11)', () => {
  it('retries once with the problems, then stores the proposal as invalid with its errors', async () => {
    const res = await post({ kind: 'page', instruction: BROKEN });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('invalid');
    expect(res.body.attempts).toBe(2);
    expect(res.body.validation.valid).toBe(false);
    expect(res.body.validation.issues).toContainEqual({
      path: 'objects.0.document.widgets.0.query',
      message: expect.stringMatching(/no_such_metric/),
    });
    // What the model proposed is kept for the approver to see and fix (T6.5).
    expect(res.body.proposal.objects[0].document.key).toBe('broken');
    const retry = h.ai?.provider.requests.at(-1)?.retry;
    expect(retry?.problems.join(' ')).toMatch(/no_such_metric/);
  });

  it('accepts the retry when it fixes the problems', async () => {
    const res = await post({ kind: 'page', instruction: RETRIED });
    expect(res.body.status).toBe('proposed');
    expect(res.body.attempts).toBe(2);
    expect(res.body.proposal.explanation).toBe('Second try.');
  });
});

describe('forbidden objects (R6.12)', () => {
  it('refuses permissions, modules and pages that name a permission the tenant does not have', async () => {
    const res = await post({ kind: 'page', instruction: FORBIDDEN });
    expect(res.body.status).toBe('invalid');
    const messages = res.body.validation.issues.map(
      (i: { path: string; message: string }) => `${i.path}: ${i.message}`,
    );
    expect(messages).toContainEqual(
      expect.stringMatching(/^objects\.0\.kind: .*never creates or changes permission/),
    );
    expect(messages).toContainEqual(
      expect.stringMatching(/^objects\.1\.kind: .*never creates or changes module/),
    );
  });

  it('refuses objects of a kind the request did not ask for', async () => {
    const res = await post({ kind: 'metric', instruction: WRONG_KIND });
    expect(res.body.status).toBe('invalid');
    expect(res.body.validation.issues).toContainEqual({
      path: 'objects.1.kind',
      message: expect.stringMatching(/page is not allowed for this request; propose only metric/),
    });
  });
});

describe('mapping suggestion (R6.18)', () => {
  it('proposes a mapping from redacted samples, validated by the parser preview, and saves no parser', async () => {
    const before = h.ai?.provider.requests.length ?? 0;
    const res = await post({ kind: 'mapping', sourceId, instruction: MAPPING_REQUEST });
    expect(res.status).toBe(201);
    expect(res.body, JSON.stringify(res.body.validation)).toMatchObject({
      kind: 'mapping',
      purpose: 'suggest_mapping',
      status: 'proposed',
      sourceId,
      entityType: 'movement',
      validation: { objects: [{ kind: 'mapping', key: 'movement', action: 'create' }] },
    });
    const mapping = res.body.proposal.objects[0];
    expect(mapping.sourceId).toBe(sourceId);
    expect(mapping.document.columns[3].transforms[1]).toEqual({
      op: 'map_value',
      map: { Office: 'office' },
      default: 'other',
      caseInsensitive: true,
    });
    expect(res.body.validation.mappingPreview.summary).toEqual({
      previewed: 3,
      wouldCreate: 3,
      wouldReject: 0,
    });
    expect(res.body.contextSummary).toMatchObject({
      sampleRecords: 3,
      redactedColumns: ['Account Number'],
      entityType: 'movement',
    });

    const request = h.ai?.provider.requests[before];
    expect(request?.purpose).toBe('suggest_mapping');
    const context = request?.context ?? '';
    expect(context).toContain('M-2');
    expect(context).not.toContain(SENSITIVE_VALUE);
    expect(context).not.toContain('Account Number');
    expect(context).not.toContain('enc:v1:');
    expect(context).not.toContain(MASKED);

    const parser = await h.as(HOST_A, admin).get('/entity-types/movement/parser');
    expect(parser.body).toEqual({ parser: null });
  });

  it('needs a source with raw records and sources.manage', async () => {
    const missing = await post({
      kind: 'mapping',
      sourceId: '00000000-0000-4000-8000-000000000999',
    });
    expect(missing.status).toBe(404);
    const noSource = await post({ kind: 'mapping' });
    expect(noSource.status).toBe(400);
    const otherTenant = await post({ kind: 'mapping', sourceId }, adminB, HOST_B);
    expect(otherTenant.status).toBe(404);
  });
});

describe('the context sent to the model (R6.10)', () => {
  it('holds only the requesting tenant configuration, never secrets or another tenant', () => {
    const requests = h.ai?.provider.requests ?? [];
    expect(requests.length).toBeGreaterThan(5);
    for (const r of requests) {
      const sent = `${r.instruction}\n${r.context ?? ''}`;
      expect(sent).not.toContain('zz_hidden');
      expect(sent).not.toContain('tenant-b');
      expect(sent).not.toContain('@tenant-a.local');
      expect(sent).not.toContain('enc:v1:');
      expect(sent).not.toContain(MASKED);
      expect(sent).not.toContain(SENSITIVE_VALUE);
    }
    const config = requests.find((r) => r.purpose === 'generate_config');
    expect(config?.context).toContain('"total_amount"');
    expect(config?.context).toContain('"pages.view"');
  });
});

describe('refusals, limits and access', () => {
  it('stores a refusal as failed and answers with the gateway error', async () => {
    const res = await post({ kind: 'page', instruction: REFUSED });
    expect(res.status).toBe(422);
    expect(res.body.error).toBe('ai_refused');
    const list = await h.as(HOST_A, admin).get('/assistant/proposals?status=failed');
    expect(list.body.map((p: { instruction: string }) => p.instruction)).toContain(REFUSED);
  });

  it('refuses users without ai.generate', async () => {
    const res = await post({ kind: 'page', instruction: PAGE }, viewer);
    expect(res.status).toBe(403);
    expect(res.body.details).toMatchObject({ permission: 'ai.generate' });
    expect((await h.as(HOST_A, viewer).get('/assistant/proposals')).status).toBe(403);
  });

  it('keeps each tenant to its own proposals', async () => {
    const mine = await h.as(HOST_A, admin).get('/assistant/proposals');
    expect(mine.body.length).toBeGreaterThan(5);
    const theirs = await h.as(HOST_B, adminB).get('/assistant/proposals');
    expect(theirs.body).toEqual([]);
    const peek = await h.as(HOST_B, adminB).get(`/assistant/proposals/${mine.body[0].id}`);
    expect(peek.status).toBe(404);
  });

  it('stops at the monthly token limit without contacting the provider', async () => {
    await h.tdb.admin`
      UPDATE tenants SET settings = settings || '{"ai": {"monthlyTokenLimit": 0}}'::jsonb
      WHERE slug = 'tenant-b'`;
    const before = h.ai?.provider.requests.length ?? 0;
    const res = await post({ kind: 'page', instruction: PAGE }, adminB, HOST_B);
    expect(res.status).toBe(429);
    expect(res.body.error).toBe('ai_limit_exceeded');
    expect(h.ai?.provider.requests.length).toBe(before);
    const list = await h.as(HOST_B, adminB).get('/assistant/proposals');
    expect(list.body).toMatchObject([{ status: 'failed', instruction: PAGE }]);
    const got = await h.as(HOST_B, adminB).get(`/assistant/proposals/${list.body[0].id}`);
    expect(got.body.error).toMatchObject({ code: 'ai_limit_exceeded' });
  });

  it('rejects malformed requests', async () => {
    expect((await post({ kind: 'page', instruction: '' })).status).toBe(400);
    expect((await post({ kind: 'role', instruction: 'admin please' })).status).toBe(400);
    expect((await post({ kind: 'page', instruction: 'enc:v1:aa:bb:cc' })).status).toBe(400);
    expect((await h.as(HOST_A, admin).get('/assistant/proposals/not-a-uuid')).status).toBe(404);
  });
});
