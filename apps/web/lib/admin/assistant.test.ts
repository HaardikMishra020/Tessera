import { describe, expect, it } from 'vitest';
import {
  authorLabel,
  createdObjectHref,
  issuesForObject,
  objectKey,
  objectSummary,
  pendingReferences,
  proposalLevelIssues,
  recentFor,
  requestErrorMessage,
  statusLabel,
  unpreviewableReferences,
  type ProposalSummaryView,
} from './assistant';

describe('assistant screen helpers', () => {
  it('labels every status in plain words and passes unknown ones through', () => {
    expect(statusLabel('proposed')).toBe('Awaiting review');
    expect(statusLabel('invalid')).toBe('Invalid');
    expect(statusLabel('failed')).toBe('Failed');
    expect(statusLabel('approved')).toBe('Approved');
    expect(statusLabel('rejected')).toBe('Rejected');
    expect(statusLabel('later')).toBe('later');
  });

  it('turns gateway failures into plain words', () => {
    expect(requestErrorMessage({ status: 429, message: 'used 10 of 10' })).toMatch(
      /AI limit for the month.*used 10 of 10/,
    );
    expect(requestErrorMessage({ status: 422, message: 'declined' })).toMatch(
      /declined this request.*Rephrase/,
    );
    expect(requestErrorMessage({ status: 502, message: 'timeout' })).toMatch(
      /AI provider could not be reached/,
    );
    expect(requestErrorMessage({ status: 400, message: 'instruction is required' })).toBe(
      'The request was not accepted: instruction is required',
    );
    expect(requestErrorMessage({ status: 500, message: 'boom' })).toBe('boom');
  });

  it('links each created draft to the screen where it is reviewed', () => {
    expect(createdObjectHref({ kind: 'page', key: 'a_page' })).toBe('/admin/pages/a_page/build');
    expect(createdObjectHref({ kind: 'metric', key: 'm' })).toBe('/admin/semantic/metrics/m');
    expect(createdObjectHref({ kind: 'dimension', key: 'd.x' })).toBe(
      '/admin/semantic/dimensions/d.x',
    );
    expect(createdObjectHref({ kind: 'entity_type', key: 'thing' })).toBe(
      '/admin/entity-types/thing',
    );
    expect(createdObjectHref({ kind: 'mapping', key: 'thing', sourceId: 's-1' })).toBe(
      '/admin/sources/s-1#mapping',
    );
    expect(createdObjectHref({ kind: 'mapping', key: 'thing' })).toBeNull();
  });

  it('puts each issue beside its object and keeps the rest at proposal level', () => {
    const issues = [
      { path: 'objects.0.document.key', message: 'a' },
      { path: 'objects.1', message: 'b' },
      { path: 'objects.10.kind', message: 'c' },
      { path: 'explanation', message: 'd' },
      { path: 'objects', message: 'e' },
    ];
    expect(issuesForObject(issues, 1).map((i) => i.message)).toEqual(['b']);
    expect(issuesForObject(issues, 0).map((i) => i.message)).toEqual(['a']);
    expect(proposalLevelIssues(issues).map((i) => i.message)).toEqual(['d', 'e']);
  });

  it('summarises objects of each kind readably', () => {
    expect(
      objectSummary({
        kind: 'metric',
        document: {
          key: 'largest',
          name: 'Largest',
          entityType: 'thing',
          aggregation: 'max',
          field: 'size',
          format: { kind: 'number' },
        },
      }),
    ).toEqual(['Name: Largest', 'Aggregation: max of thing.size', 'Format: number']);
    expect(
      objectSummary({
        kind: 'page',
        document: {
          key: 'p',
          title: 'A page',
          permission: 'pages.view',
          filters: [{ dimension: 'thing.kind', label: 'Kind' }],
          widgets: [{ type: 'kpi_card' }, { type: 'bar_chart' }],
        },
      }),
    ).toEqual([
      'Name: A page',
      '2 widgets: kpi_card, bar_chart',
      'Page filters: Kind',
      'Needs permission: pages.view',
    ]);
    expect(
      objectSummary({
        kind: 'entity_type',
        document: {
          key: 'thing',
          name: 'Thing',
          fields: [{ key: 'size', type: 'number' }],
          naturalKey: ['size'],
        },
      }),
    ).toEqual(['Name: Thing', '1 field: size (number)', 'Identified by: size']);
    expect(
      objectSummary({
        kind: 'mapping',
        sourceId: 's',
        document: { entityType: 'thing', columns: [{ source: 'a', target: 'size' }] },
      }),
    ).toEqual(["Maps the source's records to thing", 'Columns: a → size']);
    expect(objectSummary({ kind: 'dimension', document: { entityType: 't', field: 'f' } })).toEqual(
      ['Groups by t.f'],
    );
    expect(objectSummary({ kind: 'metric', document: null })).toEqual([]);
  });

  it('reads the key of an object, a mapping by its target', () => {
    expect(objectKey({ kind: 'page', document: { key: 'p' } })).toBe('p');
    expect(objectKey({ kind: 'mapping', document: { entityType: 't' } })).toBe('t');
    expect(objectKey({ kind: 'page', document: 'nonsense' })).toBe('');
  });

  it('previews only widgets that use nothing the proposal has yet to create', () => {
    const objects = [
      { kind: 'metric', document: { key: 'largest' } },
      { kind: 'metric', document: { key: 'existing_total' } },
      { kind: 'entity_type', document: { key: 'fresh' } },
      { kind: 'page', document: { key: 'p' } },
    ];
    const pending = pendingReferences(objects, [
      { index: 0, kind: 'metric', key: 'largest', action: 'create' },
      { index: 1, kind: 'metric', key: 'existing_total', action: 'update' },
      { index: 2, kind: 'entity_type', key: 'fresh', action: 'create' },
      { index: 3, kind: 'page', key: 'p', action: 'create' },
    ]);
    expect(pending).toEqual({ keys: ['largest'], prefixes: ['fresh.'] });
    expect(unpreviewableReferences({ query: { metrics: ['existing_total'] } }, pending)).toEqual(
      [],
    );
    expect(
      unpreviewableReferences(
        { query: { metrics: ['largest'], orderBy: [{ ref: 'largest', dir: 'desc' }] } },
        pending,
      ),
    ).toEqual(['largest']);
    expect(
      unpreviewableReferences({ query: { metrics: ['x'], dimensions: ['fresh.kind'] } }, pending),
    ).toEqual(['fresh.kind']);
    expect(unpreviewableReferences({ options: { metric: 'largest' } }, pending)).toEqual([
      'largest',
    ]);
    expect(unpreviewableReferences({}, pending)).toEqual([]);
  });

  it('names the assistant and the approver of an AI version', () => {
    const names = new Map([['u-1', 'approver@example.test']]);
    expect(authorLabel({ type: 'ai', id: 'u-1', generationId: '0123456789abcdef' }, names)).toBe(
      'Proposed by the assistant (proposal 01234567), approved by approver@example.test',
    );
    expect(authorLabel({ type: 'ai', id: 'u-2' })).toBe(
      'Proposed by the assistant, approved by u-2',
    );
    expect(authorLabel({ type: 'user', id: 'u-1' }, names)).toBe('user approver@example.test');
    expect(authorLabel({ type: 'system', id: null })).toBe('system');
  });

  it("lists only the signed-in user's own recent requests", () => {
    const row = (id: string, by: string | null): ProposalSummaryView => ({
      id,
      kind: 'page',
      status: 'proposed',
      instruction: '',
      objects: [],
      issueCount: 0,
      requestedBy: { type: 'user', id: by },
      createdAt: '2026-12-18T10:00:00Z',
    });
    const rows = [row('a', 'me'), row('b', 'other'), row('c', 'me'), row('d', 'me')];
    expect(recentFor(rows, 'me', 2).map((r) => r.id)).toEqual(['a', 'c']);
    expect(recentFor(rows, null)).toEqual([]);
  });
});
