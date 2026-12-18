/**
 * @tessera/platform-bi: the core BI module and the reference every other module copies.
 * It contributes the four archetypes, the six core widget types and a default Viewer page
 * through one manifest; `register` hands those contributions to the registries the host passes
 * in. The module imports packages only, never apps or other modules (docs/adr/0003).
 */
import {
  assertValidModuleManifest,
  manifestPermissions,
  type ModuleManifest,
  type PermissionRegistry,
} from '@tessera/core';
import { ARCHETYPES, pageSchema, type Archetype, type Page } from '@tessera/schemas';
import {
  CORE_WIDGET_TYPES,
  type WidgetRegistry,
  type WidgetTypeDefinition,
} from '@tessera/widgets';
import { defaultViewerPage } from './pages/viewer';

export { defaultViewerPage } from './pages/viewer';

export type PlatformBiManifest = ModuleManifest<WidgetTypeDefinition, Archetype, Page>;

export const platformBiManifest: PlatformBiManifest = {
  key: 'platform_bi',
  name: 'Platform BI',
  version: '0.1.0',
  // Platform module: enabled for every tenant, never disabled (Spec 06, R6.1).
  platform: true,
  archetypes: Object.values(ARCHETYPES),
  widgetTypes: CORE_WIDGET_TYPES,
  pages: [pageSchema.parse(defaultViewerPage)],
  // `pages.view`, which the Viewer page requires, is a core permission and is not re-registered.
  permissions: [],
};

/** The loader contract (ADR 0009): every module exports `manifest`. */
export const manifest: PlatformBiManifest = platformBiManifest;

export interface ModuleRegistries {
  widgets: WidgetRegistry;
  permissions?: PermissionRegistry | undefined;
}

/**
 * Registers the manifest's contributions. Archetypes and pages are data the configuration
 * service seeds when a tenant enables the module, so only the code contributions register here.
 */
export function register(registries: ModuleRegistries, manifest = platformBiManifest): void {
  assertValidModuleManifest(manifest);
  registries.widgets.registerAll(manifest.widgetTypes ?? []);
  registries.permissions?.registerAll(manifestPermissions(manifest));
}
