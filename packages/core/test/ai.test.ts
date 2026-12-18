import { describe, expect, it } from 'vitest';
import {
  AiLimitExceeded,
  AiOutputInvalid,
  AiRefusal,
  DomainError,
  redactSensitive,
  totalTokens,
} from '../src';

describe('redactSensitive', () => {
  it('drops the fields marked sensitive and keeps the rest', () => {
    const fields = [
      { key: 'label', sensitive: false },
      { key: 'account', sensitive: true },
      { key: 'amount' },
    ];
    expect(
      redactSensitive(
        [
          { label: 'A', account: '123', amount: 1, extra: 'x' },
          { label: 'B', amount: 2 },
        ],
        fields,
      ),
    ).toEqual([
      { label: 'A', amount: 1, extra: 'x' },
      { label: 'B', amount: 2 },
    ]);
  });
});

describe('AI errors', () => {
  it('are domain errors with a code, a status and a one-sentence message', () => {
    const refusal = new AiRefusal('bio', 'declined');
    expect(refusal).toBeInstanceOf(DomainError);
    expect(refusal).toMatchObject({ code: 'ai_refused', status: 422, category: 'bio' });
    expect(new AiRefusal(null).message).toBe('The AI model declined the request.');

    const invalid = new AiOutputInvalid([
      { path: 'records.0.amount', message: 'Expected number' },
      { path: 'records.1', message: 'Required' },
    ]);
    expect(invalid.message).toBe(
      'The AI output did not match the expected schema: records.0.amount: Expected number',
    );
    expect(new AiLimitExceeded(10, 5)).toMatchObject({ code: 'ai_limit_exceeded', status: 429 });
  });

  it('counts every processed token against the allowance', () => {
    expect(
      totalTokens({ inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 }),
    ).toBe(10);
  });
});
