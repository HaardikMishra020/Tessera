import { describe, expect, it } from 'vitest';
import {
  definitionOf,
  draftOf,
  formatBytes,
  isAiDefinition,
  parseThreshold,
  uploadSummary,
  type FileUploadResult,
} from './ai-parser';

describe('AI parser draft', () => {
  it('starts empty with the default threshold, or from the saved parser', () => {
    expect(draftOf(null, 'row')).toEqual({
      entityType: 'row',
      instruction: '',
      threshold: '0.8',
      hints: {},
    });
    const saved = {
      kind: 'ai',
      entityType: 'movement',
      instruction: 'Each row is one movement.',
      fieldHints: { amount: { description: 'Amount column' } },
      confidenceThreshold: 0.9,
    };
    expect(isAiDefinition(saved)).toBe(true);
    expect(isAiDefinition({ kind: 'mapping' })).toBe(false);
    expect(draftOf(saved, 'row')).toEqual({
      entityType: 'movement',
      instruction: 'Each row is one movement.',
      threshold: '0.9',
      hints: { amount: { description: 'Amount column', example: '' } },
    });
  });

  it('builds the definition, dropping empty hints and hints for unknown fields', () => {
    const def = definitionOf(
      {
        entityType: 'movement',
        instruction: '  Read the table. ',
        threshold: '0.95',
        hints: {
          amount: { description: ' Amount column ', example: '' },
          reference: { description: '', example: 'ST-1' },
          empty: { description: ' ', example: '' },
          gone: { description: 'x', example: '' },
        },
      },
      ['amount', 'reference', 'empty'],
    );
    expect(def).toEqual({
      kind: 'ai',
      entityType: 'movement',
      instruction: 'Read the table.',
      fieldHints: { amount: { description: 'Amount column' }, reference: { example: 'ST-1' } },
      confidenceThreshold: 0.95,
    });
  });

  it('reads thresholds between 0 and 1 and passes anything else to the API', () => {
    expect(parseThreshold('0.8')).toBe(0.8);
    expect(parseThreshold('1')).toBe(1);
    expect(parseThreshold('.5')).toBe(0.5);
    expect(parseThreshold('1.5')).toBeNull();
    expect(parseThreshold('abc')).toBeNull();
    const draft = { entityType: 't', instruction: 'x', hints: {} };
    expect(definitionOf({ ...draft, threshold: '1.5' })['confidenceThreshold']).toBe(1.5);
    expect(definitionOf({ ...draft, threshold: 'abc' })['confidenceThreshold']).toBe('abc');
  });
});

describe('file drop', () => {
  const base: FileUploadResult = {
    runId: 'r',
    sourceId: 's',
    files: [],
    accepted: 2,
    duplicates: 1,
    rejected: 1,
    parsing: true,
    awaitingParser: false,
  };

  it('summarises an upload', () => {
    expect(uploadSummary(base)).toBe(
      '2 files accepted, 1 duplicate skipped, 1 file rejected. Extraction has started; the run below shows its progress.',
    );
    expect(
      uploadSummary({
        ...base,
        accepted: 1,
        duplicates: 0,
        rejected: 0,
        parsing: false,
        awaitingParser: true,
      }),
    ).toBe('1 file accepted. Save a parser to extract records from them.');
    expect(
      uploadSummary({
        ...base,
        runId: null,
        accepted: 0,
        duplicates: 0,
        rejected: 2,
        parsing: false,
      }),
    ).toBe('0 files accepted, 2 files rejected. Nothing was stored.');
  });

  it('formats sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(32 * 1024 * 1024)).toBe('32 MB');
  });
});
