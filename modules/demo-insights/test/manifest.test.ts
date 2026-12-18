import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  assertValidModuleManifest,
  loadModules,
  PermissionRegistry,
  validateModuleManifest,
} from '@tessera/core';
import { menuSchema, pageSchema } from '@tessera/schemas';
import {
  checkQuery,
  CORE_WIDGET_KEYS,
  CORE_WIDGET_TYPES,
  createWidgetRegistry,
  validateWidgetOptions,
} from '@tessera/widgets';
import * as root from '../src/index';
import {
  demoInsightsManifest,
  insightsMenu,
  register,
  varianceCardOptionsJsonSchema,
  varianceCardOptionsSchema,
  varianceCardType,
  variancePage,
} from '../src/index';
import * as web from '../src/web';
import { DEMO_DIMENSIONS, DEMO_METRICS } from '@tessera/db';
import { demoLikeDefinition } from './fixture';

describe('demo-insights manifest', () => {
  it('is a valid customer module contributing variance_card, the variance page and its menu', () => {
    expect(validateModuleManifest(demoInsightsManifest)).toEqual([]);
    expect(() => assertValidModuleManifest(demoInsightsManifest)).not.toThrow();
    expect(demoInsightsManifest.key).toBe('demo_insights');
    expect(demoInsightsManifest.platform).toBeUndefined();
    expect(demoInsightsManifest.widgetTypes?.map((w) => w.key)).toEqual(['variance_card']);
    expect(demoInsightsManifest.pages?.map((p) => p.key)).toEqual(['variance']);
    expect(demoInsightsManifest.menus?.map((m) => m.key)).toEqual(['demo_insights']);
    expect(demoInsightsManifest.permissions).toEqual([]);
  });

  it('loads through the host loader (ADR 0009) from its root entry', async () => {
    const [loaded] = await loadModules(['@tessera/demo-insights'], async () => ({ ...root }));
    expect(loaded?.manifest.key).toBe('demo_insights');
  });

  it('keeps React out of the root entry', () => {
    const rootFiles = [
      '../src/index.ts',
      '../src/pages/variance.ts',
      '../src/variance-card/definition.ts',
      '../src/variance-card/options.ts',
      '../src/variance-card/periods.ts',
      '../src/variance-card/compute.ts',
    ];
    for (const file of rootFiles) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      const runtimeImports = [...source.matchAll(/^import (?!type )[^;]*from '([^']+)'/gm)].map(
        (m) => m[1],
      );
      for (const specifier of runtimeImports) {
        expect(specifier, file).not.toMatch(/^react|^@tessera\/widgets$|component|web/);
      }
    }
    expect('component' in varianceCardType).toBe(false);
  });

  it('offers the web app the full definition with the component', () => {
    expect(web.manifest.key).toBe('demo_insights');
    const [widget] = web.manifest.widgetTypes;
    expect(widget?.key).toBe('variance_card');
    expect(typeof widget?.component).toBe('function');
    expect(widget?.optionsSchema).toBe(varianceCardOptionsSchema);
    expect(widget?.defaultSize).toEqual({ w: 4, h: 3 });
    expect(widget?.examples.length).toBeGreaterThan(0);
    expect(web.manifest.pages).toBe(demoInsightsManifest.pages);
    // Registers beside the core types without a clash.
    const registry = createWidgetRegistry();
    expect(() => registry.registerAll(web.manifest.widgetTypes)).not.toThrow();
    expect(CORE_WIDGET_KEYS as readonly string[]).not.toContain('variance_card');
  });

  it('registers no permissions of its own', () => {
    const permissions = new PermissionRegistry();
    register({ permissions });
    expect(permissions.list()).toEqual([]);
  });
});

describe('variance_card options', () => {
  it('defaults the comparison and refuses unknown values', () => {
    expect(varianceCardOptionsSchema.parse({})).toEqual({ comparison: 'previous_period' });
    expect(varianceCardOptionsSchema.safeParse({ comparison: 'last_week' }).success).toBe(false);
    expect(varianceCardOptionsSchema.safeParse({ metric: 'Not A Key' }).success).toBe(false);
    expect(
      varianceCardOptionsSchema.safeParse({ format: { kind: 'money', currency: 'gbp' } }).success,
    ).toBe(false);
  });

  it('exports a JSON Schema the generic form can render', () => {
    expect(varianceCardOptionsJsonSchema).toMatchObject({
      type: 'object',
      properties: {
        metric: { type: 'string' },
        comparison: { enum: ['previous_period', 'same_period_last_year'] },
        currentLabel: { type: 'string' },
        previousLabel: { type: 'string' },
      },
    });
    expect(varianceCardOptionsJsonSchema['required'] ?? []).toEqual([]);
  });
});

describe('variance page', () => {
  const page = pageSchema.parse(variancePage);
  const registry = createWidgetRegistry();
  registry.registerAll([...CORE_WIDGET_TYPES, ...web.manifest.widgetTypes]);

  it('passes pageSchema and the menu passes menuSchema, pointing at the page', () => {
    expect(page.key).toBe('variance');
    expect(page.permission).toBe('pages.view');
    expect(menuSchema.parse(insightsMenu).items).toEqual([
      { label: 'Variance', pageKey: 'variance', permission: 'pages.view' },
    ]);
  });

  it('uses variance_card for total_amount and core widgets that all validate', () => {
    expect(page.widgets.map((w) => w.type)).toEqual([
      'variance_card',
      'variance_card',
      'variance_card',
      'bar_chart',
      'table',
    ]);
    expect(page.widgets[0]?.query?.metrics).toEqual(['total_amount']);
    for (const [i, widget] of page.widgets.entries()) {
      if (widget.type === 'variance_card') {
        expect(varianceCardOptionsSchema.safeParse(widget.options).success, `widget ${i}`).toBe(
          true,
        );
        expect(checkQuery(varianceCardType.querySpec, widget.query), `widget ${i}`).toEqual([]);
      } else {
        expect(validateWidgetOptions(widget.type, widget.options), `widget ${i}`).toEqual([]);
        expect(checkQuery(registry.get(widget.type).querySpec, widget.query)).toEqual([]);
      }
    }
  });

  it('names only metrics and dimensions the demo tenant defines', () => {
    const metrics = new Set(DEMO_METRICS.map((m) => m.key));
    const dimensions = new Set(DEMO_DIMENSIONS.map((d) => d.key));
    // The compiler tests' fixture model mirrors the demo's keys.
    expect(demoLikeDefinition.metrics.map((m) => m.key).filter((k) => !metrics.has(k))).toEqual([]);
    expect(
      demoLikeDefinition.dimensions.map((d) => d.key).filter((k) => !dimensions.has(k)),
    ).toEqual([]);
    for (const widget of page.widgets) {
      for (const m of widget.query?.metrics ?? []) expect(metrics).toContain(m);
      for (const d of widget.query?.dimensions ?? []) expect(dimensions).toContain(d);
      if (widget.query?.time?.field) expect(dimensions).toContain(widget.query.time.field);
    }
    for (const filter of page.filters) expect(dimensions).toContain(filter.dimension);
  });
});
