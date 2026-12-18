import type { SemanticQueryInput } from '@tessera/schemas';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createWidgetValidator,
  isWidgetTypeSchema,
  validateWidget,
  widgetTypeSchemasOf,
  type WidgetTypeSchema,
} from '../src/schemas/index';

/** A module widget type as a module's main entry contributes it: no React, schema and spec only. */
const deltaCard: WidgetTypeSchema<{ metric: string; comparison: 'previous' | 'last_year' }> = {
  key: 'delta_card',
  name: 'Delta card',
  optionsSchema: z.object({
    metric: z.string().min(1),
    comparison: z.enum(['previous', 'last_year']),
  }),
  querySpec: { query: 'required', metrics: 'one', dimensions: 'none', time: 'required' },
};

const timedQuery = {
  metrics: ['total'],
  time: { from: '2026-01-01', to: '2026-03-01', grain: 'month' as const },
};

describe('createWidgetValidator', () => {
  it('validates the core types exactly as validateWidget does', () => {
    const validate = createWidgetValidator();
    const cases: [string, unknown, SemanticQueryInput | undefined][] = [
      ['kpi_card', { title: 'Total' }, { metrics: ['total'] }],
      ['kpi_card', { title: '' }, undefined],
      ['text_block', { text: 'Hello' }, undefined],
    ];
    for (const [type, options, query] of cases) {
      expect(validate(type, options, query)).toEqual(validateWidget(type, options, query));
    }
  });

  it('accepts a module type with valid options and a query that fits its spec', () => {
    const validate = createWidgetValidator([deltaCard]);
    expect(validate('delta_card', { metric: 'total', comparison: 'previous' }, timedQuery)).toEqual(
      [],
    );
  });

  it('reports option and query issues of a module type with widget paths', () => {
    const validate = createWidgetValidator([deltaCard]);
    const issues = validate(
      'delta_card',
      { metric: 'total', comparison: 'tomorrow' },
      {
        metrics: ['total'],
      },
    );
    expect(issues.map((i) => i.path)).toEqual(['options.comparison', 'query.time']);
  });

  it('refuses a type no validator knows', () => {
    expect(createWidgetValidator()('delta_card', {}, timedQuery)).toEqual([
      { path: 'type', message: 'unknown widget type "delta_card"' },
    ]);
  });

  it('keeps the core schema when a module re-contributes a core key', () => {
    const loose: WidgetTypeSchema = { ...deltaCard, key: 'kpi_card', optionsSchema: z.unknown() };
    const validate = createWidgetValidator([loose]);
    expect(validate('kpi_card', { title: '' }, { metrics: ['total'] })).toEqual(
      validateWidget('kpi_card', { title: '' }, { metrics: ['total'] }),
    );
  });
});

describe('widgetTypeSchemasOf', () => {
  it('keeps contributions with an options schema and a query spec', () => {
    expect(isWidgetTypeSchema(deltaCard)).toBe(true);
    expect(isWidgetTypeSchema({ key: 'bare' })).toBe(false);
    expect(isWidgetTypeSchema({ key: 'x', optionsSchema: {}, querySpec: {} })).toBe(false);
    expect(widgetTypeSchemasOf([deltaCard, { key: 'bare' }, null])).toEqual([deltaCard]);
  });
});
