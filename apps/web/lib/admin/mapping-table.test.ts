import { describe, expect, it } from 'vitest';
import {
  coerceDocument,
  documentToRows,
  newTransform,
  rowIssues,
  rowsToDocument,
  starterDocument,
  suggestSource,
  type MappingDocument,
  type MappingTargetField,
} from './mapping-table';

const fields: MappingTargetField[] = [
  { key: 'occurred_at', name: 'Occurred at', type: 'timestamp', required: true },
  { key: 'amount', name: 'Amount', type: 'money', required: true },
  { key: 'label', name: 'Label', type: 'text', required: false },
];

const document: MappingDocument = {
  kind: 'mapping',
  entityType: 'movement',
  skipRows: 0,
  columns: [
    { source: 'Amount', target: 'amount', transforms: [{ op: 'parse_number', decimal: '.' }] },
    {
      source: 'When',
      target: 'occurred_at',
      transforms: [{ op: 'trim' }, { op: 'parse_date', format: 'dd/MM/yyyy', timezone: 'UTC' }],
    },
  ],
  locale: { decimal: '.', dateFormat: 'dd/MM/yyyy', timezone: 'Europe/London', currency: 'GBP' },
};

describe('documentToRows', () => {
  it('gives one row per field in the type order, unmapped fields with no source', () => {
    const rows = documentToRows(document, fields);
    expect(rows.map((r) => r.target)).toEqual(['occurred_at', 'amount', 'label']);
    expect(rows[0]!.source).toBe('When');
    expect(rows[0]!.transforms).toHaveLength(2);
    expect(rows[2]).toMatchObject({ source: null, transforms: [], field: fields[2] });
  });

  it('keeps a target the type does not have as an extra row and reports it', () => {
    const rows = documentToRows(
      { ...document, columns: [...document.columns, { source: 'X', target: 'extra' }] },
      fields,
    );
    expect(rows.at(-1)).toMatchObject({ target: 'extra', field: null, source: 'X' });
    expect(rowIssues(rows)).toEqual([
      { path: 'extra', message: 'not a field of this entity type' },
    ]);
  });

  it('reports a transform with parameters of the wrong type and keeps it raw', () => {
    const rows = documentToRows(
      {
        ...document,
        columns: [
          {
            source: 'Amount',
            target: 'amount',
            transforms: [{ op: 'split', separator: ',', index: 'first' }, { op: 'shout' }],
          },
        ],
      },
      fields,
    );
    const amount = rows.find((r) => r.target === 'amount')!;
    expect(amount.transforms[0]).toMatchObject({
      ok: false,
      message: 'split: index must be a whole number',
    });
    expect(amount.transforms[1]).toMatchObject({ ok: false, raw: { op: 'shout' } });
    expect(rowIssues(rows).map((i) => i.path)).toEqual([
      'amount.transforms[0]',
      'amount.transforms[1]',
    ]);
  });

  it('keeps a parameter the user is still typing editable rather than invalid', () => {
    const rows = documentToRows(
      {
        ...document,
        columns: [
          { source: 'When', target: 'occurred_at', transforms: [{ op: 'parse_date', format: '' }] },
        ],
      },
      fields,
    );
    expect(rows[0]!.transforms[0]).toEqual({ ok: true, value: { op: 'parse_date', format: '' } });
  });
});

describe('rowsToDocument', () => {
  it('round-trips a document through rows, keeping locale and skipRows', () => {
    const rows = documentToRows(document, fields);
    const back = rowsToDocument(rows, document);
    expect(back.locale).toEqual(document.locale);
    expect(back.skipRows).toBe(0);
    expect(back.entityType).toBe('movement');
    // Rows come back in field order, not in the document's order; unmapped fields are left out.
    expect(back.columns).toEqual([document.columns[1], document.columns[0]]);
    expect(documentToRows(back, fields)).toEqual(rows);
  });

  it('writes an unreadable transform back exactly as it was', () => {
    const raw = { op: 'parse_number', decimal: ';' };
    const doc: MappingDocument = {
      ...document,
      columns: [{ source: 'Amount', target: 'amount', transforms: [raw] }],
    };
    const back = rowsToDocument(documentToRows(doc, fields), doc);
    expect(back.columns[0]!.transforms).toEqual([raw]);
  });

  it('includes a row without a source when a transform can still produce a value', () => {
    const rows = documentToRows(document, fields);
    const label = rows.find((r) => r.target === 'label')!;
    label.transforms = [{ ok: true, value: { op: 'default', value: 'n/a' } }];
    const back = rowsToDocument(rows, document);
    expect(back.columns.find((c) => c.target === 'label')).toEqual({
      source: null,
      target: 'label',
      transforms: [{ op: 'default', value: 'n/a' }],
    });
  });
});

describe('coerceDocument', () => {
  it('keeps the columns that have a target and drops the rest', () => {
    const doc = coerceDocument(
      {
        columns: [{ source: 'A', target: 'amount' }, { source: 'B' }, 'junk'],
        locale: { decimal: ',' },
      },
      'movement',
    );
    expect(doc).toEqual({
      kind: 'mapping',
      entityType: 'movement',
      columns: [{ source: 'A', target: 'amount' }],
      locale: { decimal: ',' },
    });
  });

  it('falls back to an empty document for anything else', () => {
    expect(coerceDocument(42, 'movement')).toEqual({
      kind: 'mapping',
      entityType: 'movement',
      columns: [],
    });
  });
});

describe('suggestSource and starterDocument', () => {
  it('matches a sample column to a field by key or name, ignoring case and spacing', () => {
    expect(suggestSource(fields[0]!, ['Date', 'Occurred At'])).toBe('Occurred At');
    expect(suggestSource(fields[1]!, ['AMOUNT', 'Label'])).toBe('AMOUNT');
    expect(suggestSource(fields[0]!, ['occurred-at'])).toBe('occurred-at');
    expect(suggestSource(fields[2]!, ['Note'])).toBeNull();
  });

  it('builds a starter with the matching sources and the transform each type needs', () => {
    const locale = { decimal: ',' as const, dateFormat: 'dd.MM.yyyy', timezone: 'UTC' };
    const starter = starterDocument('movement', fields, ['Amount', 'Note'], locale);
    expect(starter.columns).toEqual([
      {
        source: null,
        target: 'occurred_at',
        transforms: [{ op: 'parse_date', format: 'dd.MM.yyyy' }],
      },
      { source: 'Amount', target: 'amount', transforms: [{ op: 'parse_number', decimal: ',' }] },
      { source: null, target: 'label', transforms: [{ op: 'trim' }] },
    ]);
  });
});

describe('newTransform', () => {
  it('fills the parameters each op needs from the locale', () => {
    const locale = { decimal: ',' as const, dateFormat: 'dd/MM/yyyy' };
    expect(newTransform('parse_date', locale)).toEqual({ op: 'parse_date', format: 'dd/MM/yyyy' });
    expect(newTransform('parse_number', locale)).toEqual({ op: 'parse_number', decimal: ',' });
    expect(newTransform('split', locale)).toEqual({ op: 'split', separator: ',', index: 0 });
    expect(newTransform('trim', locale)).toEqual({ op: 'trim' });
  });
});
