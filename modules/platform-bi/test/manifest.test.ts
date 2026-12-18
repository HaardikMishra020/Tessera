import { describe, expect, it } from 'vitest';
import { PermissionRegistry, validateModuleManifest } from '@tessera/core';
import { ARCHETYPE_KEYS, pageSchema } from '@tessera/schemas';
import {
  CORE_WIDGET_KEYS,
  checkQuery,
  createWidgetRegistry,
  validateWidgetOptions,
} from '@tessera/widgets';
import { defaultViewerPage, platformBiManifest, register } from '../src/index';

describe('platform-bi manifest', () => {
  it('is structurally valid and names the four archetypes and six widget types', () => {
    expect(validateModuleManifest(platformBiManifest)).toEqual([]);
    expect(platformBiManifest.archetypes?.map((a) => a.key).sort()).toEqual(
      [...ARCHETYPE_KEYS].sort(),
    );
    expect(platformBiManifest.widgetTypes?.map((w) => w.key).sort()).toEqual(
      [...CORE_WIDGET_KEYS].sort(),
    );
  });

  it('ships a Viewer page that passes pageSchema and every widget type check', () => {
    const page = pageSchema.parse(defaultViewerPage);
    expect(page.permission).toBe('pages.view');
    expect(page.widgets.map((w) => w.type)).toEqual([
      'filter_bar',
      'kpi_card',
      'kpi_card',
      'bar_chart',
      'table',
    ]);
    const registry = createWidgetRegistry();
    register({ widgets: registry });
    for (const [i, widget] of page.widgets.entries()) {
      const type = registry.get(widget.type);
      expect(validateWidgetOptions(widget.type, widget.options), `widget ${i} options`).toEqual([]);
      expect(checkQuery(type.querySpec, widget.query), `widget ${i} query`).toEqual([]);
    }
  });

  it('registers without error into fresh registries and refuses to register twice', () => {
    const widgets = createWidgetRegistry();
    const permissions = new PermissionRegistry();
    expect(() => register({ widgets, permissions })).not.toThrow();
    expect(widgets.list()).toHaveLength(CORE_WIDGET_KEYS.length);
    expect(permissions.list()).toEqual([]);
    expect(() => register({ widgets, permissions })).toThrow(/already registered/);
  });
});
