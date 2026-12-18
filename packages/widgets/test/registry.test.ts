import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CORE_WIDGET_KEYS,
  CORE_WIDGET_TYPES,
  WidgetRegistryError,
  createWidgetRegistry,
  defaultWidgetRegistry,
  getWidgetType,
  listWidgetTypes,
  registerWidgetType,
  validateWidgetOptions,
  type WidgetTypeDefinition,
} from '../src/index';

const custom: WidgetTypeDefinition<{ label: string }> = {
  key: 'custom_badge',
  name: 'Custom badge',
  component: () => null,
  optionsSchema: z.object({ label: z.string() }),
  querySpec: { query: 'none', metrics: 'none', dimensions: 'none', time: 'none' },
  examples: [],
};

describe('WidgetRegistry', () => {
  it('registers the six core types and lists them sorted by key', () => {
    const registry = createWidgetRegistry();
    registry.registerAll(CORE_WIDGET_TYPES);
    expect(registry.list().map((t) => t.key)).toEqual([...CORE_WIDGET_KEYS].sort());
    expect(registry.has('kpi_card')).toBe(true);
    expect(registry.get('table').name).toBe('Table');
  });

  it('throws a typed error for an unknown key', () => {
    const registry = createWidgetRegistry();
    let caught: unknown;
    try {
      registry.get('pie_chart');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(WidgetRegistryError);
    expect(caught).toMatchObject({ code: 'unknown_widget_type', key: 'pie_chart' });
  });

  it('rejects duplicate and malformed keys', () => {
    const registry = createWidgetRegistry();
    registry.register(custom);
    expect(() => registry.register(custom)).toThrow(/already registered/);
    expect(() => registry.register({ ...custom, key: 'CustomBadge' })).toThrow(/lower snake case/);
  });

  it('exposes options schemas in the shape validateWidgetOptions takes', () => {
    const registry = createWidgetRegistry();
    registry.register(custom);
    const schemas = registry.optionSchemas();
    expect(validateWidgetOptions('custom_badge', { label: 'ok' }, schemas)).toEqual([]);
    expect(validateWidgetOptions('custom_badge', {}, schemas)).toHaveLength(1);
    expect(validateWidgetOptions('kpi_card', {}, schemas)[0]?.path).toBe('type');
  });

  it('every core type has at least one example whose options pass its own schema', () => {
    for (const type of CORE_WIDGET_TYPES) {
      expect(type.examples.length, type.key).toBeGreaterThan(0);
      for (const example of type.examples) {
        const result = type.optionsSchema.safeParse(example.options);
        expect(result.success, `${type.key}: ${example.name}`).toBe(true);
      }
    }
  });
});

describe('default registry', () => {
  it('serves the module-level functions', () => {
    registerWidgetType(custom);
    expect(getWidgetType('custom_badge')).toBe(custom);
    expect(listWidgetTypes().some((t) => t.key === 'custom_badge')).toBe(true);
    expect(defaultWidgetRegistry.has('custom_badge')).toBe(true);
    expect(() => getWidgetType('nope')).toThrow(WidgetRegistryError);
  });
});
