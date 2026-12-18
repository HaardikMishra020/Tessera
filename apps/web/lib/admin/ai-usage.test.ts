import { describe, expect, it } from 'vitest';
import {
  formatCost,
  formatDuration,
  formatTokens,
  monthLabel,
  monthParam,
  outcomeLabel,
  purposeLabel,
  shiftMonth,
  usageMeter,
} from './ai-usage';

describe('AI usage formatting', () => {
  it('formats tokens with thousands separators', () => {
    expect(formatTokens(2_000_000)).toBe('2,000,000');
    expect(formatTokens(0)).toBe('0');
  });

  it('shows cost in dollars, or unknown when nothing was priced', () => {
    expect(formatCost(null)).toBe('unknown');
    expect(formatCost(0.012)).toBe('$0.0120');
    expect(formatCost(12.5)).toBe('$12.50');
    expect(formatCost(0.5, 1)).toBe('$0.5000 + unknown for 1 unpriced call');
    expect(formatCost(0.5, 2)).toBe('$0.5000 + unknown for 2 unpriced calls');
  });

  it('meters usage against the limit', () => {
    expect(usageMeter(2100, 2_000_000)).toEqual({
      ratio: 0.00105,
      percent: 0.1,
      level: 'ok',
      text: '2,100 of 2,000,000 tokens (0.1%)',
    });
    expect(usageMeter(85, 100).level).toBe('warning');
    expect(usageMeter(120, 100)).toMatchObject({ ratio: 1, percent: 120, level: 'over' });
    expect(usageMeter(0, 0)).toMatchObject({ ratio: 1, percent: 100, level: 'over' });
  });

  it('labels purposes, outcomes and durations', () => {
    expect(purposeLabel('extract_records')).toBe('Record extraction');
    expect(purposeLabel('other')).toBe('other');
    expect(outcomeLabel('limit_exceeded')).toBe('Monthly limit reached');
    expect(formatDuration(850)).toBe('850 ms');
    expect(formatDuration(12_400)).toBe('12.4 s');
  });

  it('names and moves between months', () => {
    expect(monthLabel('2026-12')).toBe('December 2026');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(monthParam('2026-11')).toBe('2026-11');
    expect(monthParam('2026-13')).toBeUndefined();
    expect(monthParam(undefined)).toBeUndefined();
  });
});
