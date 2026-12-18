import { describe, expect, it } from 'vitest';
import { contributionLines, seededHref } from './modules';

describe('Modules screen helpers', () => {
  it('lists only the kinds a module contributes, widget types first', () => {
    expect(
      contributionLines({
        widgetTypes: ['delta_card'],
        archetypes: [],
        pages: ['delta'],
        menus: [],
        connectors: [],
        permissions: ['delta.view'],
      }),
    ).toEqual([
      { label: 'Widget types', keys: ['delta_card'] },
      { label: 'Pages', keys: ['delta'] },
      { label: 'Permissions', keys: ['delta.view'] },
    ]);
  });

  it('links a seeded draft to its editor', () => {
    expect(seededHref({ kind: 'page', key: 'delta' })).toBe('/admin/pages/delta');
    expect(seededHref({ kind: 'menu', key: 'side menu' })).toBe('/admin/menus/side%20menu');
  });
});
