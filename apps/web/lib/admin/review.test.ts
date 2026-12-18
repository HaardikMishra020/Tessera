import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  changedFields,
  confidenceLevel,
  displayValue,
  documentHref,
  evidenceByField,
  fieldErrors,
  formatConfidence,
  formStateOf,
  inputTypeOf,
  isCorrected,
  nextPendingId,
  reviewFilters,
  reviewQuery,
  valuesOf,
  type ReviewField,
  type ReviewItemView,
} from './review';

const FIELDS: ReviewField[] = [
  { key: 'reference', name: 'Reference', type: 'text', required: true },
  { key: 'occurred_at', name: 'Date', type: 'date', required: true },
  { key: 'amount', name: 'Amount', type: 'money', required: true },
  { key: 'counterparty', name: 'Counterparty', type: 'reference', referenceTo: 'party' },
  { key: 'count', name: 'Count', type: 'integer' },
  { key: 'weight', name: 'Weight', type: 'quantity' },
  { key: 'flag', name: 'Flag', type: 'boolean' },
  { key: 'scan', name: 'Scan', type: 'attachment' },
];

const VALUES = {
  reference: 'ST-904',
  occurred_at: '2026-09-21',
  amount: { amount: '1847.34', currency: 'GBP' },
  counterparty: 'Epsilon BV',
  count: 3,
  flag: false,
};

describe('review form state', () => {
  it('turns extracted values into inputs and back without a change', () => {
    const state = formStateOf(FIELDS, VALUES);
    expect(state['amount']).toEqual({ main: '1847.34', unit: 'GBP' });
    expect(state['count']).toEqual({ main: '3', unit: '' });
    expect(state['flag']).toEqual({ main: 'false', unit: '' });
    expect(state['weight']).toEqual({ main: '', unit: '' });
    expect(state['scan']).toBeUndefined();
    const back = valuesOf(FIELDS, state, VALUES);
    expect(back).toEqual(VALUES);
    expect(isCorrected(VALUES, back)).toBe(false);
  });

  it('marks a changed field as a correction and leaves out cleared inputs', () => {
    const state = formStateOf(FIELDS, VALUES);
    state['amount'] = { main: ' 1874.34 ', unit: 'GBP' };
    state['counterparty'] = { main: '', unit: '' };
    state['weight'] = { main: '2.5', unit: 'kg' };
    const values = valuesOf(FIELDS, state, VALUES);
    expect(values['amount']).toEqual({ amount: '1874.34', currency: 'GBP' });
    expect(values).not.toHaveProperty('counterparty');
    expect(values['weight']).toEqual({ value: '2.5', unit: 'kg' });
    expect(isCorrected(VALUES, values)).toBe(true);
    expect(changedFields(FIELDS, VALUES, values)).toEqual(['amount', 'counterparty', 'weight']);
  });

  it('keeps a money value without currency and sends unreadable numbers as typed', () => {
    const state = formStateOf(FIELDS, { amount: { amount: '5.00' } });
    expect(state['amount']).toEqual({ main: '5.00', unit: '' });
    state['count'] = { main: 'three', unit: '' };
    const values = valuesOf(FIELDS, state);
    expect(values['amount']).toEqual({ amount: '5.00' });
    expect(values['count']).toBe('three');
  });

  it('carries values of fields the form does not edit', () => {
    const original = { ...VALUES, scan: 'files/x.pdf', extra: 1 };
    const values = valuesOf(FIELDS, formStateOf(FIELDS, original), original);
    expect(values['scan']).toBe('files/x.pdf');
    expect(values['extra']).toBe(1);
    expect(isCorrected(original, values)).toBe(false);
  });

  it('compares by content, not key order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
    expect(isCorrected({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(false);
  });

  it('uses a date input only for ISO dates', () => {
    const date = FIELDS[1] as ReviewField;
    expect(inputTypeOf(date, { main: '2026-09-21', unit: '' })).toBe('date');
    expect(inputTypeOf(date, { main: '', unit: '' })).toBe('date');
    expect(inputTypeOf(date, { main: '21/09/2026', unit: '' })).toBe('text');
  });
});

describe('review errors and evidence', () => {
  it('maps API issues and stored errors onto fields', () => {
    const errors = fieldErrors(FIELDS, [
      { path: 'amount', message: 'not a decimal' },
      { path: 'values.counterparty', message: 'no party record' },
      { path: '', message: 'The values do not pass validation' },
      { path: 'unknown', message: 'odd' },
      { field: 'reference', message: 'required' },
      { field: null, message: 'whole record' },
    ]);
    expect(errors.byField).toEqual({
      amount: ['not a decimal'],
      counterparty: ['no party record'],
      reference: ['required'],
    });
    expect(errors.general).toEqual([
      'The values do not pass validation',
      'unknown: odd',
      'whole record',
    ]);
  });

  it('groups evidence by field in page order', () => {
    const grouped = evidenceByField([
      { field: 'amount', page: 2, text: 'b' },
      { field: 'amount', page: 1, text: 'a' },
      { field: 'reference', page: 1, text: 'r' },
    ]);
    expect(grouped['amount']?.map((e) => e.text)).toEqual(['a', 'b']);
    expect(grouped['reference']).toHaveLength(1);
  });

  it('formats confidence and its level', () => {
    expect(formatConfidence(0.55)).toBe('55%');
    expect(confidenceLevel(0.97)).toBe('high');
    expect(confidenceLevel(0.55)).toBe('medium');
    expect(confidenceLevel(0.2)).toBe('low');
  });

  it('opens the document at the cited page', () => {
    const item = {
      page: 2,
      document: { downloadPath: '/review-items/abc/document' },
    } as unknown as ReviewItemView;
    expect(documentHref(item)).toBe('/api/v1/review-items/abc/document#page=2');
    expect(documentHref(item, null)).toBe('/api/v1/review-items/abc/document');
    const none = { page: 1, document: { downloadPath: null } } as unknown as ReviewItemView;
    expect(documentHref(none)).toBeNull();
  });

  it('shows money and quantity values on one line', () => {
    expect(displayValue({ amount: '5.00', currency: 'EUR' })).toBe('5.00 EUR');
    expect(displayValue({ value: '2', unit: 'kg' })).toBe('2 kg');
    expect(displayValue(null)).toBe('');
  });
});

describe('review navigation and filters', () => {
  it('moves to the next item, else the previous one', () => {
    expect(nextPendingId(['a', 'b', 'c'], 'a')).toBe('b');
    expect(nextPendingId(['a', 'b', 'c'], 'c')).toBe('b');
    expect(nextPendingId(['a', 'b', 'c'], 'x')).toBe('a');
    expect(nextPendingId(['a'], 'a')).toBeNull();
  });

  it('reads filters from search parameters and writes them back', () => {
    const f = reviewFilters({ status: 'bogus', sourceId: 's1', entityType: ['t', 'u'] });
    expect(f).toEqual({ status: 'pending', sourceId: 's1', entityType: 't' });
    expect(reviewQuery(f)).toBe('?sourceId=s1&entityType=t');
    expect(reviewQuery({ status: 'all', sourceId: null, entityType: null }, { limit: 5 })).toBe(
      '?status=all&limit=5',
    );
    expect(reviewQuery({ status: 'pending', sourceId: null, entityType: null })).toBe('');
  });
});
