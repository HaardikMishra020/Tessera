import { describe, expect, it } from 'vitest';
import {
  confidenceLabel,
  formatFieldValue,
  formatPayload,
  lineageHeadline,
  parserLabel,
  recordColumns,
  triggerLabel,
  type LineageEntryView,
  type RecordLineageView,
} from './lineage';

function entry(overrides: Partial<LineageEntryView>): LineageEntryView {
  return {
    rawRecordId: 'r1',
    externalId: 'row:2',
    fetchedAt: '2026-12-18T09:00:00.000Z',
    linkedAt: '2026-12-18T09:00:01.000Z',
    payload: { Ref: 'A' },
    source: { id: 's1', name: 'Uploads: x', connectorType: 'upload', connectorName: 'File upload' },
    run: {
      id: 'run1',
      trigger: 'upload',
      status: 'succeeded',
      startedAt: '2026-12-18T09:00:00.000Z',
      finishedAt: null,
    },
    parser: null,
    file: null,
    ...overrides,
  };
}

function lineage(sources: LineageEntryView[]): RecordLineageView {
  return {
    record: {
      id: 'rec',
      entityType: 'x',
      data: {},
      confidence: 1,
      validFrom: null,
      createdAt: '2026-12-18T09:00:00.000Z',
      updatedAt: '2026-12-18T09:00:00.000Z',
    },
    parser: null,
    merged: sources.length > 1,
    sources,
  };
}

describe('lineage helpers (R2.24)', () => {
  it('formats field values for a table cell', () => {
    expect(formatFieldValue({ amount: '1250.5', currency: 'GBP' })).toBe('1250.5 GBP');
    expect(formatFieldValue(null)).toBe('');
    expect(formatFieldValue(['a', 2])).toBe('a, 2');
    expect(formatFieldValue({ a: 1 })).toBe('{"a":1}');
    expect(formatFieldValue(false)).toBe('false');
  });

  it('names triggers, parsers and confidence', () => {
    expect(triggerLabel('schedule')).toBe('Scheduled run');
    expect(triggerLabel('other')).toBe('other');
    expect(parserLabel(null)).toBe('No parser (written directly)');
    const p = { id: 'p', kind: 'mapping', version: 3, updatedAt: '' };
    expect(parserLabel(p)).toBe('Mapping v3');
    expect(parserLabel({ ...p, changedSinceWrite: true })).toBe(
      'Mapping v3 (edited since this record was written)',
    );
    expect(confidenceLabel(0.904)).toBe('90%');
  });

  it('sums up where a record came from in one sentence', () => {
    expect(lineageHeadline(lineage([]))).toMatch(/^Written directly/);
    expect(
      lineageHeadline(lineage([entry({ file: { name: 'jan.csv', downloadPath: '/x' } })])),
    ).toBe('From 1 raw record: jan.csv (File upload).');
    expect(
      lineageHeadline(
        lineage([
          entry({ file: { name: 'jan.csv', downloadPath: '/x' } }),
          entry({
            source: { id: 's2', name: 'Feed', connectorType: 'rest', connectorName: 'REST API' },
          }),
          entry({
            source: { id: 's3', name: 'Db', connectorType: 'postgres', connectorName: 'PG' },
          }),
        ]),
      ),
    ).toBe('Merged from 3 raw records: jan.csv (File upload), Feed (REST API) and Db (PG).');
  });

  it('indents payloads and picks table columns', () => {
    expect(formatPayload({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(formatPayload(null)).toBe('(no payload)');
    expect(recordColumns([{ key: 'k', name: 'K' }], [])).toEqual([{ key: 'k', name: 'K' }]);
    expect(
      recordColumns(
        [],
        [
          { id: '1', data: { a: 1 }, confidence: 1, validFrom: null, updatedAt: '' },
          { id: '2', data: { b: 1, a: 2 }, confidence: 1, validFrom: null, updatedAt: '' },
        ],
      ).map((c) => c.key),
    ).toEqual(['a', 'b']);
  });
});
