import {
  textBlockOptionsSchema,
  type ModuleWebManifest,
  type WidgetTypeDefinition,
} from '@tessera/widgets';
import { describe, expect, it } from 'vitest';
import { availableWidgetTypes, combineWidgetTypes, moduleWidgetTypeKeys } from './widget-types';

function type(key: string, name = key): WidgetTypeDefinition {
  // Any options schema will do: these tests are about keys and order.
  return {
    key,
    name,
    component: () => null,
    optionsSchema: textBlockOptionsSchema as WidgetTypeDefinition['optionsSchema'],
    querySpec: { query: 'none', metrics: 'none', dimensions: 'none', time: 'none' },
    examples: [],
  };
}

const core = [type('kpi_card'), type('table')];
const modules: ModuleWebManifest[] = [
  { key: 'first_module', widgetTypes: [type('delta_card'), type('kpi_card', 'Imposter')] },
  { key: 'second_module', widgetTypes: [type('delta_card', 'Second'), type('ring_chart')] },
  { key: 'server_only' },
];

describe('module widget types in the web registry (R6.2)', () => {
  it('adds module types after the core ones and never replaces a taken key', () => {
    const combined = combineWidgetTypes(core, modules);
    expect(combined.map((t) => `${t.key}:${t.name}`)).toEqual([
      'kpi_card:kpi_card',
      'table:table',
      'delta_card:delta_card',
      'ring_chart:ring_chart',
    ]);
  });

  it('leaves out the hidden keys and keeps the order', () => {
    const combined = combineWidgetTypes(core, modules);
    expect(
      availableWidgetTypes(combined, new Set(['delta_card', 'no_such'])).map((t) => t.key),
    ).toEqual(['kpi_card', 'table', 'ring_chart']);
    expect(availableWidgetTypes(combined, new Set())).toHaveLength(4);
  });

  it('lists every module widget type key, to hide them all when the tenant is unknown', () => {
    expect(moduleWidgetTypeKeys(modules)).toEqual([
      'delta_card',
      'kpi_card',
      'delta_card',
      'ring_chart',
    ]);
  });
});
