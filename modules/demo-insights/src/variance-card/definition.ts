/**
 * The server-safe half of the `variance_card` widget type: everything the API needs to validate a
 * page widget and everything a builder needs to offer it, without the React component. The web
 * entry (`@tessera/demo-insights/web`) adds the component and the examples.
 */
// Type-only imports: erased at runtime, so the root entry never loads React.
import type { WidgetTypeDefinition } from '@tessera/widgets';
import type { QuerySpec } from '@tessera/widgets/schemas';
import {
  varianceCardOptionsJsonSchema,
  varianceCardOptionsSchema,
  type VarianceCardOptions,
} from './options';
import { varianceCompanionQueries } from './periods';

/** A widget type definition without its component and examples, plus its options JSON Schema. */
export type ServerWidgetTypeDefinition<TOptions> = Omit<
  WidgetTypeDefinition<TOptions>,
  'component' | 'examples'
> & {
  /** `optionsSchema` as JSON Schema, for the builder's generic options form. */
  optionsJsonSchema: Record<string, unknown>;
};

export const VARIANCE_CARD_KEY = 'variance_card';

/**
 * One metric, no dimensions, totals only: the time range is the period being compared, and a
 * grain would turn the two totals into series (the card refuses a query with one).
 */
export const varianceCardQuerySpec: QuerySpec = {
  query: 'required',
  metrics: 'one',
  dimensions: 'none',
  time: 'optional',
};

export const varianceCardType: ServerWidgetTypeDefinition<VarianceCardOptions> = {
  key: VARIANCE_CARD_KEY,
  name: 'Variance card',
  description:
    "One metric over the page's period against the previous period or the same period last year, with the absolute and percentage change.",
  optionsSchema: varianceCardOptionsSchema,
  optionsJsonSchema: varianceCardOptionsJsonSchema,
  querySpec: varianceCardQuerySpec,
  defaultSize: { w: 4, h: 3 },
  companionQueries: varianceCompanionQueries,
};
