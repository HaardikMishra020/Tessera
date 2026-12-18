/**
 * Everything of @tessera/demo-insights that both entries share: the manifest, its widget type
 * definition without React and the pure helpers. It imports no runtime code from @tessera/core, so
 * the web entry can re-export it into the browser bundle (ADR 0011); `register`, which needs the
 * core runtime, lives in the root entry only.
 */
// Type-only: the web entry re-exports this file, and @tessera/core's runtime is server-only.
import type { ModuleManifest } from '@tessera/core';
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
