# @tessera/schemas

Zod schemas for every configuration object. This is the only place configuration is validated (CLAUDE.md hard rule); the API, the admin console, the AI gateway and the module loader all call these.

| Schema                                                                                    | Validates                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `fieldSchema`, `semanticFieldTypeSchema`                                                  | A field of an entity type and the platform type catalogue                                                                                                                                        |
| `entityTypeSchema`, `archetypeSchema`                                                     | Tenant entity types; the four templates in `ARCHETYPES` (party, item, transaction, document)                                                                                                     |
| `mappingParserSchema`, `transformSchema`                                                  | The declarative CSV mapping parser definition and its transform steps                                                                                                                            |
| `metricSchema`, `dimensionSchema`, `relationSchema`                                       | Semantic layer definitions                                                                                                                                                                       |
| `semanticQuerySchema`, `filterSchema`                                                     | The request every widget sends                                                                                                                                                                   |
| `pageSchema`, `widgetSchema`, `menuSchema`, `filterSetSchema`, `configObjectSchema`       | Configuration objects with draft and published versions                                                                                                                                          |
| `scheduleSchema`, `sourceHealthSchema`, `dataSourceInputSchema`, `dataSourceUpdateSchema` | A data source's refresh schedule (manual, interval, cron with IANA time zone), health and the create and update bodies (Spec 02); `config` is validated by the connector's own schema in the API |
| `fxRatesSchema`, `fxRateSchema`, `tenantSettingsSchema`                                   | A rate table (configuration kind `fx_rates`: base currency, per-currency rates with a valid-from date) and the tenant's settings with its reporting currency (Spec 02, R2.22)                    |

`SCHEMA_REGISTRY` lists them by name. `pnpm --filter @tessera/schemas json` regenerates the JSON Schema copies in `json/` (used by generated admin forms); `json:check` fails when they are stale and runs as part of `pnpm lint`.

Cross-object references (a metric's entity type, a dimension's field) are checked against the tenant's stored definitions by the services that persist them, not here: a schema validates one document.
