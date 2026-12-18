import { toStrictJsonSchema } from '@tessera/ai';
import {
  aiExtractionOutputSchema,
  entityTypeSchema,
  type AiExtractedRecord,
} from '@tessera/schemas';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AiParseError,
  documentOf,
  UNREADABLE_PAGES_REASON,
  writeAiCandidates,
  type StoredAiExtraction,
} from '../src/ai-parser';
import { MemoryRecordStore } from './memory-store';

const TYPE_ID = '22222222-2222-4222-8222-222222222222';
const entityType = entityTypeSchema.parse({
  key: 'movement',
  name: 'Movement',
  fields: [
    { key: 'reference', name: 'Ref', type: 'text', required: true },
    { key: 'occurred_at', name: 'Date', type: 'date', required: true },
    { key: 'amount', name: 'Amount', type: 'money' },
    { key: 'quantity', name: 'Quantity', type: 'quantity' },
    { key: 'paid', name: 'Paid', type: 'boolean' },
    { key: 'file', name: 'File', type: 'attachment' },
  ],
  naturalKey: ['reference'],
  timeField: 'occurred_at',
});

const row = (reference: string, confidence: number, page = 1): AiExtractedRecord => ({
  fields: {
    reference,
    occurred_at: '2026-11-03',
    amount: { amount: '12.50', currency: 'GBP' },
  },
  confidence,
  evidence: [{ field: 'reference', page, text: reference }],
});

const extraction = (
  records: AiExtractedRecord[],
  unreadablePages: number[] = [],
): StoredAiExtraction => ({
  parserId: 'p1',
  parserVersion: 3,
  provider: 'fake',
  model: 'recorded-fixtures',
  extractedAt: '2026-12-18T10:00:00.000Z',
  unreadablePages,
  output: { records },
});

function store(): MemoryRecordStore {
  const s = new MemoryRecordStore();
  s.addType(TYPE_ID, entityType);
  return s;
}

const input = (e: StoredAiExtraction, dryRun = false) => ({
  extractions: [{ rawRecordId: 'raw-1', extraction: e }],
  entityTypeId: TYPE_ID,
  parserId: 'p1',
  parserVersion: 3,
  confidenceThreshold: 0.8,
  dryRun,
});

describe('aiExtractionOutputSchema (R3.14)', () => {
  it('has a fixed property per fillable field and converts to a strict provider schema', () => {
    const schema = aiExtractionOutputSchema(entityType, {
      reference: { description: 'Reference column', example: 'ST-1' },
    });
    const json = z.toJSONSchema(schema, { io: 'output' });
    const strict = toStrictJsonSchema(json as Record<string, unknown>);
    const text = JSON.stringify(strict);
    expect(text).toContain('Reference column');
    expect(text).toContain('Example: ST-1.');
    const recordFields = (
      (
        (strict['properties'] as Record<string, { items: Record<string, unknown> }>)['records']
          ?.items['properties'] as Record<string, { properties: Record<string, unknown> }>
      )['fields'] ?? { properties: {} }
    ).properties;
    expect(Object.keys(recordFields)).toEqual([
      'reference',
      'occurred_at',
      'amount',
      'quantity',
      'paid',
    ]);
  });

  it('rejects a confidence outside 0..1 and evidence for an unknown field', () => {
    const schema = aiExtractionOutputSchema(entityType);
    expect(schema.safeParse({ records: [row('A', 1.2)] }).success).toBe(false);
    expect(
      schema.safeParse({
        records: [{ ...row('A', 0.9), evidence: [{ field: 'nope', page: 1, text: 'x' }] }],
      }).success,
    ).toBe(false);
    expect(schema.safeParse({ records: [row('A', 0.9)] }).success).toBe(true);
  });
});

describe('writeAiCandidates (R3.15, R3.16, R3.8b)', () => {
  it('writes candidates at or above the threshold with their confidence and holds the rest', async () => {
    const s = store();
    const report = await writeAiCandidates(
      input(extraction([row('A', 0.8), row('B', 0.79), row('C', 1)])),
      s,
    );
    expect(report).toMatchObject({ created: 2, merged: 0, queued: 1 });
    expect([...s.records.values()].map((r) => [r.data['reference'], r.confidence])).toEqual([
      ['A', 0.8],
      ['C', 1],
    ]);
    expect(report.held[0]).toMatchObject({
      rawRecordId: 'raw-1',
      index: 1,
      parserId: 'p1',
      parserVersion: 3,
      reason: 'below_threshold',
      page: 1,
      values: { reference: 'B' },
    });
  });

  it('holds candidates that fail validation with their errors, never as rejected records', async () => {
    const s = store();
    const bad: AiExtractedRecord = { ...row('D', 0.95), fields: { reference: 'D' } };
    const report = await writeAiCandidates(input(extraction([bad])), s);
    expect(report).toMatchObject({ created: 0, queued: 1 });
    expect(report.held[0]).toMatchObject({
      reason: 'invalid',
      errors: [{ field: 'occurred_at', message: 'required' }],
    });
    expect(s.rejected).toHaveLength(0);
  });

  it('holds every candidate of a document with pages the provider could not read', async () => {
    const s = store();
    const report = await writeAiCandidates(
      input(extraction([row('A', 0.99), row('B', 0.99, 2)], [2])),
      s,
    );
    expect(report).toMatchObject({ created: 0, queued: 2 });
    expect(report.held.map((h) => h.reason)).toEqual(['unreadable_pages', 'unreadable_pages']);
    expect(report.held[0]?.reasonText).toContain(UNREADABLE_PAGES_REASON);
  });

  it('writes nothing in a dry run', async () => {
    const s = store();
    const report = await writeAiCandidates(input(extraction([row('A', 0.9)]), true), s);
    expect(report).toMatchObject({ created: 1, queued: 0 });
    expect(report.accepted).toHaveLength(1);
    expect(s.records.size).toBe(0);
  });
});

describe('documentOf', () => {
  it('reads the storage key of an uploaded file and refuses records without a PDF', () => {
    expect(
      documentOf({
        payload: { storageKey: 'k', fileName: 'a.pdf', contentType: 'application/pdf' },
      }),
    ).toEqual({ storageKey: 'k', fileName: 'a.pdf', contentType: 'application/pdf' });
    expect(documentOf({ payload: {}, storageKey: 'k2' }).storageKey).toBe('k2');
    expect(() => documentOf({ payload: { Ref: 'x' } })).toThrow(AiParseError);
    expect(() => documentOf({ payload: { storageKey: 'k', contentType: 'text/csv' } })).toThrow(
      /reads PDF documents/,
    );
  });
});
