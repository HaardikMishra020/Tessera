import { mappingParserSchema, type Transform } from '@tessera/schemas';
import { describe, expect, it } from 'vitest';
import { MappingParser, missingColumns } from '../src/mapping-parser';
import { applyPipeline, applyTransform, TransformError } from '../src/transforms';

const ctx = { row: { A: 'x', B: 'y', Empty: '' }, timezone: 'Europe/London' };
const t = (step: Transform): Transform => step;

describe('transforms (R1.22)', () => {
  it.each<[string, Transform, string | null, unknown]>([
    ['trim', t({ op: 'trim' }), '  hi  ', 'hi'],
    ['upper', t({ op: 'upper' }), 'ab', 'AB'],
    ['lower', t({ op: 'lower' }), 'AB', 'ab'],
    [
      'parse_date day first',
      t({ op: 'parse_date', format: 'dd/MM/yyyy' }),
      '31/01/2026',
      '2026-01-31',
    ],
    [
      'parse_date with time',
      t({ op: 'parse_date', format: 'yyyy-MM-dd HH:mm', timezone: 'Europe/Berlin' }),
      '2026-07-01 12:00',
      '2026-07-01T10:00:00.000Z',
    ],
    ['parse_number comma decimal', t({ op: 'parse_number', decimal: ',' }), '1.234,50', '1234.5'],
    ['parse_number dot decimal', t({ op: 'parse_number', decimal: '.' }), '£1,234.50', '1234.5'],
    [
      'map_value hit',
      t({ op: 'map_value', map: { Paid: 'paid', Open: 'open' }, caseInsensitive: true }),
      'PAID',
      'paid',
    ],
    [
      'map_value miss with default',
      t({ op: 'map_value', map: { a: 'b' }, default: 'other', caseInsensitive: true }),
      'zzz',
      'other',
    ],
    [
      'map_value miss without default',
      t({ op: 'map_value', map: { a: 'b' }, caseInsensitive: true }),
      'zzz',
      'zzz',
    ],
    ['default on blank', t({ op: 'default', value: 'open' }), '', 'open'],
    ['default on value', t({ op: 'default', value: 'open' }), 'closed', 'closed'],
    ['concat', t({ op: 'concat', columns: ['A', 'B', 'Empty'], separator: '-' }), 'v', 'v-x-y'],
    ['split', t({ op: 'split', separator: '/', index: 1 }), 'a / b / c', 'b'],
    ['blank passes through trim', t({ op: 'trim' }), '', null],
  ])('%s', (_name, step, input, expected) => {
    expect(applyTransform(input, step, ctx)).toEqual(expected);
  });

  it('fails loudly on unparsable dates and numbers', () => {
    expect(() =>
      applyTransform('2026-13-45', t({ op: 'parse_date', format: 'yyyy-MM-dd' }), ctx),
    ).toThrow(TransformError);
    expect(() => applyTransform('abc', t({ op: 'parse_number', decimal: '.' }), ctx)).toThrow(
      /not a number/,
    );
  });

  it('chains steps in order', () => {
    const steps: Transform[] = [
      { op: 'trim' },
      { op: 'split', separator: ' ', index: 0 },
      { op: 'parse_number', decimal: ',' },
    ];
    expect(applyPipeline('  12,5 kg ', steps, ctx)).toBe('12.5');
  });
});

describe('MappingParser', () => {
  const definition = mappingParserSchema.parse({
    kind: 'mapping',
    entityType: 'movement',
    columns: [
      { source: 'Ref', target: 'reference', transforms: [{ op: 'trim' }] },
      {
        source: 'Date',
        target: 'occurred_at',
        transforms: [{ op: 'parse_date', format: 'dd/MM/yyyy' }],
      },
      { source: 'Amount', target: 'amount', transforms: [{ op: 'parse_number', decimal: '.' }] },
      {
        source: 'Status',
        target: 'status',
        transforms: [
          { op: 'map_value', map: { Paid: 'paid' } },
          { op: 'default', value: 'open' },
        ],
      },
      { source: null, target: 'currency', transforms: [{ op: 'default', value: 'GBP' }] },
    ],
  });
  const parser = new MappingParser({
    entityTypeId: '11111111-1111-4111-8111-111111111111',
    definition,
  });

  it('maps a row and reports transform failures per field', () => {
    const good = parser.mapRow({
      Ref: ' T-1 ',
      Date: '05/01/2026',
      Amount: '1,250.00',
      Status: 'paid',
    });
    expect(good).toEqual({
      data: {
        reference: 'T-1',
        occurred_at: '2026-01-05',
        amount: '1250',
        status: 'paid',
        currency: 'GBP',
      },
      errors: [],
    });
    const bad = parser.mapRow({ Ref: 'T-2', Date: 'yesterday', Amount: 'lots', Status: '' });
    expect(bad.data).toEqual({ reference: 'T-2', status: 'open', currency: 'GBP' });
    expect(bad.errors.map((e) => e.field).sort()).toEqual(['amount', 'occurred_at']);
  });

  it('produces one candidate per raw record, tagging failed fields so the pipeline rejects them', async () => {
    const [candidate] = await parser.parse({
      id: 'raw-1',
      payload: { Ref: 'T-2', Date: 'yesterday', Amount: '1' },
    });
    expect(candidate?.rawRecordId).toBe('raw-1');
    expect(candidate?.data['occurred_at']).toEqual({
      __transformError: expect.stringMatching(/parse_date/),
    });
    expect(await parser.parse({ id: 'raw-2', payload: 'not a row' })).toEqual([]);
  });

  it('lists columns the file lacks', () => {
    expect(missingColumns(definition, ['Ref', 'Amount'])).toEqual(['Date', 'Status']);
    expect(missingColumns(definition, ['Ref', 'Date', 'Amount', 'Status', 'Extra'])).toEqual([]);
  });
});
