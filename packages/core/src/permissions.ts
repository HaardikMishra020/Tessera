import { ForbiddenError, InvariantError } from './errors';
import type { TenantContext } from './tenant-context';

/** `area.action`, lower case, underscores allowed: pages.view, entity_types.manage. */
const PERMISSION_KEY = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

export interface PermissionDefinition {
  key: string;
  description: string;
  /** Who registered it: 'core' or a module key. */
  owner: string;
}

/**
 * Every permission the platform checks is registered here at startup by core and by modules.
 * Checking an unregistered key is a programming error, which keeps typos from becoming silent
 * allow-everything or deny-everything bugs.
 */
export class PermissionRegistry {
  private readonly definitions = new Map<string, PermissionDefinition>();

  register(definition: PermissionDefinition): void {
    if (!PERMISSION_KEY.test(definition.key)) {
      throw new InvariantError(`Permission key "${definition.key}" must look like area.action`);
    }
    const existing = this.definitions.get(definition.key);
    if (existing && existing.owner !== definition.owner) {
      throw new InvariantError(
        `Permission "${definition.key}" is already registered by ${existing.owner}`,
      );
    }
    this.definitions.set(definition.key, definition);
  }

  registerAll(definitions: readonly PermissionDefinition[]): void {
    for (const d of definitions) this.register(d);
  }

  isRegistered(key: string): boolean {
    return this.definitions.has(key);
  }

  list(): PermissionDefinition[] {
    return [...this.definitions.values()].sort((a, b) => a.key.localeCompare(b.key));
  }

  /** Throws ForbiddenError when the context lacks the permission; InvariantError when the key is unknown. */
  require(ctx: TenantContext, key: string): void {
    if (!this.definitions.has(key))
      throw new InvariantError(`Permission "${key}" is not registered`);
    if (!ctx.permissions.has(key)) {
      throw new ForbiddenError(`Missing permission ${key}`, {
        permission: key,
        tenantId: ctx.tenantId,
      });
    }
  }

  has(ctx: TenantContext, key: string): boolean {
    if (!this.definitions.has(key))
      throw new InvariantError(`Permission "${key}" is not registered`);
    return ctx.permissions.has(key);
  }
}

export const CORE_PERMISSIONS: readonly PermissionDefinition[] = [
  { key: 'pages.view', description: 'Open published pages the menu shows', owner: 'core' },
  { key: 'pages.preview', description: 'View draft versions of pages', owner: 'core' },
  {
    key: 'pages.edit',
    description: 'Create and edit draft pages, menus and filter sets',
    owner: 'core',
  },
  {
    key: 'pages.publish',
    description: 'Publish or roll back configuration objects',
    owner: 'core',
  },
  {
    key: 'entity_types.manage',
    description: 'Create and edit entity types and fields',
    owner: 'core',
  },
  {
    key: 'semantic.manage',
    description: 'Define metrics, dimensions and relations',
    owner: 'core',
  },
  { key: 'semantic.query', description: 'Run semantic queries', owner: 'core' },
  { key: 'records.upload', description: 'Upload files into an entity type', owner: 'core' },
  { key: 'records.export', description: 'Export query results', owner: 'core' },
  {
    key: 'records.review',
    description: 'Approve, correct or reject candidate records held for review',
    owner: 'core',
  },
  {
    key: 'sources.manage',
    description: 'Configure data sources, parsers and schedules',
    owner: 'core',
  },
  { key: 'users.manage', description: 'Invite users and assign roles', owner: 'core' },
  { key: 'roles.manage', description: 'Create roles and set their permissions', owner: 'core' },
  { key: 'audit.view', description: 'Read the tenant audit log', owner: 'core' },
  {
    key: 'modules.manage',
    description: 'Enable and disable modules for the tenant',
    owner: 'core',
  },
  {
    key: 'ai.generate',
    description: 'Ask the assistant to propose configuration for review',
    owner: 'core',
  },
  {
    key: 'ai.approve',
    description: "Review, edit, approve or reject the assistant's proposals",
    owner: 'core',
  },
];

/** Seeded system roles (Spec 01, R1.12). Tenant Admin receives every registered permission at seed time. */
export const SYSTEM_ROLE_PERMISSIONS: Readonly<Record<'Viewer' | 'Editor', readonly string[]>> = {
  Viewer: ['pages.view', 'semantic.query'],
  Editor: [
    'pages.view',
    'pages.preview',
    'pages.edit',
    'semantic.query',
    'semantic.manage',
    'records.upload',
    'records.export',
    'records.review',
  ],
};

export function createCoreRegistry(): PermissionRegistry {
  const registry = new PermissionRegistry();
  registry.registerAll(CORE_PERMISSIONS);
  return registry;
}
