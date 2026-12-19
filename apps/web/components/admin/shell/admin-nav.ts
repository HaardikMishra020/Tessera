/** One console link and the permissions that open it: any one of them is enough. */
export interface NavLink {
  href: string;
  label: string;
  permissions: readonly string[];
}

/** A labelled group of console links in the sidebar (Spec 10, R10.11). */
export interface NavGroup {
  label: string;
  links: readonly NavLink[];
}

/**
 * The console's sections, grouped as R10.11 lists them. Each link keeps the permission rule it had
 * in the flat list before Spec 10; the platform administrator holds every permission.
 */
export const ADMIN_NAV: readonly NavGroup[] = [
  {
    label: 'Data',
    links: [
      { href: '/admin/sources', label: 'Sources', permissions: ['sources.manage'] },
      {
        href: '/admin/uploads',
        label: 'Uploads',
        permissions: ['records.upload', 'sources.manage'],
      },
      { href: '/admin/records', label: 'Records', permissions: ['semantic.query'] },
      { href: '/admin/review', label: 'Review queue', permissions: ['records.review'] },
    ],
  },
  {
    label: 'Model',
    links: [
      { href: '/admin/entity-types', label: 'Entity types', permissions: ['entity_types.manage'] },
      { href: '/admin/semantic', label: 'Semantic', permissions: ['semantic.manage'] },
    ],
  },
  {
    label: 'Dashboards',
    links: [
      { href: '/admin/pages', label: 'Pages', permissions: ['pages.edit'] },
      { href: '/admin/menus', label: 'Menus', permissions: ['pages.edit'] },
      { href: '/admin/filter-sets', label: 'Filter sets', permissions: ['pages.edit'] },
      { href: '/admin/fx-rates', label: 'FX rates', permissions: ['pages.edit'] },
    ],
  },
  {
    label: 'Access',
    links: [
      {
        href: '/admin/users',
        label: 'Users and roles',
        permissions: ['users.manage', 'roles.manage'],
      },
      { href: '/admin/roles', label: 'Roles', permissions: ['roles.manage'] },
      { href: '/admin/audit', label: 'Audit log', permissions: ['audit.view'] },
    ],
  },
  {
    label: 'AI',
    links: [
      { href: '/admin/assistant', label: 'Assistant', permissions: ['ai.generate'] },
      {
        href: '/admin/approvals',
        label: 'Approvals',
        permissions: ['ai.approve', 'ai.generate'],
      },
      { href: '/admin/ai-usage', label: 'AI usage', permissions: ['audit.view'] },
    ],
  },
  {
    label: 'Settings',
    links: [
      { href: '/admin/onboarding', label: 'Onboarding', permissions: ['users.manage'] },
      { href: '/admin/modules', label: 'Modules', permissions: ['modules.manage'] },
      {
        href: '/admin/import',
        label: 'Import',
        permissions: ['entity_types.manage', 'semantic.manage', 'pages.edit'],
      },
    ],
  },
];

/** A link plain enough to hand from a server component to the client sidebar. */
export interface VisibleLink {
  href: string;
  label: string;
}

/** A group with only the links the person may open. */
export interface VisibleGroup {
  label: string;
  links: VisibleLink[];
}

/**
 * The groups and links a person sees: a link shows when they hold any of its permissions, and a
 * group with no link left is dropped (R10.11).
 */
export function visibleNav(
  can: (permission: string) => boolean,
  groups: readonly NavGroup[] = ADMIN_NAV,
): VisibleGroup[] {
  return groups
    .map((group) => ({
      label: group.label,
      links: group.links
        .filter((link) => link.permissions.some(can))
        .map(({ href, label }) => ({ href, label })),
    }))
    .filter((group) => group.links.length > 0);
}

/** Whether a link is the current screen: the path is its href or lies beneath it (R10.12). */
export function isCurrent(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}
