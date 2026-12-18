import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  checkProposal,
  decodeProposalWire,
  PROPOSAL_KIND_OBJECTS,
  proposalWireSchema,
} from '../src/index';

const SOURCE = '00000000-0000-4000-8000-000000000001';

describe('decodeProposalWire (Spec 06, R6.11, R6.12)', () => {
  it('turns entries, pairs and JSON text back into configuration documents', () => {
    const result = decodeProposalWire(
      {
        explanation: 'A page and a mapping.',
        objects: [
          {
            kind: 'page',
            page: {
              key: 'p',
              permission: 'pages.view',
              filters: [
                { dimension: 'm.status', type: 'in', label: 'Status', defaultJson: '["open"]' },
              ],
              widgets: [
                {
                  type: 'table',
                  x: 0,
                  y: 0,
                  w: 12,
                  h: 4,
                  query: {
                    metrics: ['total'],
                    filters: [{ ref: 'm.status', op: 'in', valueJson: '["open","paid"]' }],
                  },
                  options: [
                    { key: 'title', valueJson: '"Open items"' },
                    { key: 'pageSize', valueJson: '20' },
                  ],
                },
              ],
            },
          },
          {
            kind: 'mapping',
            mapping: {
              entityType: 'm',
              columns: [
                {
                  source: 'Status',
                  target: 'status',
                  transforms: [{ op: 'map_value', map: [{ from: 'Paid', to: 'paid' }] }],
                },
              ],
            },
          },
        ],
      },
      { allowedKinds: ['page', 'mapping'], sourceId: SOURCE },
    );
    expect(result.issues).toEqual([]);
    const [page, mapping] = result.proposal?.objects ?? [];
    expect(page).toMatchObject({
      kind: 'page',
      document: {
        filters: [{ default: ['open'] }],
        widgets: [
          {
            options: { title: 'Open items', pageSize: 20 },
            query: { filters: [{ ref: 'm.status', op: 'in', value: ['open', 'paid'] }] },
          },
        ],
      },
    });
    expect(mapping).toMatchObject({
      kind: 'mapping',
      sourceId: SOURCE,
      document: { columns: [{ transforms: [{ op: 'map_value', map: { Paid: 'paid' } }] }] },
    });
  });

  it('refuses forbidden kinds, kinds the request did not ask for and forbidden properties', () => {
    const result = decodeProposalWire(
      {
        explanation: 'x',
        objects: [
          { kind: 'roles', roles: [{ name: 'Admin' }] },
          { kind: 'page', page: { key: 'p', permission: 'pages.view', widgets: [] } },
          {
            kind: 'metric',
            metric: {
              key: 'n',
              name: 'N',
              entityType: 'm',
              aggregation: 'count',
              permissions: ['a.b'],
            },
          },
        ],
      },
      { allowedKinds: PROPOSAL_KIND_OBJECTS.metric },
    );
    expect(result.proposal).toBeNull();
    expect(result.issues.map((i) => i.path)).toEqual(
      expect.arrayContaining([
        'objects.0.kind',
        'objects.1.kind',
        'objects.2.document.permissions',
      ]),
    );
    expect(result.issues.find((i) => i.path === 'objects.0.kind')?.message).toMatch(
      /never creates or changes roles/,
    );
    // What could be decoded is kept, so the approver sees what the model said.
    expect(result.decoded.objects).toHaveLength(3);
  });

  it('reports bad JSON text and transform parts their op does not take', () => {
    const result = decodeProposalWire(
      {
        explanation: 'x',
        objects: [
          {
            kind: 'mapping',
            mapping: {
              entityType: 'm',
              columns: [{ source: 'A', target: 'a', transforms: [{ op: 'trim', format: 'x' }] }],
            },
          },
          {
            kind: 'metric',
            metric: {
              key: 'n',
              name: 'N',
              entityType: 'm',
              aggregation: 'count',
              filters: [{ ref: 'm.a', op: 'eq', valueJson: '{oops' }],
            },
          },
        ],
      },
      { allowedKinds: ['mapping', 'metric'], sourceId: SOURCE },
    );
    expect(result.issues).toEqual(
      expect.arrayContaining([
        {
          path: 'objects.0.document.columns.0.transforms.0.format',
          message: 'trim takes no format',
        },
        { path: 'objects.1.document.filters.0.value', message: 'not valid JSON text' },
      ]),
    );
  });

  it('runs the configuration schemas on the decoded documents', () => {
    const result = decodeProposalWire(
      {
        explanation: 'x',
        objects: [
          {
            kind: 'entity_type',
            entityType: {
              key: 'e',
              name: 'E',
              fields: [{ key: 'a', name: 'A', type: 'text' }],
              naturalKey: ['missing'],
            },
          },
        ],
      },
      { allowedKinds: ['entity_type'] },
    );
    expect(result.issues).toEqual([
      { path: 'objects.0.document.naturalKey.0', message: 'unknown field missing' },
    ]);
  });

  it('builds a wire schema with only the requested kinds', () => {
    const json = z.toJSONSchema(proposalWireSchema(['metric']), { io: 'output' }) as unknown as {
      properties: { objects: { items: { properties: Record<string, unknown> } } };
    };
    expect(Object.keys(json.properties.objects.items.properties).sort()).toEqual([
      'kind',
      'metric',
    ]);
  });
});

describe('checkProposal (Spec 06, R6.15)', () => {
  const page = {
    kind: 'page',
    key: 'p',
    permission: 'pages.view',
    widgets: [
      { type: 'kpi_card', x: 0, y: 0, w: 4, h: 2, query: { metrics: ['total'] }, options: {} },
    ],
  };
  const mapping = {
    kind: 'mapping',
    entityType: 'movement',
    columns: [{ source: 'amount', target: 'amount' }],
  };

  it('accepts an edited proposal in the stored form and keeps the platform source', () => {
    const result = checkProposal(
      {
        explanation: 'Edited.',
        objects: [{ kind: 'mapping', document: mapping }],
      },
      { allowedKinds: PROPOSAL_KIND_OBJECTS.mapping, sourceId: SOURCE },
    );
    expect(result.issues).toEqual([]);
    expect(result.proposal?.objects[0]).toMatchObject({ kind: 'mapping', sourceId: SOURCE });
    const page2 = checkProposal(
      { explanation: 'A page.', objects: [{ kind: 'page', document: page }] },
      { allowedKinds: PROPOSAL_KIND_OBJECTS.page },
    );
    expect(page2.issues).toEqual([]);
  });

  it('runs the schemas, the allowed kinds and the refusals again', () => {
    const result = checkProposal(
      {
        explanation: 'Edited.',
        objects: [
          { kind: 'page', document: { ...page, widgets: 'none' } },
          { kind: 'metric', document: { key: 'x' } },
          { kind: 'permission', document: { key: 'finance.view' } },
          { kind: 'mapping', sourceId: SOURCE, document: mapping },
        ],
      },
      { allowedKinds: PROPOSAL_KIND_OBJECTS.page },
    );
    expect(result.proposal).toBeNull();
    const paths = result.issues.map((i) => i.path);
    expect(paths).toContain('objects.0.document.widgets');
    expect(paths).toContain('objects.1.kind');
    expect(paths).toContain('objects.3.kind');
    expect(result.issues.find((i) => i.path === 'objects.2.kind')?.message).toMatch(
      /never creates or changes permission/,
    );
    expect(result.decoded.objects).toHaveLength(4);
  });

  it('refuses a changed source and forbidden properties', () => {
    const result = checkProposal(
      {
        explanation: 'Edited.',
        objects: [
          {
            kind: 'mapping',
            sourceId: '00000000-0000-4000-8000-000000000002',
            document: { ...mapping, schedule: '0 * * * *' },
          },
        ],
      },
      { allowedKinds: PROPOSAL_KIND_OBJECTS.mapping, sourceId: SOURCE },
    );
    expect(result.issues.map((i) => i.path)).toEqual(
      expect.arrayContaining(['objects.0.sourceId', 'objects.0.document.schedule']),
    );
  });
});
