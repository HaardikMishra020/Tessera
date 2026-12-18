import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { canonicalJson, contentHash } from '../src/raw';
import { parseTabular, tabularKindOf } from '../src/tabular';

const encode = (s: string): Uint8Array => new TextEncoder().encode(s);

describe('parseTabular', () => {
  it('parses CSV with a BOM, quoted commas, blank lines and duplicate headers', async () => {
    const csv = '﻿Ref,Amount,Note,Note\r\nA1,"1,250.00","hello, world",x\r\n\r\nA2,7,,\r\n';
    const result = await parseTabular(encode(csv), { kind: 'csv' });
    expect(result.columns).toEqual(['Ref', 'Amount', 'Note', 'Note_2']);
    expect(result.rows).toEqual([
      { line: 2, cells: { Ref: 'A1', Amount: '1,250.00', Note: 'hello, world', Note_2: 'x' } },
      { line: 3, cells: { Ref: 'A2', Amount: '7', Note: '', Note_2: '' } },
    ]);
  });

  it('detects semicolon delimiters and skips leading rows', async () => {
    const csv = 'Report for January\n\nRef;Amount\nB1;3,5\n';
    const result = await parseTabular(encode(csv), { kind: 'csv', skipRows: 1 });
    expect(result.columns).toEqual(['Ref', 'Amount']);
    expect(result.rows[0]?.cells).toEqual({ Ref: 'B1', Amount: '3,5' });
  });

  it('parses XLSX with dates, numbers and formulas as strings', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Data');
    ws.addRow(['Ref', 'When', 'Qty', 'Total']);
    ws.addRow(['X1', new Date(Date.UTC(2026, 0, 31)), 3, { formula: 'C2*2', result: 6 }]);
    ws.addRow(['X2', 'free text', 2.5, null]);
    const bytes = new Uint8Array(await wb.xlsx.writeBuffer());
    const result = await parseTabular(bytes, { kind: 'xlsx' });
    expect(result.columns).toEqual(['Ref', 'When', 'Qty', 'Total']);
    expect(result.rows[0]?.cells).toEqual({
      Ref: 'X1',
      When: '2026-01-31T00:00:00.000Z',
      Qty: '3',
      Total: '6',
    });
    expect(result.rows[1]?.cells).toEqual({ Ref: 'X2', When: 'free text', Qty: '2.5', Total: '' });
  });

  it('picks the file kind from the name first, then the content type', () => {
    expect(tabularKindOf('a.CSV')).toBe('csv');
    expect(tabularKindOf('a.xlsx')).toBe('xlsx');
    expect(tabularKindOf('a.bin', 'text/csv')).toBe('csv');
    expect(tabularKindOf('a.bin', 'application/pdf')).toBeNull();
  });
});

describe('content hashing', () => {
  it('is independent of key order and undefined values', () => {
    expect(canonicalJson({ b: 1, a: [1, { d: 2, c: 3 }], e: undefined })).toBe(
      '{"a":[1,{"c":3,"d":2}],"b":1}',
    );
    expect(contentHash({ a: 1, b: 2 })).toBe(contentHash({ b: 2, a: 1 }));
    expect(contentHash({ a: 1 })).not.toBe(contentHash({ a: '1' }));
  });
});
