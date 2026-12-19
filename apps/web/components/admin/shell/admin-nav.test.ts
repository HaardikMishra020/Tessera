import { describe, expect, it } from 'vitest';
import { ADMIN_NAV, isCurrent, visibleNav } from './admin-nav';

/** The flat console list as it stood before Spec 10, with each link's permission rule. */
const PREVIOUS_SECTIONS: { href: string; label: string; permissions: string[] }[] = [
  { href: '/admin/onboarding', label: 'Onboarding', permissions: ['users.manage'] },
  { href: '/admin/entity-types', label: 'Entity types', permissions: ['entity_types.manage'] },
  { href: '/admin/uploads', label: 'Uploads', permissions: ['records.upload', 'sources.manage'] },
  { href: '/admin/records', label: 'Records', permissions: ['semantic.query'] },
  { href: '/admin/sources', label: 'Sources', permissions: ['sources.manage'] },
  { href: '/admin/review', label: 'Review queue', permissions: ['records.review'] },
  { href: '/admin/semantic', label: 'Semantic', permissions: ['semantic.manage'] },
  { href: '/admin/pages', label: 'Pages', permissions: ['pages.edit'] },
  { href: '/admin/menus', label: 'Menus', permissions: ['pages.edit'] },
  { href: '/admin/filter-sets', label: 'Filter sets', permissions: ['pages.edit'] },
  { href: '/admin/fx-rates', label: 'FX rates', permissions: ['pages.edit'] },
  {
    href: '/admin/import',
    label: 'Import',
    permissions: ['entity_types.manage', 'semantic.manage', 'pages.edit'],
  },
  { href: '/admin/users', label: 'Users and roles', permissions: ['users.manage', 'roles.manage'] },
  { href: '/admin/roles', label: 'Roles', permissions: ['roles.manage'] },
  { href: '/admin/modules', label: 'Modules', permissions: ['modules.manage'] },
  { href: '/admin/assistant', label: 'Assistant', permissions: ['ai.generate'] },
  { href: '/admin/approvals', label: 'Approvals', permissions: ['ai.approve', 'ai.generate'] },
  { href: '/admin/audit', label: 'Audit log', permissions: ['audit.view'] },
  { href: '/admin/ai-usage', label: 'AI usage', permissions: ['audit.view'] },
];

/** The groups of R10.11, by link label. */
const SPEC_GROUPS: Record<string, string[]> = {
  Data: ['Sources', 'Uploads', 'Records', 'Review queue'],
  Model: ['Entity types', 'Semantic'],
  Dashboards: ['Pages', 'Menus', 'Filter sets', 'FX rates'],
  Access: ['Users and roles', 'Roles', 'Audit log'],
  AI: ['Assistant', 'Approvals', 'AI usage'],
  Settings: ['Onboarding', 'Modules', 'Import'],
};

describe('ADMIN_NAV', () => {
  it('holds the groups of R10.11 in order, each with its links in order', () => {
    expect(ADMIN_NAV.map((g) => g.label)).toEqual(Object.keys(SPEC_GROUPS));
    for (const group of ADMIN_NAV) {
      expect(group.links.map((l) => l.label)).toEqual(SPEC_GROUPS[group.label]);
    }
  });

  it('keeps every previous link, with its href and permission rule, in exactly one group', () => {
    const all = ADMIN_NAV.flatMap((g) => g.links);
    expect(all).toHaveLength(PREVIOUS_SECTIONS.length);
    for (const previous of PREVIOUS_SECTIONS) {
      const holders = ADMIN_NAV.filter((g) => g.links.some((l) => l.href === previous.href));
      expect(holders, previous.href).toHaveLength(1);
      const link = holders[0]?.links.find((l) => l.href === previous.href);
      expect(link).toEqual(previous);
      expect(SPEC_GROUPS[holders[0]?.label ?? '']).toContain(previous.label);
    }
  });
});

describe('visibleNav', () => {
  it('shows every group to someone holding every permission', () => {
    expect(visibleNav(() => true).map((g) => g.label)).toEqual(Object.keys(SPEC_GROUPS));
  });

  it('shows a link when any one of its permissions is held, and drops empty groups', () => {
    const held = new Set(['ai.approve', 'sources.manage']);
    expect(visibleNav((p) => held.has(p))).toEqual([
      {
        label: 'Data',
        links: [
          { href: '/admin/sources', label: 'Sources' },
          { href: '/admin/uploads', label: 'Uploads' },
        ],
      },
      { label: 'AI', links: [{ href: '/admin/approvals', label: 'Approvals' }] },
    ]);
  });

  it('shows nothing to someone with no permission', () => {
    expect(visibleNav(() => false)).toEqual([]);
  });
});

describe('isCurrent', () => {
  it('matches the href itself and the screens beneath it, not a sibling with the same prefix', () => {
    expect(isCurrent('/admin/roles', '/admin/roles')).toBe(true);
    expect(isCurrent('/admin/roles/new', '/admin/roles')).toBe(true);
    expect(isCurrent('/admin/roles-archive', '/admin/roles')).toBe(false);
    expect(isCurrent('/admin/users', '/admin/roles')).toBe(false);
  });
});
