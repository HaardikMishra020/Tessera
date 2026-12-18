import { InvariantError, NotFoundError } from './errors';
import type { ModuleContribution, ModuleManifest } from './module-manifest';
import type { PermissionDefinition } from './permissions';

/**
 * Modules per tenant (Spec 06, R6.1 to R6.4; docs/ARCHITECTURE.md, "Enabling per tenant"). Every
 * module named in `TESSERA_MODULES` is loaded by the host; a tenant may use only the contributions
 * of its enabled modules. Platform modules (`platform: true` in the manifest) are enabled for every
 * tenant and cannot be disabled. The registry holds no tenant state: the host reads the tenant's
 * `tenant_modules` rows and asks `forTenant` which contributions that tenant may use.
 */

/** The contribution kinds a module can offer a tenant, by key. */
export const CONTRIBUTION_KINDS = [
  'widgetTypes',
  'archetypes',
  'pages',
  'menus',
  'connectors',
  'permissions',
] as const;
export type ContributionKind = (typeof CONTRIBUTION_KINDS)[number];

export type ModuleContributionKeys = Record<ContributionKind, string[]>;

/** One loaded module as the API lists it. */
export interface ModuleDescriptor {
  key: string;
  name: string;
  version: string;
  description: string | null;
  platform: boolean;
  contributes: ModuleContributionKeys;
}

/** What the host knows about one module for one tenant: its `tenant_modules` row, if any. */
export interface TenantModuleState {
  moduleKey: string;
  enabled: boolean;
}

function emptyContributionKeys(): ModuleContributionKeys {
  return { widgetTypes: [], archetypes: [], pages: [], menus: [], connectors: [], permissions: [] };
}

function keysOf(items: readonly ModuleContribution[] | undefined): string[] {
  return (items ?? []).map((item) => item.key);
}

function describe(manifest: ModuleManifest): ModuleDescriptor {
  return {
    key: manifest.key,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description ?? null,
    platform: manifest.platform === true,
    contributes: {
      widgetTypes: keysOf(manifest.widgetTypes),
      archetypes: keysOf(manifest.archetypes),
      pages: keysOf(manifest.pages),
      menus: keysOf(manifest.menus),
      connectors: keysOf(manifest.connectors),
      permissions: keysOf(manifest.permissions),
    },
  };
}

/**
 * The contributions one tenant may use. A key that no loaded module contributes belongs to the
 * core (core permissions, a connector a test registers directly) and is always allowed. A key that
 * modules contribute is allowed when at least one of those modules is enabled for the tenant.
 */
export class TenantContributions {
  constructor(
    private readonly owners: ReadonlyMap<ContributionKind, ReadonlyMap<string, readonly string[]>>,
    /** Every enabled module key, platform modules included. */
    readonly enabledModules: ReadonlySet<string>,
  ) {}

  isModuleEnabled(moduleKey: string): boolean {
    return this.enabledModules.has(moduleKey);
  }

  /**
   * Whether a tenant object seeded by a module (`config_objects.module_key`) is served. An object
   * with no module is the tenant's own and always is.
   */
  servesObjectOf(moduleKey: string | null): boolean {
    return moduleKey === null || this.enabledModules.has(moduleKey);
  }

  allows(kind: ContributionKind, key: string): boolean {
    const owners = this.owners.get(kind)?.get(key);
    if (!owners || owners.length === 0) return true;
    return owners.some((owner) => this.enabledModules.has(owner));
  }

  allowsWidgetType(key: string): boolean {
    return this.allows('widgetTypes', key);
  }

  allowsConnector(key: string): boolean {
    return this.allows('connectors', key);
  }

  allowsArchetype(key: string): boolean {
    return this.allows('archetypes', key);
  }

  allowsPermission(key: string): boolean {
    return this.allows('permissions', key);
  }

  /** The permission definitions of a registry listing this tenant may assign to roles (R6.2). */
  permissions(definitions: readonly PermissionDefinition[]): PermissionDefinition[] {
    return definitions.filter((d) => this.allowsPermission(d.key));
  }

  /**
   * The contribution keys this tenant may not use: those only disabled modules contribute. A web
   * client holding every widget type (core registry plus the generated module index) hides these.
   */
  hidden(): ModuleContributionKeys {
    const hidden = emptyContributionKeys();
    for (const kind of CONTRIBUTION_KINDS) {
      for (const key of this.owners.get(kind)?.keys() ?? []) {
        if (!this.allows(kind, key)) hidden[kind].push(key);
      }
    }
    return hidden;
  }

  /** Filter any list of contributions by key, for example the widget types of a registry. */
  filter<T extends ModuleContribution>(kind: ContributionKind, items: readonly T[]): T[] {
    return items.filter((item) => this.allows(kind, item.key));
  }
}

export class TenantModuleRegistry {
  private readonly manifests = new Map<string, ModuleManifest>();
  private readonly owners = new Map<ContributionKind, Map<string, string[]>>();

  constructor(manifests: readonly ModuleManifest[]) {
    for (const manifest of manifests) {
      if (this.manifests.has(manifest.key))
        throw new InvariantError(`Module key "${manifest.key}" is loaded twice`);
      this.manifests.set(manifest.key, manifest);
      const { contributes } = describe(manifest);
      for (const kind of CONTRIBUTION_KINDS) {
        const byKey = this.owners.get(kind) ?? new Map<string, string[]>();
        for (const key of contributes[kind])
          byKey.set(key, [...(byKey.get(key) ?? []), manifest.key]);
        this.owners.set(kind, byKey);
      }
    }
  }

  /** Every loaded module, in load order. */
  list(): ModuleDescriptor[] {
    return [...this.manifests.values()].map(describe);
  }

  has(moduleKey: string): boolean {
    return this.manifests.has(moduleKey);
  }

  /** The manifest of a loaded module; NotFoundError for a key no host module provides. */
  manifest(moduleKey: string): ModuleManifest {
    const manifest = this.manifests.get(moduleKey);
    if (!manifest) throw new NotFoundError('Module', moduleKey);
    return manifest;
  }

  describe(moduleKey: string): ModuleDescriptor {
    return describe(this.manifest(moduleKey));
  }

  isPlatform(moduleKey: string): boolean {
    return this.manifests.get(moduleKey)?.platform === true;
  }

  /**
   * The modules enabled for a tenant: every platform module plus each loaded module whose row says
   * enabled. Rows for modules the host no longer loads are ignored.
   */
  enabledKeys(states: Iterable<TenantModuleState>): Set<string> {
    const enabled = new Set<string>();
    for (const manifest of this.manifests.values()) {
      if (manifest.platform === true) enabled.add(manifest.key);
    }
    for (const state of states) {
      if (state.enabled && this.manifests.has(state.moduleKey)) enabled.add(state.moduleKey);
    }
    return enabled;
  }

  /** The contributions a tenant with these `tenant_modules` rows may use (R6.2). */
  forTenant(states: Iterable<TenantModuleState>): TenantContributions {
    return new TenantContributions(this.owners, this.enabledKeys(states));
  }
}
