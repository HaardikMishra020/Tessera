import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  ConflictError,
  createEvent,
  ForbiddenError,
  manifestPermissions,
  type LoadedModule,
  type ModuleContributionKeys,
  type ModuleDescriptor,
  type PermissionDefinition,
  type PermissionRegistry,
  type TenantContext,
  type TenantModuleRegistry,
} from '@tessera/core';
import {
  PgAuditWriter,
  PgOutboxAppender,
  TenantModuleRepository,
  tenantScope,
  type DatabaseHandle,
  type TenantModuleRow,
} from '@tessera/db';
import { AuthService } from '../auth/auth.service';
import { ConfigService, type SeededObject } from '../config/config.service';
import { DATABASE } from '../database/database.module';
import {
  LOADED_MODULES,
  TENANT_MODULE_REGISTRY,
  tenantContributions,
} from './module-registry.module';

/** One loaded module with its state for the tenant (`GET /modules`). */
export interface ModuleView extends ModuleDescriptor {
  enabled: boolean;
  /** Platform modules are always enabled and cannot be disabled (R6.1). */
  canDisable: boolean;
  /** The tenant's row; null for a platform module or a module the tenant never enabled. */
  tenant: {
    version: string;
    enabledAt: string | null;
    enabledBy: string | null;
    disabledAt: string | null;
    disabledBy: string | null;
    seededAt: string | null;
  } | null;
}

/** The result of an enable: the module and what the first enable seeded as drafts (R6.3). */
export interface ModuleEnableResult {
  module: ModuleView;
  /** Empty when the module was already enabled or had been enabled before. */
  seeded: SeededObject[];
}

/**
 * What every signed-in user of the tenant may know about its modules: which are enabled and which
 * contribution keys belong only to disabled modules (`GET /modules/enabled`). The builder palette
 * and the portal hide those keys (T6.2).
 */
export interface EnabledModulesView {
  modules: { key: string; name: string; version: string; platform: boolean }[];
  hidden: ModuleContributionKeys;
}

function tenantView(row: TenantModuleRow | undefined): ModuleView['tenant'] {
  if (!row) return null;
  return {
    version: row.version,
    enabledAt: row.enabledAt?.toISOString() ?? null,
    enabledBy: row.enabledBy,
    disabledAt: row.disabledAt?.toISOString() ?? null,
    disabledBy: row.disabledBy,
    seededAt: row.seededAt?.toISOString() ?? null,
  };
}

/**
 * Modules per tenant (Spec 06, R6.1 to R6.5). Enabling a customer module records it in
 * `tenant_modules` and, the first time, seeds its pages and menus as drafts through the
 * configuration service; disabling hides its contributions and keeps everything. Both need
 * `modules.manage`, are never done by AI (ADR 0006), and write an audit row and an outbox event in
 * the same transaction as the change.
 */
@Injectable()
export class ModulesService implements OnModuleInit {
  private readonly permissions: PermissionRegistry;

  constructor(
    @Inject(DATABASE) private readonly database: DatabaseHandle,
    @Inject(AuthService) auth: AuthService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(TENANT_MODULE_REGISTRY) private readonly registry: TenantModuleRegistry,
    @Inject(LOADED_MODULES) private readonly loaded: LoadedModule[],
  ) {
    this.permissions = auth.registry;
  }

  /** Modules register the permissions they check at startup (docs/ARCHITECTURE.md, "Roles and permissions"). */
  onModuleInit(): void {
    for (const { manifest } of this.loaded)
      this.permissions.registerAll(manifestPermissions(manifest));
  }

  async list(ctx: TenantContext): Promise<ModuleView[]> {
    this.permissions.require(ctx, 'modules.manage');
    const rows = await tenantScope(this.database.db, ctx, (tx) =>
      new TenantModuleRepository(tx, ctx.tenantId).list(),
    );
    return this.registry.list().map((module) => this.view(module.key, rows));
  }

  async enabled(ctx: TenantContext): Promise<EnabledModulesView> {
    this.permissions.require(ctx, 'pages.view');
    const contributions = await tenantScope(this.database.db, ctx, (tx) =>
      tenantContributions(tx, ctx.tenantId, this.registry),
    );
    return {
      modules: this.registry
        .list()
        .filter((m) => contributions.isModuleEnabled(m.key))
        .map(({ key, name, version, platform }) => ({ key, name, version, platform })),
      hidden: contributions.hidden(),
    };
  }

  /**
   * The registered permissions the tenant may assign to roles: core permissions and those of its
   * enabled modules (R6.2). For the roles screen (`GET /permissions`, T5.1); the caller checks its
   * own permission first.
   */
  async permissionsForTenant(ctx: TenantContext): Promise<PermissionDefinition[]> {
    const contributions = await tenantScope(this.database.db, ctx, (tx) =>
      tenantContributions(tx, ctx.tenantId, this.registry),
    );
    return contributions.permissions(this.permissions.list());
  }

  async enable(ctx: TenantContext, moduleKey: string): Promise<ModuleEnableResult> {
    this.authorise(ctx);
    const manifest = this.registry.manifest(moduleKey);
    if (manifest.platform === true)
      throw new ConflictError(`Module ${moduleKey} is a platform module and always enabled`, {
        module: moduleKey,
      });
    return tenantScope(this.database.db, ctx, async (tx) => {
      const repo = new TenantModuleRepository(tx, ctx.tenantId);
      const before = await repo.byKeyForUpdate(moduleKey);
      if (before?.enabled) return { module: this.view(moduleKey, [before]), seeded: [] };
      const row = await repo.enable({ moduleKey, version: manifest.version, actorId: ctx.actorId });
      // Only the first enable seeds; re-enabling restores what the tenant kept (R6.3, R6.4).
      let seeded: SeededObject[] = [];
      if (!before?.seededAt) {
        seeded = await this.config.seedModuleDrafts(tx, ctx, manifest);
        await repo.markSeeded(moduleKey);
      }
      await new PgAuditWriter(tx).write(ctx, {
        action: 'modules.enable',
        targetType: 'module',
        targetId: moduleKey,
        before: before ? { enabled: before.enabled, version: before.version } : null,
        after: {
          enabled: true,
          version: row.version,
          seeded: seeded.map(({ kind, key, outcome }) => ({ kind, key, outcome })),
        },
      });
      await new PgOutboxAppender(tx).append(
        createEvent(ctx, 'modules.enabled', {
          moduleKey,
          version: row.version,
          seeded: seeded.filter((s) => s.outcome === 'seeded').map((s) => s.objectId),
        }),
      );
      const after = await repo.byKeyForUpdate(moduleKey);
      return { module: this.view(moduleKey, after ? [after] : [row]), seeded };
    });
  }

  async disable(ctx: TenantContext, moduleKey: string): Promise<ModuleView> {
    this.authorise(ctx);
    const manifest = this.registry.manifest(moduleKey);
    if (manifest.platform === true)
      throw new ConflictError(`Module ${moduleKey} is a platform module and cannot be disabled`, {
        module: moduleKey,
      });
    return tenantScope(this.database.db, ctx, async (tx) => {
      const repo = new TenantModuleRepository(tx, ctx.tenantId);
      const before = await repo.byKeyForUpdate(moduleKey);
      if (!before?.enabled) return this.view(moduleKey, before ? [before] : []);
      const row = await repo.disable(moduleKey, ctx.actorId);
      await new PgAuditWriter(tx).write(ctx, {
        action: 'modules.disable',
        targetType: 'module',
        targetId: moduleKey,
        before: { enabled: true, version: before.version },
        after: { enabled: false, version: before.version },
      });
      await new PgOutboxAppender(tx).append(
        createEvent(ctx, 'modules.disabled', { moduleKey, version: before.version }),
      );
      return this.view(moduleKey, row ? [row] : []);
    });
  }

  /** `modules.manage`, and never an AI actor whatever permissions it carries (R6.5, ADR 0006). */
  private authorise(ctx: TenantContext): void {
    if (ctx.actorType === 'ai')
      throw new ForbiddenError('Modules are never enabled or disabled by AI', {
        permission: 'modules.manage',
        tenantId: ctx.tenantId,
      });
    this.permissions.require(ctx, 'modules.manage');
  }

  private view(moduleKey: string, rows: readonly TenantModuleRow[]): ModuleView {
    const module = this.registry.describe(moduleKey);
    const row = rows.find((r) => r.moduleKey === moduleKey);
    return {
      ...module,
      enabled: module.platform || row?.enabled === true,
      canDisable: !module.platform,
      tenant: module.platform ? null : tenantView(row),
    };
  }
}
