# @tessera/demo-insights

The sample customer module (Spec 06, R6.7 and R6.8; module key `demo_insights`). It shows the second half of the platform's philosophy: a customer need that configuration alone cannot meet ships as a module, with no change to the core beyond naming it in `TESSERA_MODULES`. It is written for the demo tenant and may name its concepts; it is enabled per tenant from the Modules screen (it is not a platform module).

## Contributions

| Kind        | Key             | What                                                                                                                                    |
| ----------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Widget type | `variance_card` | One metric over the page's period against the previous period or the same period last year: both values, absolute and percentage change |
| Page        | `variance`      | Three variance cards (`total_amount` twice, `record_count`), total amount by category, a table by counterparty; seeded as a draft       |
| Menu        | `demo_insights` | One entry, "Variance", pointing at the page; seeded as a draft                                                                          |

The module declares no permissions: the page requires the core `pages.view`.

## Entry points

| Import                       | Contents                                                                                                                                                                                                  | React |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `@tessera/demo-insights`     | `manifest` (server-safe widget type definitions), `varianceCardType`, `varianceCardOptionsSchema` and its JSON Schema, the query builders `varianceQueries` and `varianceCompanionQueries`, page and menu | No    |
| `@tessera/demo-insights/web` | Everything above, plus `manifest` with full widget type definitions (`VarianceCard` component and examples) for the generated module index (ADR 0011)                                                     | Yes   |

The API and the worker load the root entry from `TESSERA_MODULES` (ADR 0009); the web app takes `/web` through `apps/web/generated/modules.ts`. Both manifests carry the same key, so a host loads one of them.

## The variance card

- **Options** (`varianceCardOptionsSchema`): `title`, `metric` (the first metric of the query when left out), `comparison` (`previous_period`, the default, or `same_period_last_year`), `format` (overrides the metric's format for display), `currentLabel`, `previousLabel`.
- **Query**: one metric, no dimensions, no time grain. Its time range is the current period; on a page the page's date range replaces it.
- **Two queries, no SQL**: the renderer runs the widget's query for the current period and the type's companion query `previous` for the comparison period (`companionQueries` on the widget type definition, `companions` in the widget props). `previous_period` is the same number of days immediately before; `same_period_last_year` moves both ends back one calendar year (29 February becomes 28 February). Both go through the semantic query API.
- **Results**: changes are computed exactly on decimal strings; the percentage is the change over the absolute previous value. A previous value of zero shows the change without a percentage; a period without a value shows no change. A money metric split by currency gives one line per currency, matched by code. Warnings of both results show under the card, labelled by period.

## Rules

- Import packages only (`@tessera/core`, `@tessera/schemas`, `@tessera/widgets`), never `apps/` or another module. dependency-cruiser enforces it.
- Nothing reachable from `src/index.ts` may import React at runtime; `test/manifest.test.ts` checks the root files.
- The page names the demo's semantic keys (`total_amount`, `record_count`, `transaction.*`); the manifest test checks them against the demo seed.

## Tests

`test/periods.test.ts` (period arithmetic, the two queries and their compiled SQL), `test/compute.test.ts` (variance from fixture results), `test/component.test.tsx` (rendering: increase, decrease, zero and missing previous, currency split, warnings), `test/manifest.test.ts` (manifest, options schema, page and menu validation).
