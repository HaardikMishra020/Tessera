import { Global, Module } from '@nestjs/common';
import {
  loadModules,
  moduleNamesFromEnv,
  TenantModuleRegistry,
  type LoadedModule,
  type TenantContributions,
} from '@tessera/core';
import { TenantModuleRepository, type TenantTransaction } from '@tessera/db';

/** The modules this process loaded from `TESSERA_MODULES` (ADR 0009). Tests override it with fixtures. */
export const LOADED_MODULES = Symbol('LOADED_MODULES');
/** The `TenantModuleRegistry` over the loaded manifests (Spec 06, R6.1, R6.2). */
export const TENANT_MODULE_REGISTRY = Symbol('TENANT_MODULE_REGISTRY');

/** Loads the modules named in `TESSERA_MODULES`; an empty list loads nothing. */
export async function loadModulesFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Promise<LoadedModule[]> {
  // The importer lives in the host so package names resolve from the host's dependencies (ADR 0009).
  return loadModules(moduleNamesFromEnv(env['TESSERA_MODULES']), (name) => import(name));
}

/**
 * The contributions the scoped tenant may use, read inside the caller's tenant transaction. Every
 * place that lists or serves a module contribution asks this first (R6.2, R6.4).
 */
export async function tenantContributions(
  tx: TenantTransaction,
  tenantId: string,
  registry: TenantModuleRegistry,
): Promise<TenantContributions> {
  return registry.forTenant(await new TenantModuleRepository(tx, tenantId).list());
}

/**
 * Global, so the configuration and sources services can filter by enabled modules without
 * importing the modules feature module (which itself depends on the configuration service).
 */
@Global()
@Module({
  providers: [
    { provide: LOADED_MODULES, useFactory: (): Promise<LoadedModule[]> => loadModulesFromEnv() },
    {
      provide: TENANT_MODULE_REGISTRY,
      inject: [LOADED_MODULES],
      useFactory: (loaded: LoadedModule[]): TenantModuleRegistry =>
        new TenantModuleRegistry(loaded.map((m) => m.manifest)),
    },
  ],
  exports: [LOADED_MODULES, TENANT_MODULE_REGISTRY],
})
export class ModuleRegistryModule {}
