import { InvariantError } from './errors';
import type { PermissionDefinition } from './permissions';

/**
 * The module contract (docs/ARCHITECTURE.md, "Module manifest"; docs/adr/0003). A module is a
 * folder under modules/ that exports one manifest declaring what it contributes. The core only
 * knows that every contribution has a key; the package that owns a kind defines its full shape
 * and its registration function: widget types in @tessera/widgets, archetypes and pages in
 * @tessera/schemas. Keeping the shapes out of this package keeps @tessera/core free of React and
 * of the schema package, so the API and the worker can load manifests without either.
 *
 * Contribution kinds the architecture lists but no module ships yet (parsers, routes, jobs,
 * migrations, event handlers) are added here when the first module ships one; adding an optional
 * field never breaks an existing manifest. Which contributions a tenant may use is decided by
 * `TenantModuleRegistry` (modules.ts) from the tenant's enabled modules.
 */
export interface ModuleContribution {
  key: string;
}

/** Module keys: lower snake case, like every other platform key. */
const MODULE_KEY = /^[a-z][a-z0-9_]*$/;
/** Semantic version without build metadata. */
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

export interface ModuleManifest<
  TWidgetType extends ModuleContribution = ModuleContribution,
  TArchetype extends ModuleContribution = ModuleContribution,
  TPage extends ModuleContribution = ModuleContribution,
  TConnector extends ModuleContribution = ModuleContribution,
  TMenu extends ModuleContribution = ModuleContribution,
> {
  key: string;
  name: string;
  version: string;
  /** One or two sentences for the tenant admin's Modules screen. */
  description?: string | undefined;
  /**
   * A platform module (the core BI module and the connector modules) is enabled for every tenant
   * and cannot be disabled (Spec 06, R6.1). Customer modules leave this unset and are enabled per
   * tenant through `tenant_modules`.
   */
  platform?: boolean;
  /** Archetypes a tenant can adopt; seeded into tenant configuration on enable. */
  archetypes?: readonly TArchetype[];
  /** Widget types available in the page builder once the module is enabled. */
  widgetTypes?: readonly TWidgetType[];
  /** Connector definitions (Spec 02); typed fully in @tessera/connector-sdk. */
  connectors?: readonly TConnector[];
  /** Default page documents, seeded as drafts on enable. */
  pages?: readonly TPage[];
  /** Default menu documents, seeded as drafts on enable; typed fully in @tessera/schemas. */
  menus?: readonly TMenu[];
  /** Permissions the module checks; the registry records the module key as owner. */
  permissions?: readonly Omit<PermissionDefinition, 'owner'>[];
}

export interface ManifestIssue {
  path: string;
  message: string;
}

function duplicateKeys(items: readonly ModuleContribution[] | undefined, path: string) {
  const seen = new Set<string>();
  const issues: ManifestIssue[] = [];
  for (const [i, item] of (items ?? []).entries()) {
    if (seen.has(item.key))
      issues.push({ path: `${path}[${i}].key`, message: `duplicate key "${item.key}"` });
    seen.add(item.key);
  }
  return issues;
}

/**
 * Structural checks every manifest must pass before its contributions are registered. The
 * contents of each contribution are validated by the package that owns the kind.
 */
export function validateModuleManifest(manifest: ModuleManifest): ManifestIssue[] {
  const issues: ManifestIssue[] = [];
  if (!MODULE_KEY.test(manifest.key))
    issues.push({ path: 'key', message: 'must be lower snake case starting with a letter' });
  if (manifest.name.trim().length === 0) issues.push({ path: 'name', message: 'is required' });
  if (!SEMVER.test(manifest.version))
    issues.push({ path: 'version', message: 'must be a semantic version such as 1.0.0' });
  issues.push(
    ...duplicateKeys(manifest.archetypes, 'archetypes'),
    ...duplicateKeys(manifest.widgetTypes, 'widgetTypes'),
    ...duplicateKeys(manifest.connectors, 'connectors'),
    ...duplicateKeys(manifest.pages, 'pages'),
    ...duplicateKeys(manifest.menus, 'menus'),
    ...duplicateKeys(manifest.permissions, 'permissions'),
  );
  return issues;
}

/** Throws an InvariantError listing every issue; a bad manifest is a programming error. */
export function assertValidModuleManifest(manifest: ModuleManifest): void {
  const issues = validateModuleManifest(manifest);
  if (issues.length > 0) {
    throw new InvariantError(
      `Module manifest "${manifest.key}" is invalid: ${issues
        .map((i) => `${i.path} ${i.message}`)
        .join('; ')}`,
      { issues },
    );
  }
}

/** The permission definitions of a manifest with the module recorded as their owner. */
export function manifestPermissions(manifest: ModuleManifest): PermissionDefinition[] {
  return (manifest.permissions ?? []).map((p) => ({ ...p, owner: manifest.key }));
}
