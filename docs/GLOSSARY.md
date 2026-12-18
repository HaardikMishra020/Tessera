# Tessera glossary

One name per concept. Use these names in code, configuration, documents and UI. If a concept needs a new name, add it here in the same pull request.

| Term                   | Meaning                                                                                          | Not called                                            |
| ---------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| Tenant                 | One customer organisation with its own subdomain, users, configuration and data                  | Customer account, client, workspace                   |
| Platform administrator | An internal Tessera operator with no tenant membership who configures tenants                    | Super admin, root                                     |
| Tenant administrator   | A tenant user with the Tenant Admin role                                                         | Owner, account admin                                  |
| Module                 | A package in `modules/` with a manifest declaring what it contributes; enabled per tenant        | Plug-in, extension, app                               |
| Core                   | `packages/` and `apps/`: code shared by every tenant that knows no business concepts             | Platform engine, framework                            |
| Connector              | A package that fetches raw records from one kind of source                                       | Integration, adapter, source type                     |
| Data source            | A saved instance of a connector for one tenant, with credentials, streams and a schedule         | Connection, integration instance                      |
| Stream                 | One fetchable unit inside a data source: a sheet tab, a table, an endpoint, a folder             | Feed, channel                                         |
| Connector run          | One execution of a data source fetch, with counts, timings and a checkpoint                      | Sync, job (reserved for queue jobs), import           |
| Checkpoint             | The connector-specific position a run resumes from                                               | Cursor (reserved for API pagination), watermark       |
| Raw record             | An immutable fetched item with payload or file key, content hash and lineage fields              | Source row, staging record                            |
| Parser                 | A mapping, AI extraction definition or code parser that turns raw records into candidate records | Transformer, mapper, extractor                        |
| Candidate record       | A parser's output before validation and deduplication                                            | Draft record                                          |
| Typed record           | A validated, normalised record stored against an entity type                                     | Entity, row, document                                 |
| Review item            | A candidate record an AI parser held back, waiting for a reviewer to approve, correct or reject  | Exception, flagged record, task                       |
| Entity type            | A tenant-defined kind of record with typed fields, a natural key and a time field                | Table, schema, object type, model                     |
| Field                  | A named, typed attribute of an entity type                                                       | Column, property, attribute                           |
| Semantic field type    | A platform-defined field type with its own validation, normalisation and supported aggregations  | Data type                                             |
| Archetype              | One of four optional starting shapes for an entity type: Party, Item, Transaction, Document      | Base entity, template, standard object                |
| Natural key            | The fields whose values identify one real-world thing for deduplication                          | Primary key (reserved for database ids), business key |
| Lineage                | The raw record ids and parser version a typed record came from                                   | Provenance, trace                                     |
| Relation               | A reference from a field of one entity type to another entity type                               | Join, foreign key, link                               |
| Dimension              | A field or expression that records can be grouped and filtered by                                | Attribute, breakdown                                  |
| Measure                | A numeric field that can be aggregated                                                           | Fact, value                                           |
| Metric                 | A named aggregation of a measure with optional filters, or a formula over metrics                | KPI (reserved for the widget), calculation            |
| Time dimension         | The field that governs date ranges and grain for an entity type                                  | Date field, event time                                |
| Semantic query         | A request for metrics by dimensions with filters, time range, grain and ordering                 | Query (ambiguous), report query                       |
| Dialect                | The store-specific SQL generation behind the query compiler                                      | Driver, adapter                                       |
| Page                   | A configured layout of widgets with filters and a permission; dashboards and reports are pages   | Screen, view, dashboard (as a type)                   |
| Widget                 | A configured instance of a widget type bound to a semantic query                                 | Component, tile, card                                 |
| Widget type            | A registered React component with an options schema                                              | Visualisation, chart type                             |
| Menu                   | The tenant's navigation tree of items pointing at pages                                          | Sidebar, navigation                                   |
| Configuration object   | Any versioned configuration row: page, menu, dashboard, report, filter set                       | Config, setting                                       |
| Draft and published    | The two states of a configuration object; customers see only published                           | Live, staged                                          |
| Permission             | A namespaced string such as `pages.view` checked by core and modules                             | Scope, capability, right                              |
| Role                   | A tenant-scoped named set of permissions                                                         | Group, profile                                        |
| Schedule               | A data source's freshness setting: interval, cron, event-only or paused                          | Frequency, sync interval                              |
| Review queue           | Low-confidence AI-extracted records and AI-generated configuration awaiting a person             | Approval inbox, moderation                            |
| Gate                   | The working result a person must see before an increment counts as done                          | Milestone, acceptance                                 |
| Increment              | One of the six build phases in `docs/ARCHITECTURE.md`                                            | Sprint, phase, milestone                              |
