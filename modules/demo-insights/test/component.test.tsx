// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { semanticQuerySchema } from '@tessera/schemas';
import type { WidgetResult } from '@tessera/widgets';
import { VarianceCard, varianceCardExamples, varianceCardOptionsSchema } from '../src/web';
import {
  comparisonOf,
  exampleQuery,
  splitResult,
  totalResult,
} from '../src/variance-card/examples';

afterEach(cleanup);

const query = semanticQuerySchema.parse(exampleQuery);
const options = varianceCardOptionsSchema.parse({ title: 'Total amount' });

function card(props: Partial<Parameters<typeof VarianceCard>[0]>) {
  return render(
    <VarianceCard
      options={options}
      data={null}
      loading={false}
      error={null}
      query={query}
      {...props}
    />,
  );
}

const text = (selector: string) =>
  [...document.querySelectorAll(selector)].map((e) => e.textContent);

describe('VarianceCard', () => {
  it('shows an increase in the metric currency with both values and the periods', () => {
    card({ data: totalResult('1250.00'), companions: comparisonOf(totalResult('1000.00')) });
    expect(text('.tessera-variance__current')).toEqual(['£1,250.00']);
    expect(text('.tessera-variance__change')).toEqual(['▲ +£250.00 (+25.0%)']);
    expect(text('.tessera-variance__previous')).toEqual(['Previous period: £1,000.00']);
    expect(screen.getByLabelText('Up +£250.00 (+25.0%) on previous period')).toBeTruthy();
    expect(text('.tessera-variance__periods')).toEqual([
      '1 Nov 2026 – 30 Nov 2026 compared with 2 Oct 2026 – 31 Oct 2026',
    ]);
    expect(document.querySelector('[data-direction]')?.getAttribute('data-direction')).toBe('up');
  });

  it('shows a decrease against the same period last year with custom labels', () => {
    card({
      options: varianceCardOptionsSchema.parse({
        comparison: 'same_period_last_year',
        currentLabel: 'November',
        previousLabel: 'November last year',
      }),
      data: totalResult('900.00'),
      companions: comparisonOf(totalResult('1200.00')),
    });
    expect(text('.tessera-variance__change')).toEqual(['▼ -£300.00 (-25.0%)']);
    expect(text('.tessera-variance__previous')).toEqual(['November last year: £1,200.00']);
    expect(text('.tessera-variance__periods')).toEqual([
      'November compared with 1 Nov 2025 – 30 Nov 2025',
    ]);
  });

  it('says so when the previous period is zero', () => {
    card({ data: totalResult('480.00'), companions: comparisonOf(totalResult('0')) });
    expect(text('.tessera-variance__change')).toEqual(['▲ +£480.00 (previous value was zero)']);
  });

  it('shows no change when the previous period has no records', () => {
    card({ data: totalResult('480.00'), companions: comparisonOf(totalResult(null)) });
    expect(text('.tessera-variance__current')).toEqual(['£480.00']);
    expect(text('.tessera-variance__change')).toEqual(['No comparison']);
    expect(text('.tessera-variance__previous')).toEqual(['Previous period: no value']);
  });

  it('shows the current value while the comparison loads, and a failed comparison', () => {
    const loading: WidgetResult = { data: null, loading: true, error: null };
    card({ data: totalResult('480.00'), companions: { previous: loading } });
    expect(text('.tessera-variance__previous')).toEqual(['Previous period: loading…']);
    cleanup();
    card({
      data: totalResult('480.00'),
      companions: { previous: { data: null, loading: false, error: 'timed out' } },
    });
    expect(text('.tessera-variance__previous')).toEqual([
      'Previous period: could not be loaded: timed out',
    ]);
  });

  it('asks for a period when the query has no time range', () => {
    card({
      query: semanticQuerySchema.parse({ metrics: ['total_amount'] }),
      data: totalResult('480.00'),
    });
    expect(text('.tessera-variance__previous')).toEqual([
      'Previous period: set a period to compare with',
    ]);
    expect(text('.tessera-variance__periods')).toEqual(['Current period']);
  });

  it('shows one line per currency for a split result', () => {
    card({
      data: splitResult({ GBP: '1250.00', EUR: '300.00' }),
      companions: comparisonOf(splitResult({ GBP: '1300.00', EUR: '250.00' })),
    });
    const currencies = [...document.querySelectorAll('.tessera-variance__line')].map((e) =>
      e.getAttribute('data-currency'),
    );
    expect(currencies).toEqual(['EUR', 'GBP']);
    expect(text('.tessera-variance__current')).toEqual(['€300.00', '£1,250.00']);
    expect(text('.tessera-variance__change')).toEqual(['▲ +€50.00 (+20.0%)', '▼ -£50.00 (-3.8%)']);
  });

  it('shows the warnings of both periods', () => {
    const warn = (message: string) => ({
      code: 'fx_rate_missing' as const,
      currency: 'EUR',
      missingFrom: '2026-10-05',
      message,
    });
    card({
      data: totalResult('10', { warnings: [warn('EUR amounts from 5 Oct are left out.')] }),
      companions: comparisonOf(
        totalResult('8', { warnings: [warn('USD amounts from 5 Oct are left out.')] }),
      ),
    });
    expect(screen.getByRole('note').textContent).toBe(
      '1 Nov 2026 – 30 Nov 2026: EUR amounts from 5 Oct are left out. Previous period: USD amounts from 5 Oct are left out.',
    );
  });

  it('applies its own format override', () => {
    card({
      options: varianceCardOptionsSchema.parse({ format: { kind: 'money', decimals: 0 } }),
      data: totalResult('1250.40'),
      companions: comparisonOf(totalResult('1000.00')),
    });
    expect(text('.tessera-variance__current')).toEqual(['£1,250']);
  });

  it('refuses a query with a time grain and a metric not in the result', () => {
    card({
      query: semanticQuerySchema.parse({
        ...exampleQuery,
        time: { ...exampleQuery.time, grain: 'month' },
      }),
      data: totalResult('1'),
    });
    expect(screen.getByRole('alert').textContent).toMatch(/remove the time grain/);
    cleanup();
    card({
      options: varianceCardOptionsSchema.parse({ metric: 'record_count' }),
      data: totalResult('1'),
    });
    expect(screen.getByRole('alert').textContent).toBe(
      'metric "record_count" is not in the result',
    );
  });

  it('renders every gallery example', () => {
    for (const example of varianceCardExamples) {
      const { unmount } = render(
        <VarianceCard
          options={varianceCardOptionsSchema.parse(example.options)}
          data={example.data}
          loading={false}
          error={null}
          query={example.query ? semanticQuerySchema.parse(example.query) : undefined}
          companions={example.companions}
        />,
      );
      expect(document.querySelector('.tessera-variance__current'), example.name).toBeTruthy();
      unmount();
    }
  });
});
