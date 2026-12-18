import type { ModuleContributionKeys, SeededObjectView } from './types';

/** Labels of the contribution kinds, in the order the Modules screen lists them. */
const KIND_LABELS: [keyof ModuleContributionKeys, string][] = [
  ['widgetTypes', 'Widget types'],
  ['pages', 'Pages'],
  ['menus', 'Menus'],
  ['archetypes', 'Archetypes'],
  ['connectors', 'Connectors'],
  ['permissions', 'Permissions'],
];

/** The non-empty contribution kinds of a module as label and keys, for the Modules screen. */
export function contributionLines(
  contributes: ModuleContributionKeys,
): { label: string; keys: string[] }[] {
  return KIND_LABELS.filter(([kind]) => contributes[kind].length > 0).map(([kind, label]) => ({
    label,
    keys: contributes[kind],
  }));
}

/** Where the admin console edits a seeded draft. */
export function seededHref(object: Pick<SeededObjectView, 'kind' | 'key'>): string {
  return `/admin/${object.kind === 'page' ? 'pages' : 'menus'}/${encodeURIComponent(object.key)}`;
}
