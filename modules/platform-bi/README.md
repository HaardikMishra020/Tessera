# @tessera/platform-bi

The core BI module and the reference implementation every other module copies (docs/adr/0003). It contributes, through one `ModuleManifest` from `@tessera/core`:

- the four archetypes from `@tessera/schemas` (`ARCHETYPES`);
- the six core widget types from `@tessera/widgets` (`CORE_WIDGET_TYPES`);
- the default Viewer page `overview` (`src/pages/viewer.ts`), validated by `pageSchema`, requiring the core permission `pages.view`.

`register({ widgets, permissions? })` validates the manifest and registers the widget types and any module permissions. Archetypes and pages are data: the configuration service seeds them as drafts when a tenant enables the module, and a tenant admin edits the page's placeholder metric and dimension keys (`primary_metric`, `record_count`, `transaction.category`, `transaction.counterparty`) before publishing. Nothing goes live without that publish step.

## Rules

- Import packages only (`@tessera/core`, `@tessera/schemas`, `@tessera/widgets`), never `apps/` or another module. dependency-cruiser enforces it.
- Do not re-register core permissions; declare only permissions this module introduces.
- Widget examples and page documents use generic words (activity, party, item, category, region).

## Adding a contribution

Put the data or definition in `src/`, add it to `platformBiManifest`, and extend `test/manifest.test.ts` so the manifest still validates and registers into fresh registries without error.
