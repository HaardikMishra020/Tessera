import { describe, expect, it } from 'vitest';
import {
  RateLimitTracker,
  formatWait,
  parseDurationMs,
  readLimitWindows,
  retryAfterMs,
} from '../src/providers/rate-limits';

describe('parseDurationMs', () => {
  it('reads the durations rate-limit headers use', () => {
    expect(parseDurationMs('7.66s')).toBe(7660);
    expect(parseDurationMs('2m59.56s')).toBe(179_560);
    expect(parseDurationMs('1h2m3s')).toBe(3_723_000);
    expect(parseDurationMs('250ms')).toBe(250);
    expect(parseDurationMs('12')).toBe(12_000);
    expect(parseDurationMs('soon')).toBeNull();
    expect(parseDurationMs('3s later')).toBeNull();
    expect(parseDurationMs(undefined)).toBeNull();
  });
});

describe('readLimitWindows', () => {
  it('finds every limit the headers report, whatever its window', () => {
    const now = 1_000;
    const windows = readLimitWindows(
      new Headers({
        'x-ratelimit-limit-tokens': '8000',
        'x-ratelimit-remaining-tokens': '120',
        'x-ratelimit-reset-tokens': '30s',
        'x-ratelimit-remaining-requests': '14398',
        'x-ratelimit-reset-requests': '6s',
        // A window this code has never heard of is still one limit.
        'x-ratelimit-remaining-tokens-15m': '0',
        'x-ratelimit-reset-tokens-15m': '9m',
        // A remaining count without a reset is ignored.
        'x-ratelimit-remaining-other': '4',
      }),
      now,
    );
    expect(windows).toEqual(
      expect.arrayContaining([
        { kind: 'tokens', remaining: 120, limit: 8000, resetAt: 31_000 },
        { kind: 'requests', remaining: 14398, limit: null, resetAt: 7_000 },
        { kind: 'tokens-15m', remaining: 0, limit: null, resetAt: 541_000 },
      ]),
    );
    expect(windows).toHaveLength(3);
  });
});

describe('RateLimitTracker', () => {
  it('waits for the longest refill among the limits a request would break', () => {
    const t = new RateLimitTracker();
    t.observe(
      new Headers({
        'x-ratelimit-remaining-tokens': '500',
        'x-ratelimit-reset-tokens': '20s',
        'x-ratelimit-remaining-tokens-15m': '300',
        'x-ratelimit-reset-tokens-15m': '4m',
        'x-ratelimit-remaining-requests': '10',
        'x-ratelimit-reset-requests': '1h',
      }),
      0,
    );
    expect(t.waitBefore(100, 0)).toBeNull();
    expect(t.waitBefore(400, 0)).toEqual({ ms: 240_000, kind: 'tokens-15m' });
    expect(t.waitBefore(1000, 0)).toEqual({ ms: 240_000, kind: 'tokens-15m' });
    // Once the windows have reset, nothing is in the way.
    expect(t.waitBefore(1000, 300_000)).toBeNull();
  });

  it('does not wait for a limit the request can never fit in', () => {
    const t = new RateLimitTracker();
    t.observe(
      new Headers({
        'x-ratelimit-limit-tokens': '8000',
        'x-ratelimit-remaining-tokens': '100',
        'x-ratelimit-reset-tokens': '30s',
      }),
      0,
    );
    expect(t.waitBefore(9000, 0)).toBeNull();
  });

  it('reports the used-up limit with the furthest reset after a refusal', () => {
    const t = new RateLimitTracker();
    t.observe(
      new Headers({
        'x-ratelimit-remaining-requests': '0',
        'x-ratelimit-reset-requests': '2h',
        'x-ratelimit-remaining-tokens': '0',
        'x-ratelimit-reset-tokens': '10s',
      }),
      0,
    );
    expect(t.exhausted(0)).toEqual({ ms: 7_200_000, kind: 'requests' });
  });
});

describe('retryAfterMs and formatWait', () => {
  it('reads seconds or an HTTP date, and writes waits for people', () => {
    expect(retryAfterMs(new Headers({ 'retry-after': '3' }), 0)).toBe(3000);
    expect(retryAfterMs(new Headers({ 'retry-after': new Date(60_000).toUTCString() }), 0)).toBe(
      60_000,
    );
    expect(retryAfterMs(new Headers(), 0)).toBeNull();
    expect(formatWait(11_500)).toBe('12s');
    expect(formatWait(190_000)).toBe('3m 10s');
    expect(formatWait(3 * 3_600_000 + 12 * 60_000)).toBe('3h 12m');
  });
});
