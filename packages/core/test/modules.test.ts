import { describe, expect, it } from 'vitest';
import {
  CORE_PERMISSIONS,
  TenantModuleRegistry,
  validateModuleManifest,
  type ModuleManifest,
} from '../src';

const platform: ModuleManifest = {
  key: 'platform_fixture',
  name: 'Platform fixture',
  version: '1.0.0',
  platform: true,
  widgetTypes: [{ key: 'kpi' }],
  pages: [{ key: 'home' }],
};

const connectorModule: ModuleManifest = {
  key: 'connector_fixture',
  name: 'Connector fixture',
  version: '1.0.0',
  platform: true,
  connectors: [{ key: 'fixture_api' }],
};

const custom: ModuleManifest = {
  key: 'custom_fixture',
  name: 'Custom fixture',
  version: '0.2.0',
  widgetTypes: [{ key: 'gauge' }],
  pages: [{ key: 'gauges' }],
  menus: [{ key: 'gauges_menu' }],
  connectors: [{ key: 'custom_api' }],
  permissions: [{ key: 'gauges.view', description: 'Open the gauges' }],
};

const registry = new TenantModuleRegistry([platform, connectorModule, custom]);

describe('TenantModuleRegistry', () => {
  it('lists every loaded module with what it contributes', () => {
    expect(registry.list().map((m) => [m.key, m.platform])).toEqual([
      ['platform_fixture', true],
      ['connector_fixture', true],
      ['custom_fixture', false],
    ]);
    expect(registry.describe('custom_fixture').contributes).toEqual({
      widgetTypes: ['gauge'],
      archetypes: [],
      pages: ['gauges'],
      menus: ['gauges_menu'],
      connectors: ['custom_api'],
      permissions: ['gauges.view'],
    });
  });

  it('enables platform modules for every tenant and customer modules only by their row', () => {
    expect([...registry.enabledKeys([])].sort()).toEqual(['connector_fixture', 'platform_fixture']);
    expect(
      registry.enabledKeys([
        { moduleKey: 'custom_fixture', enabled: true },
        { moduleKey: 'no_longer_loaded', enabled: true },
      ]),
    ).toEqual(new Set(['platform_fixture', 'connector_fixture', 'custom_fixture']));
    // A row cannot switch a platform module off.
    expect(
      registry
        .enabledKeys([{ moduleKey: 'platform_fixture', enabled: false }])
        .has('platform_fixture'),
    ).toBe(true);
  });

  it('allows a disabled module nothing and leaves core contributions alone', () => {
    const off = registry.forTenant([{ moduleKey: 'custom_fixture', enabled: false }]);
    expect(off.allowsWidgetType('gauge')).toBe(false);
    expect(off.allowsWidgetType('kpi')).toBe(true);
    expect(off.allowsWidgetType('not_from_any_module')).toBe(true);
    expect(off.allowsConnector('custom_api')).toBe(false);
    expect(off.allowsConnector('fixture_api')).toBe(true);
    expect(off.servesObjectOf('custom_fixture')).toBe(false);
    expect(off.servesObjectOf(null)).toBe(true);
    const definitions = [
      ...CORE_PERMISSIONS,
      { key: 'gauges.view', description: 'Open the gauges', owner: 'custom_fixture' },
    ];
    expect(off.permissions(definitions).map((p) => p.key)).not.toContain('gauges.view');
    expect(off.permissions(definitions).map((p) => p.key)).toContain('modules.manage');

    const on = registry.forTenant([{ moduleKey: 'custom_fixture', enabled: true }]);
    expect(on.allowsWidgetType('gauge')).toBe(true);
    expect(on.allowsConnector('custom_api')).toBe(true);
    expect(on.servesObjectOf('custom_fixture')).toBe(true);
    expect(on.permissions(definitions).map((p) => p.key)).toContain('gauges.view');
    expect(on.filter('widgetTypes', [{ key: 'gauge' }, { key: 'kpi' }])).toHaveLength(2);
    expect(off.filter('widgetTypes', [{ key: 'gauge' }, { key: 'kpi' }])).toEqual([{ key: 'kpi' }]);
  });

  it('refuses a module loaded twice and reports unknown modules', () => {
    expect(() => new TenantModuleRegistry([custom, custom])).toThrow(/loaded twice/);
    expect(() => registry.manifest('missing')).toThrow(/Module/);
    expect(registry.isPlatform('custom_fixture')).toBe(false);
    expect(registry.isPlatform('platform_fixture')).toBe(true);
  });

  it('manifest validation rejects duplicate menu keys', () => {
    expect(
      validateModuleManifest({ ...custom, menus: [{ key: 'm' }, { key: 'm' }] }).map((i) => i.path),
    ).toEqual(['menus[1].key']);
  });
});

describe('TenantContributions.hidden', () => {
  it('lists only the keys that disabled modules alone contribute', () => {
    expect(registry.forTenant([]).hidden()).toEqual({
      widgetTypes: ['gauge'],
      archetypes: [],
      pages: ['gauges'],
      menus: ['gauges_menu'],
      connectors: ['custom_api'],
      permissions: ['gauges.view'],
    });
    expect(
      registry.forTenant([{ moduleKey: 'custom_fixture', enabled: true }]).hidden().widgetTypes,
    ).toEqual([]);
  });
});
