/**
 * @tessera/demo-insights: the sample customer module (Spec 06, R6.7 and R6.8). It contributes the
 * widget type `variance_card` and the page `variance` with its menu, and is enabled per tenant
 * (it is not a platform module). This root entry is server-safe: the API and the worker load it
 * from `TESSERA_MODULES` (ADR 0009) and it never imports React. The web app takes the same
 * manifest with the widget's component from `@tessera/demo-insights/web` through the generated
 * module index (ADR 0011). The module imports packages only, never apps or other modules.
 */
import {
  assertValidModuleManifest,
  manifestPermissions,
  type PermissionRegistry,
} from '@tessera/core';
import { demoInsightsManifest } from './shared';

export * from './shared';

export interface ModuleRegistries {
  permissions?: PermissionRegistry | undefined;
}

/**
 * Validates the manifest and registers its permissions (none today). Widget types reach the API
 * validator and the web registry through the hosts (ADR 0009 and 0011); pages and menus are data
 * the configuration service seeds as drafts when a tenant enables the module (Spec 06, R6.3).
 */
export function register(registries: ModuleRegistries, manifest = demoInsightsManifest): void {
  assertValidModuleManifest(manifest);
  registries.permissions?.registerAll(manifestPermissions(manifest));
}
