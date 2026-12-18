import { entityTypeSchema } from '@tessera/schemas';
import { describe, expect, it } from 'vitest';
import { naturalKeyHash, writeCandidates } from '../src/pipeline';
import { MemoryRecordStore } from './memory-store';

const PARTY_ID = '11111111-1111-4111-8111-111111111111';
const TX_ID = '22222222-2222-4222-8222-222222222222';
const party = entityTypeSchema.parse({
  key: 'party',
  name: 'Party',
  fields: [
    { key: 'identifier', name: 'Id', type: 'text', required: true },
    { key: 'name', name: 'Name', type: 'text' },
    { key: 'email', name: 'Email', type: 'text' },
  ],
  naturalKey: ['identifier'],
});
const transaction = entityTypeSchema.parse({
  key: 'transaction',
  name: 'Transaction',
  fields: [
    { key: 'reference', name: 'Ref', type: 'text', required: true },
    { key: 'occurred_at', name: 'Date', type: 'date', required: true },
    { key: 'amount', name: 'Amount', type: 'money', currency: 'GBP' },
    { key: 'counterparty', name: 'Counterparty', type: 'reference', referenceTo: 'party' },
    {
      key: 'status',
      name: 'Status',
      type: 'category',
      options: { values: ['open', 'paid'], synonyms: {} },
    },
  ],
  naturalKey: ['reference'],
  timeField: 'occurred_at',
});

function store(): MemoryRecordStore {
  const s = new MemoryRecordStore();
  s.addType(PARTY_ID, party);
  s.addType(TX_ID, transaction);
  return s;
}

describe('writeCandidates (R1.18 to R1.20)', () => {
  it('creates, then merges a second raw record with the same natural key and keeps both in lineage', async () => {
    const s = store();
    const first = await writeCandidates(
      [
        {
          entityTypeId: PARTY_ID,
          data: { identifier: 'ACME-1', name: 'Acme' },
          confidence: 1,
          rawRecordId: 'raw-1',
        },
      ],
      s,
    );
    expect(first).toMatchObject({ created: 1, merged: 0, rejected: 0 });
    const second = await writeCandidates(
      [
        {
          entityTypeId: PARTY_ID,
          data: { identifier: ' acme-1 ', email: 'hi@acme.test' },
          confidence: 0.9,
          rawRecordId: 'raw-2',
        },
      ],
      s,
    );
    expect(second).toMatchObject({ created: 0, merged: 1, rejected: 0 });
    const [rec] = [...s.records.values()];
    expect(rec?.data).toEqual({ identifier: 'acme-1', name: 'Acme', email: 'hi@acme.test' });
    expect(rec?.lineage).toEqual(['raw-1', 'raw-2']);
  });

  it('merges duplicates inside one batch before writing', async () => {
    const s = store();
    const report = await writeCandidates(
      [
        {
          entityTypeId: PARTY_ID,
          data: { identifier: 'X', name: 'First' },
          confidence: 1,
          rawRecordId: 'r1',
        },
        {
          entityTypeId: PARTY_ID,
          data: { identifier: 'X', name: 'Second' },
          confidence: 1,
          rawRecordId: 'r2',
        },
      ],
      s,
    );
    expect(report).toMatchObject({ created: 1, merged: 0 });
    expect([...s.records.values()][0]?.data['name']).toBe('Second');
  });

  it('rejects invalid candidates with field errors and continues with the rest', async () => {
    const s = store();
    const report = await writeCandidates(
      [
        {
          entityTypeId: TX_ID,
          data: { reference: 'T1', occurred_at: '2026-01-05', amount: '12.50', status: 'paid' },
          confidence: 1,
          rawRecordId: 'r1',
        },
        {
          entityTypeId: TX_ID,
          data: {
            reference: 'T2',
            occurred_at: 'not a date',
            amount: 'lots',
            status: 'pending',
            extra: 1,
          },
          confidence: 1,
          rawRecordId: 'r2',
        },
        {
          entityTypeId: TX_ID,
          data: { occurred_at: '2026-01-05' },
          confidence: 1,
          rawRecordId: 'r3',
        },
        {
          entityTypeId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
          data: {},
          confidence: 1,
          rawRecordId: 'r4',
        },
      ],
      s,
    );
    expect(report).toMatchObject({ created: 1, merged: 0, rejected: 3 });
    const errorsFor = (raw: string): string[] =>
      s.rejected
        .find((r) => r.candidate.rawRecordId === raw)
        ?.errors.map((e) => `${e.field}:${e.message}`) ?? [];
    expect(errorsFor('r2')).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^extra:not a field/),
        expect.stringMatching(/^occurred_at:cannot parse/),
        expect.stringMatching(/^amount:not an amount/),
        expect.stringMatching(/^status:"pending" is not one of/),
      ]),
    );
    expect(errorsFor('r3')).toEqual(['reference:required']);
    expect(errorsFor('r4')[0]).toMatch(/unknown entity type/);
    const [rec] = [...s.records.values()];
    expect(rec?.data).toEqual({
      reference: 'T1',
      occurred_at: '2026-01-05',
      amount: { amount: '12.5', currency: 'GBP' },
      status: 'paid',
    });
    expect(rec?.validFrom).toBe('2026-01-05T00:00:00.000Z');
  });

  it('resolves reference fields by the target natural key and rejects unresolved ones', async () => {
    const s = store();
    await writeCandidates(
      [
        {
          entityTypeId: PARTY_ID,
          data: { identifier: 'ACME-1', name: 'Acme' },
          confidence: 1,
          rawRecordId: 'p1',
        },
      ],
      s,
    );
    const partyId = [...s.records.values()][0]?.id;
    const report = await writeCandidates(
      [
        {
          entityTypeId: TX_ID,
          data: { reference: 'T1', occurred_at: '2026-01-05', counterparty: 'acme-1' },
          confidence: 1,
          rawRecordId: 'r1',
        },
        {
          entityTypeId: TX_ID,
          data: { reference: 'T2', occurred_at: '2026-01-06', counterparty: 'NOBODY' },
          confidence: 1,
          rawRecordId: 'r2',
        },
        {
          entityTypeId: TX_ID,
          data: { reference: 'T3', occurred_at: '2026-01-07', counterparty: partyId },
          confidence: 1,
          rawRecordId: 'r3',
        },
      ],
      s,
    );
    expect(report).toMatchObject({ created: 2, rejected: 1 });
    expect(report.rejections[0]?.errors[0]?.message).toMatch(
      /no party record with natural key "NOBODY"/,
    );
    const txs = [...s.records.values()].filter((r) => r.entityTypeId === TX_ID);
    expect(txs.every((t) => t.data['counterparty'] === partyId)).toBe(true);
  });

  it('dry run validates without writing', async () => {
    const s = store();
    const report = await writeCandidates(
      [
        { entityTypeId: PARTY_ID, data: { identifier: 'A' }, confidence: 1, rawRecordId: null },
        { entityTypeId: PARTY_ID, data: {}, confidence: 1, rawRecordId: null },
      ],
      s,
      { dryRun: true },
    );
    expect(report).toMatchObject({ created: 1, rejected: 1 });
    expect(s.records.size).toBe(0);
    expect(s.rejected).toEqual([]);
  });

  it('natural key hashes ignore case and surrounding whitespace, and differ per entity type', () => {
    const a = naturalKeyHash(PARTY_ID, ['identifier'], { identifier: 'ACME ' });
    const b = naturalKeyHash(PARTY_ID, ['identifier'], { identifier: 'acme' });
    const c = naturalKeyHash(TX_ID, ['identifier'], { identifier: 'acme' });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});
