import { describe, expect, it } from 'vitest';
import { computeVariance, subtractDecimals, varianceWarnings, type Variance } from '../src/index';
import { splitResult, totalResult } from '../src/variance-card/examples';

const warning = (currency: string) => ({
  code: 'fx_rate_missing' as const,
  currency,
  missingFrom: '2026-11-03',
  message: `Amounts in ${currency} from 3 Nov 2026 are left out: no rate.`,
});

function lines(result: Variance | { error: string }) {
  if ('error' in result) throw new Error(result.error);
  return result.lines;
}

describe('subtractDecimals', () => {
  it('subtracts decimal strings exactly', () => {
    expect(subtractDecimals('1250.00', '1000')).toBe('250.00');
    expect(subtractDecimals('0.1', '0.3')).toBe('-0.2');
    expect(subtractDecimals('-5', '-7.25')).toBe('2.25');
    expect(subtractDecimals('100000000000000000000.01', '0.02')).toBe('99999999999999999999.99');
  });
});

describe('computeVariance', () => {
  it('reports an increase with its absolute and percentage change', () => {
    expect(
      lines(computeVariance(totalResult('1250.00'), totalResult('1000.00'), undefined)),
    ).toEqual([
      {
        currency: undefined,
        current: '1250.00',
        previous: '1000.00',
        change: '250.00',
        ratio: 0.25,
        direction: 'up',
        note: undefined,
      },
    ]);
  });

  it('reports a decrease', () => {
    const [line] = lines(computeVariance(totalResult('900'), totalResult('1200'), 'total_amount'));
    expect(line).toMatchObject({ change: '-300', ratio: -0.25, direction: 'down' });
  });

  it('reports no change', () => {
    const [line] = lines(computeVariance(totalResult('10.5'), totalResult('10.50'), undefined));
    expect(line).toMatchObject({ change: '0.00', ratio: 0, direction: 'unchanged' });
  });

  it('gives a change but no percentage when the previous period is zero', () => {
    const [line] = lines(computeVariance(totalResult('480'), totalResult('0'), undefined));
    expect(line).toMatchObject({
      change: '480',
      ratio: null,
      direction: 'up',
      note: 'zero_previous',
    });
  });

  it('gives no change when the previous period has no value or no result', () => {
    for (const previous of [totalResult(null), { columns: [], rows: [] }, null]) {
      const [line] = lines(computeVariance(totalResult('480'), previous, undefined));
      expect(line).toMatchObject({
        current: '480',
        previous: null,
        change: null,
        direction: 'unknown',
        note: 'no_previous',
      });
    }
  });

  it('gives no change when the current period has no value', () => {
    const [line] = lines(computeVariance(totalResult(null), totalResult('100'), undefined));
    expect(line).toMatchObject({ current: null, previous: '100', note: 'no_current' });
  });

  it('compares a currency split line by line, including a currency only one period has', () => {
    const result = computeVariance(
      splitResult({ GBP: '1250.00', EUR: '300.00' }),
      splitResult({ GBP: '1300.00', USD: '40.00' }),
      undefined,
    );
    expect(lines(result).map((l) => [l.currency, l.change, l.direction, l.note])).toEqual([
      ['EUR', null, 'unknown', 'no_previous'],
      ['GBP', '-50.00', 'down', undefined],
      ['USD', null, 'unknown', 'no_current'],
    ]);
  });

  it('accepts numbers, as counts arrive', () => {
    const data = (n: number) => ({
      columns: [{ key: 'record_count', kind: 'metric' as const, type: 'integer' as const }],
      rows: [{ record_count: n }],
    });
    const [line] = lines(computeVariance(data(12), data(8), 'record_count'));
    expect(line).toMatchObject({ change: '4', ratio: 0.5, direction: 'up' });
  });

  it('refuses a metric that is not in the result', () => {
    expect(computeVariance(totalResult('1'), totalResult('1'), 'record_count')).toEqual({
      error: 'metric "record_count" is not in the result',
    });
  });
});

describe('varianceWarnings', () => {
  it('labels each warning with its period and shows one both periods share once', () => {
    const current = totalResult('1', { warnings: [warning('EUR'), warning('USD')] });
    const previous = totalResult('1', { warnings: [warning('EUR')] });
    expect(
      varianceWarnings(current, previous, { current: 'November', previous: 'Previous period' }).map(
        (w) => w.message,
      ),
    ).toEqual([
      'Amounts in EUR from 3 Nov 2026 are left out: no rate. (both periods)',
      'November: Amounts in USD from 3 Nov 2026 are left out: no rate.',
    ]);
    expect(
      varianceWarnings(totalResult('1'), previous, { current: 'Now', previous: 'Before' }).map(
        (w) => w.message,
      ),
    ).toEqual(['Before: Amounts in EUR from 3 Nov 2026 are left out: no rate.']);
  });
});
