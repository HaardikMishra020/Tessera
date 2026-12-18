/**
 * @tessera/demo-insights/web: the module for the web app (ADR 0011). The same manifest as the
 * root entry, with full widget type definitions (the React component and gallery examples), so
 * the generated module index can register `variance_card` with the portal and builder registry.
 */
import type { WidgetTypeDefinition } from '@tessera/widgets';
import { demoInsightsManifest, type DemoInsightsManifest } from './shared';
import { VarianceCard } from './variance-card/component';
import { varianceCardType } from './variance-card/definition';
import { varianceCardExamples } from './variance-card/examples';
import type { VarianceCardOptions } from './variance-card/options';

// Not './index': its `register` pulls the server-only runtime of @tessera/core into the browser.
export * from './shared';
export { VarianceCard } from './variance-card/component';
export { varianceCardExamples } from './variance-card/examples';

export const varianceCardWidget: WidgetTypeDefinition<VarianceCardOptions> = {
  ...varianceCardType,
  component: VarianceCard,
  examples: varianceCardExamples,
};

/** The manifest the web app registers: widget types carry their components. */
export type DemoInsightsWebManifest = Omit<DemoInsightsManifest, 'widgetTypes'> & {
  widgetTypes: readonly WidgetTypeDefinition[];
};

export const demoInsightsWebManifest: DemoInsightsWebManifest = {
  ...demoInsightsManifest,
  // Erased to the common definition type so one list can be registered, as the core types are.
  widgetTypes: [varianceCardWidget as WidgetTypeDefinition],
};

/** The generated module index takes `manifest` from each module's web entry. */
export const manifest: DemoInsightsWebManifest = demoInsightsWebManifest;
