import type { Field } from '@tessera/schemas';
import { describe, expect, it } from 'vitest';
import { parseDecimal } from '../src/decimal';
import { normaliseValue, type NormaliseLocale } from '../src/normalise';

const field = (type: Field['type'], extra: Partial<Field> = {}): Field =>
  ({ key: 'f', name: 'F', type, required: false, ...extra }) as Field;
const uk: NormaliseLocale = { decimal: '.', dateFormat: 'dd/MM/yyyy', timezone: 'Europe/London' };
const de: NormaliseLocale = {
  decimal: ',',
  dateFormat: 'dd.MM.yyyy',
  timezone: 'Europe/Berlin',
  currency: 'EUR',
};

describe('parseDecimal', () => {
  it.each([
    ['1,234.50', { decimal: '.' }, '1234.5'],
    ['1.234,50', { decimal: ',' }, '1234.5'],
    ['1 234,50', { decimal: ',' }, '1234.5'],
    ['(12.00)', { decimal: '.' }, '-12'],
    ['-0', { decimal: '.' }, '0'],
    ['£ 99.90', { decimal: '.' }, '99.9'],
    ['12%', { decimal: '.' }, '12'],
    ['0.000', { decimal: '.' }, '0'],
    ['007', { decimal: '.' }, '7'],
    ['abc', { decimal: '.' }, null],
    ['1.2.3', { decimal: '.' }, null],
    ['', { decimal: '.' }, null],
  ] as const)('%s with %o → %s', (input, locale, expected) => {
    expect(parseDecimal(input, locale)).toBe(expected);
  });
});

describe('normaliseValue', () => {
  it('turns blank input into null for every type', () => {
    for (const t of ['text', 'money', 'date', 'boolean'] as const) {
      expect(normaliseValue(field(t), '  ')).toEqual({ ok: true, value: null });
      expect(normaliseValue(field(t), undefined)).toEqual({ ok: true, value: null });
    }
  });

  it.each([
    ['date', '31/01/2026', uk, '2026-01-31'],
    ['date', '2026-01-31', uk, '2026-01-31'],
    ['date', '31.01.2026', de, '2026-01-31'],
    ['date', '2026-02-30', uk, null],
    ['date', 'tomorrow', uk, null],
    ['timestamp', '31/01/2026', uk, '2026-01-31T00:00:00.000Z'],
    ['timestamp', '2026-07-01T12:00:00+02:00', uk, '2026-07-01T10:00:00.000Z'],
    ['timestamp', '01.07.2026', de, '2026-06-30T22:00:00.000Z'],
  ] as const)('%s %s', (type, input, locale, expected) => {
    const r = normaliseValue(field(type), input, locale);
    if (expected === null) expect(r.ok).toBe(false);
    else expect(r).toEqual({ ok: true, value: expected });
  });

  it('money takes the currency from the field, then the value, then the locale', () => {
    expect(normaliseValue(field('money', { currency: 'GBP' }), '1,250.00', uk)).toEqual({
      ok: true,
      value: { amount: '1250', currency: 'GBP' },
    });
    expect(normaliseValue(field('money'), 'USD 12.5', uk)).toEqual({
      ok: true,
      value: { amount: '12.5', currency: 'USD' },
    });
    expect(normaliseValue(field('money'), '1.250,00', de)).toEqual({
      ok: true,
      value: { amount: '1250', currency: 'EUR' },
    });
    expect(normaliseValue(field('money'), { amount: 3, currency: 'chf' }, uk)).toEqual({
      ok: true,
      value: { amount: '3', currency: 'CHF' },
    });
    expect(normaliseValue(field('money'), '12.00', uk).ok).toBe(false);
    expect(normaliseValue(field('money', { currency: 'GBP' }), 'lots', uk).ok).toBe(false);
  });

  it('quantity keeps a unit when one is known', () => {
    expect(normaliseValue(field('quantity', { unit: 'kg' }), '12.5', uk)).toEqual({
      ok: true,
      value: { value: '12.5', unit: 'kg' },
    });
    expect(normaliseValue(field('quantity'), '3 pcs', uk)).toEqual({
      ok: true,
      value: { value: '3', unit: 'pcs' },
    });
    expect(normaliseValue(field('quantity'), 7, uk)).toEqual({ ok: true, value: { value: '7' } });
  });

  it('integer and decimal', () => {
    expect(normaliseValue(field('integer'), '1,200', uk)).toEqual({ ok: true, value: 1200 });
    expect(normaliseValue(field('integer'), '12.5', uk).ok).toBe(false);
    expect(normaliseValue(field('integer'), 42, uk)).toEqual({ ok: true, value: 42 });
    expect(normaliseValue(field('decimal'), '0.10', uk)).toEqual({ ok: true, value: '0.1' });
    expect(normaliseValue(field('decimal'), 'n/a', uk).ok).toBe(false);
  });

  it('category maps synonyms to canonical values and refuses unknown ones in a closed list', () => {
    const f = field('category', {
      options: { values: ['open', 'closed'], synonyms: { opened: 'open', done: 'closed' } },
    });
    expect(normaliseValue(f, ' Opened ')).toEqual({ ok: true, value: 'open' });
    expect(normaliseValue(f, 'CLOSED')).toEqual({ ok: true, value: 'closed' });
    expect(normaliseValue(f, 'pending').ok).toBe(false);
    expect(normaliseValue(field('category'), ' Anything ')).toEqual({
      ok: true,
      value: 'Anything',
    });
  });

  it.each([
    ['yes', true],
    ['No', false],
    ['1', true],
    [0, false],
    [true, true],
    ['maybe', null],
  ])('boolean %s', (input, expected) => {
    const r = normaliseValue(field('boolean'), input);
    if (expected === null) expect(r.ok).toBe(false);
    else expect(r).toEqual({ ok: true, value: expected });
  });

  it('reference accepts an id and tags natural-key text for later resolution', () => {
    const id = '0B2A3F4E-1111-4222-8333-444455556666';
    expect(normaliseValue(field('reference', { referenceTo: 'party' }), id)).toEqual({
      ok: true,
      value: id.toLowerCase(),
    });
    expect(normaliseValue(field('reference', { referenceTo: 'party' }), 'ACME-001')).toEqual({
      ok: true,
      value: { naturalKey: 'ACME-001' },
    });
  });

  it('text trims and refuses objects; attachment needs a key', () => {
    expect(normaliseValue(field('text'), '  hi ')).toEqual({ ok: true, value: 'hi' });
    expect(normaliseValue(field('text'), { a: 1 }).ok).toBe(false);
    expect(normaliseValue(field('attachment'), 'uploads/t/abc.pdf')).toEqual({
      ok: true,
      value: 'uploads/t/abc.pdf',
    });
    expect(normaliseValue(field('attachment'), 12).ok).toBe(false);
  });
});
