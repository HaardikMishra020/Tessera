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
  type ModuleManifest,
  type PermissionRegistry,
} from '@tessera/core';
import { menuSchema, pageSchema, type Menu, type Page } from '@tessera/schemas';
import { varianceCardType, type ServerWidgetTypeDefinition } from './variance-card/definition';
import { insightsMenu, variancePage } from './pages/variance';

export {
  varianceCardType,
  varianceCardQuerySpec,
  VARIANCE_CARD_KEY,
  type ServerWidgetTypeDefinition,
} from './variance-card/definition';
export {
  COMPARISONS,
  varianceCardOptionsJsonSchema,
  varianceCardOptionsSchema,
  type Comparison,
  type VarianceCardOptions,
  type VarianceCardOptionsInput,
} from './variance-card/options';
export {
  COMPARISON_QUERY,
  comparisonPeriod,
  describePeriod,
  varianceCompanionQueries,
  varianceQueries,
  type PeriodRange,
  type VarianceQueries,
} from './variance-card/periods';
export {
  computeVariance,
  subtractDecimals,
  varianceWarnings,
  type Variance,
  type VarianceDirection,
  type VarianceLine,
  type VarianceNote,
} from './variance-card/compute';
export { insightsMenu, variancePage } from './pages/variance';

export const DEMO_INSIGHTS_KEY = 'demo_insights';

/** The manifest with server-safe widget type definitions (no components). */
export type DemoInsightsManifest = ModuleManifest<
  // Erased to the common definition so hosts can list it beside other modules' widget types.
  ServerWidgetTypeDefinition<unknown>,
  { key: string },
  Page,
  { key: string },
  Menu
>;

export const demoInsightsManifest: DemoInsightsManifest = {
  key: DEMO_INSIGHTS_KEY,
  name: 'Demo insights',
  version: '0.1.0',
  widgetTypes: [varianceCardType as ServerWidgetTypeDefinition<unknown>],
  pages: [pageSchema.parse(variancePage)],
  menus: [menuSchema.parse(insightsMenu)],
  // The page requires the core permission `pages.view`; the module adds none of its own.
  permissions: [],
};

/** The loader contract (ADR 0009): every module exports `manifest`. */
export const manifest: DemoInsightsManifest = demoInsightsManifest;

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
