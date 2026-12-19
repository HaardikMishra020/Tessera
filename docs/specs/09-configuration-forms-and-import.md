# Spec 09: Configuration forms and JSON import

Status: Approved
Owner: Product owner
Approved on: 2026-12-19
Architecture sections: admin console, configuration schemas, semantic layer, configuration objects, audit

## 1. Goal

Six kinds of configuration can only be written as raw JSON in the admin console today: entity types, dimensions, metrics, menus, filter sets and FX rate tables. Each save also creates or changes exactly one object.

When this spec is done:

- **Forms are the default.** Each of those six kinds has a form with text boxes, dropdowns and pickers that know the tenant's data, such as its entity types, their fields, its dimensions, metrics and pages.
- **JSON stays available.** It's a second tab that edits the same document, so a person can switch between the two at any time.
- **Many objects at once.** A person can paste a JSON array of objects of one kind, or a bundle of several kinds, and create them all in one step. Either every object is created or none is, and the problems are listed item by item.

Tenant administrators benefit most: they can set up a new domain (the civil engineering walkthrough, for example) without learning the JSON shapes, and copy a whole setup from one tenant to another in one paste.

The forms add no second set of rules. Every document is still validated by the one Zod schema of its kind (constitution, configuration principle), on the server, on every save.

## 2. Gate

On a fresh demo seed, the demo tenant's administrator:

1. **Entity type by form.** Opens Entity types → New and builds a type with no JSON:
   - text key `ref`;
   - date `inspected_on`;
   - category `status` with the values `pass`, `fail`;
   - money `cost` in GBP;
   - a reference `site` to the existing `party` type.

   Picks `ref` as natural key and `inspected_on` as time field, and saves. Switches to the JSON tab and sees the same document.

2. **Dimension and metric by form.** Creates a dimension on `status`, picking the entity type and field from dropdowns. Then creates an aggregate metric: picks the entity type, `sum`, then `cost`, from a field list that offers only numeric fields for `sum`, with a filter on the new dimension. Then creates a formula metric from a metric picker.
3. **Validation in the form.** Saves a metric with a missing field and sees the message beside the field input, not only at the top.
4. **Bulk paste.** Opens Import, pastes a JSON array of three dimensions where the second names an unknown field, and presses Check. Sees "item 2" with the field error, and nothing created. Fixes it, checks again, sees "3 to create", and creates them.
5. **Bundle.** Pastes the civil engineering bundle (`docs/examples/civil-engineering/config/bundle.json`):
   - one entity type;
   - seven dimensions;
   - seven metrics;
   - one page;
   - one menu.

   Presses Check, then Create. Sees 17 objects created in dependency order, with the page and menu saved as drafts. The audit log shows one row per object plus one import row.

6. **Conflicts.** Pastes the same bundle again and sees every object listed as "already exists". With "Replace existing" ticked, the import updates them instead.

Evidence: `pnpm gate:09` passes and writes screenshots of steps 1, 4 and 5 to `docs/specs/evidence/09/`.

## 3. Scope

In scope:

- A form and a JSON tab over the same document for entity types (create and edit), dimensions, metrics, menus, filter sets and FX rate tables (create and edit).
- Pickers that read the tenant's entity types, fields, dimensions, metrics and pages.
- Server validation messages shown beside the form input they name.
- One import route that creates or replaces many objects of those kinds plus pages, all or nothing, with a dry run that reports every problem by item.
- An Import screen in the console, for one kind or a bundle, reached from each list screen.
- The civil engineering example as one bundle file.

Out of scope (and where it is covered instead):

- Pages keep their visual builder (Spec 04). The import accepts page documents, but there is no new page form.
- Mappings in a bundle. A mapping belongs to an upload source and has its own editor (Spec 01, R1.22). It's a later addition, once a bundle can name the source.
- Publishing in bulk. Pages, menus, filter sets and FX tables are saved as drafts; publishing stays a person's step per object (Spec 01, R1.30).
- Roles, users and data sources, which already have forms.
- Deleting objects by import.

## 4. Requirements

### 4.1 Form and JSON over one document

- R9.1 The create and edit screens of entity types, dimensions, metrics, menus, filter sets and FX rate tables shall show a Form tab and a JSON tab. The Form tab shall be the default.
- R9.2 Both tabs shall edit one document. A change in the form shall show in the JSON tab, and valid JSON typed in the JSON tab shall show in the form.
- R9.3 If the JSON tab holds text that is not valid JSON, then switching to the Form tab shall be refused with the parse message, and the text shall be kept.
- R9.4 A save from either tab shall send the same document to the same route as today. Validation stays on the server, with the schema of the kind.
- R9.5 When a save is refused with issues, each issue whose path names an input shall be shown beside that input. Every issue shall also appear in the summary above the save button.
- R9.6 Fields of a document that the form has no input for shall be kept unchanged when the form is used.

### 4.2 Entity type form

- R9.7 The form shall have:
  - key and name;
  - description;
  - an optional archetype to start from (create only), which fills the field list;
  - a list of fields.

  Each field shall have key, name, type (a dropdown of the twelve field types), required and description. A type's own inputs shall appear only for that type:
  - category: values and synonyms;
  - money: currency;
  - quantity: unit;
  - reference: a dropdown of the tenant's other entity types.

- R9.8 Fields shall be addable, removable and reorderable. Natural key shall be a multi-select over the current field keys, and time field a dropdown over the current date and timestamp fields.
- R9.9 On the edit screen, the key shall be read-only. The save shall send the version that was opened, as today.

### 4.3 Dimension and metric forms

- R9.10 The dimension form shall have key, name, an entity type dropdown and a field dropdown over that type's fields. The key shall be suggested as `<entityType>.<field>` until the person edits it.
- R9.11 The metric form shall first ask whether the metric is an aggregate or a formula.
  - **Aggregate:** an entity type dropdown; an aggregation dropdown; a field dropdown offering only the fields that aggregation accepts (the same table the semantic layer uses, `SUPPORTED_AGGREGATIONS`), hidden for `count`; filters; and the format.
  - **Formula:** a formula text box with a metric picker that inserts a metric key at the cursor, and the format.
- R9.12 A filter row shall have a dimension or metric dropdown, an operator dropdown, and a value input that fits the operator:
  - none for `is_null` and `is_not_null`;
  - a list for `in`;
  - two inputs for `between`;
  - one input otherwise.
- R9.13 The format shall be a kind dropdown (number, money, percent), with a currency input for money and a decimals input.

### 4.4 Menu, filter set and FX rate forms

- R9.14 The menu form shall have the key and a list of items. Each item shall have:
  - a label;
  - a page dropdown over the tenant's pages;
  - an optional permission;
  - an optional icon;
  - one level of child items.

  Items shall be addable, removable and reorderable.

- R9.15 The filter set form shall have key, name and filter rows of dimension (a dropdown), type, label and an optional default value.
- R9.16 The FX rate form shall have key, name and base currency, plus a table of rates (currency, valid from, rate) with rows that can be added and removed.

### 4.5 Import route

- R9.17 `POST /api/v1/config/import` shall accept a bundle `{ entityTypes?, dimensions?, metrics?, pages?, menus?, filterSets?, fxRates? }`. Each member is an array of documents of that kind. The request shall hold at most 500 documents, and at most 200 of one kind.
- R9.18 The query parameter `mode` shall be `create` (the default) or `replace`.
  - In `create` mode, a document whose key already exists shall be a conflict.
  - In `replace` mode, it shall update that object: an entity type at its current version, a definition in place, a configuration object as a new draft.
- R9.19 The query parameter `dryRun=true` shall run the whole import and roll it back, returning the same report without changing anything.
- R9.20 The route shall first check every document against its kind's schema and the key rules, and check every key for conflicts, without writing. If any document fails, it shall answer 422 with every problem, each naming the member, the item number (1-based) and the field path, and shall write nothing.
- R9.21 Otherwise, it shall write every document in one transaction, in dependency order:
  1. entity types;
  2. dimensions;
  3. aggregate metrics;
  4. formula metrics, ordered so a formula's metrics come first;
  5. filter sets;
  6. FX rate tables;
  7. pages;
  8. menus.

  Each document shall go through the same service method as a single save, with the same permission check, model checks, audit row and event.

- R9.22 If a write fails, the whole transaction shall roll back. The answer shall name the failing member, item number and key with the service's message and issues.
- R9.23 On success, it shall return per document the member, item number, key and action (`created` or `replaced`). It shall write one `config.import` audit row in the same transaction, recording counts per member and the mode.
- R9.24 Each document shall need the permission its single save needs: `entity_types.manage`, `semantic.manage` or `pages.edit`. A request holding a document the caller may not save shall be refused as a whole with 403, before anything is written.
- R9.25 Pages, menus, filter sets and FX tables shall be saved as drafts only.

### 4.6 Import screen

- R9.26 `/admin/import` shall have:
  - a kind selector (bundle or one of the seven kinds);
  - a text area;
  - a "Replace existing" checkbox;
  - Check and Create buttons.

  Each list screen (entity types, dimensions and metrics, menus, filter sets, FX tables) shall link to it with its kind preselected.

- R9.27 For one kind, the text area shall accept one document or an array of documents. For a bundle, it shall accept the bundle object. The screen shall report text that isn't valid JSON before any request.
- R9.28 Check shall send a dry run and show a table of every document (member, item, key, action or problem). Create shall be offered only after a Check of the same text and options succeeds.
- R9.29 After Create, the screen shall list the created objects with links to them.

## 5. Design

### 5.1 Packages and files

API:

- `apps/api/src/config-import/`, a new module (`config-import.module.ts`, `config-import.controller.ts`, `config-import.service.ts`) imported by `AppModule`. It depends on `EntityTypesService`, `SemanticService` and `ConfigService` and calls their `*In(tx, …)` methods.
- `apps/api/src/config/config.service.ts`: `saveDraftIn` gains a form for a person's context (`generationId: null`). The AI-actor check applies only when a generation id is given.
- `apps/api/src/semantic/semantic.service.ts` and `apps/api/src/entity-types/entity-types.service.ts`: no behaviour change. Replace mode reads the current entity type version through the existing repository.
- `packages/schemas/src/config-import.ts`: `configImportSchema` (the bundle; documents are `unknown`, so the per-kind schema reports its own issues with their paths) and the report types, exported from the package index and added to the generated JSON Schemas.

Web:

- `apps/web/components/admin/forms/document-editor.tsx`: the Form and JSON tabs over one document, replacing `JsonEditorForm` on the six kinds (R9.1 to R9.6). `JsonEditorForm` stays for other screens.
- `apps/web/components/admin/forms/` also holds:
  - `entity-type-form.tsx`, `dimension-form.tsx`, `metric-form.tsx`, `menu-form.tsx`, `filter-set-form.tsx`, `fx-rates-form.tsx`;
  - small shared inputs (`list-editor.tsx`, `pickers.tsx`) and `forms.module.css`.
- `apps/web/lib/admin/forms.ts`: pure helpers (issue path to input, defaults per field type, aggregation field filter, formula key insertion) with unit tests.
- `apps/web/app/admin/import/page.tsx` and `apps/web/components/admin/import/import-form.tsx`, plus `apps/web/lib/admin/import.ts` (parsing a single document or an array into a bundle; report rows).
- The server pages of the six kinds fetch the picker data (entity types, the semantic catalog or definitions, pages) and pass it as props, so the forms fetch nothing on load.

Docs and tests:

- `docs/examples/civil-engineering/config/bundle.json` and a README section.
- `e2e/config-forms.spec.ts`, `e2e/config-import.spec.ts` and `e2e/gate-09.spec.ts` with `e2e/gate-09.run.ts`.
- Existing end-to-end tests that type into the JSON editors of these screens click the JSON tab first.

### 5.2 Key interfaces

```ts
// packages/schemas/src/config-import.ts
export const IMPORT_MEMBERS = [
  'entityTypes',
  'dimensions',
  'metrics',
  'pages',
  'menus',
  'filterSets',
  'fxRates',
] as const;
export type ImportMember = (typeof IMPORT_MEMBERS)[number];
export const MAX_IMPORT_DOCUMENTS = 500;
export const MAX_IMPORT_PER_MEMBER = 200;
export const configImportSchema: z.ZodType<Partial<Record<ImportMember, unknown[]>>>;
export type ImportMode = 'create' | 'replace';

export interface ImportItemResult {
  member: ImportMember;
  /** 1-based position in its member array. */
  item: number;
  key: string;
  action: 'created' | 'replaced';
}
export interface ImportProblem {
  member: ImportMember;
  item: number;
  key: string | null;
  /** Field path inside the document, dotted; empty for the whole document. */
  path: string;
  message: string;
}
export interface ImportReport {
  dryRun: boolean;
  mode: ImportMode;
  results: ImportItemResult[];
}
// 422 body: { error: 'validation', message, problems: ImportProblem[] }

// apps/web/components/admin/forms/document-editor.tsx
export interface DocumentEditorProps<T> {
  initialValue: T;
  method: 'POST' | 'PUT';
  /** As JsonEditorForm: `{key}` is replaced by the document's key. */
  path: string;
  nextHref?: string;
  submitLabel?: string;
  testId: string;
  /** Renders the Form tab; `errors` maps a dotted path to its message (R9.5). */
  form: (props: {
    value: T;
    onChange: (next: T) => void;
    errors: Readonly<Record<string, string>>;
  }) => React.ReactNode;
}
```

The JSON tab keeps the test ids of `JsonEditorForm` (`<testId>-text`, `<testId>-saved`), so existing selectors still find it once the tab is open. The tabs are `<testId>-tab-form` and `<testId>-tab-json`.

### 5.3 Routes

| Method and path              | Permission           | Body   | Response                               |
| ---------------------------- | -------------------- | ------ | -------------------------------------- |
| `POST /api/v1/config/import` | per document (R9.24) | bundle | `ImportReport`, or 422 with `problems` |

Query: `mode=create|replace` and `dryRun=true|false`.

A valid example:

```json
{
  "dimensions": [
    {
      "key": "cube_test.supplier",
      "name": "Supplier",
      "entityType": "cube_test",
      "field": "supplier"
    }
  ],
  "metrics": [
    {
      "key": "cube_count",
      "name": "Cubes tested",
      "entityType": "cube_test",
      "aggregation": "count"
    }
  ]
}
```

Notes from the build (agent-added, 2026-12-19):

- Phase 1 checks each document's schema, repeated keys and create-mode conflicts. Pages, menus, filter sets and FX tables also go through `ConfigService.checkDraft`, which adds registered permissions and widget options. Problems that only the semantic model can find, such as a dimension on a field its entity type lacks, surface during the write, including on a dry run. Then the answer is the service's status (usually 400), with `problems` naming the member, item and key, and with `details.failed`.
- Formulas refer only to aggregate metrics, so the ordering by reference matters only between entity types (by reference fields) and between formulas and their aggregates. A reference cycle is a phase 1 problem.
- Results come back in write order. The `config.import` audit row holds `{ mode, counts, created, replaced }`.
- The API accepts JSON bodies up to 5 MB, so a full import fits; the default limit was 100 kB.
- Filter sets and FX rate tables had no console screens before this spec. They gained list, new and edit screens with the forms.

UI routes: `/admin/import?kind=<member>`, plus the existing create and edit routes of the six kinds.

## 6. Tasks

- [ ] T9.1 Import route (R9.17 to R9.25): schema, module, `saveDraftIn` for people, dependency order with formula ordering, dry run by rollback, conflict and replace modes, audit row. Tests: schema unit tests, plus API integration tests covering:
  - a bundle created in order;
  - a dry run that writes nothing;
  - 422 listing every bad item;
  - conflicts in create mode, and updates in replace mode;
  - a failing write that rolls back everything and names the item;
  - 403 when one document's permission is missing;
  - an audit row per object plus the import row;
  - a cross-tenant check that one tenant's import is invisible to the other.
- [ ] T9.2 Document editor and entity type form (R9.1 to R9.9). Tests: unit tests for the helpers (issue paths, field-type defaults); `e2e/config-forms.spec.ts` for the entity type part; existing tests updated to open the JSON tab.
- [ ] T9.3 Dimension and metric forms (R9.10 to R9.13). Tests: unit tests for the aggregation field filter and formula insertion; the e2e part for dimensions and metrics.
- [ ] T9.4 Menu, filter set and FX rate forms (R9.14 to R9.16). Tests: unit tests for list reordering and rate rows; the e2e part.
- [ ] T9.5 Import screen (R9.26 to R9.29) and the civil engineering bundle. Tests: unit tests for parsing a document or an array into a bundle; `e2e/config-import.spec.ts`.
- [ ] T9.6 Gate 9: `e2e/gate-09.spec.ts`, its runner `e2e/gate-09.run.ts` and the script `pnpm gate:09`, with the evidence screenshots.

T9.1 runs in parallel with T9.2 to T9.4. T9.5 follows T9.1, and T9.6 comes last. At the product owner's request (2026-12-19), the whole spec lands as one commit.

## 7. Test plan

Gate scenario: section 2, by `pnpm gate:09` on a fresh demo seed. Fixtures:

- the bundle file of section 5.1;
- a three-dimension array whose second item names an unknown field, written by the spec itself.

Integration tests use the API test harness with tenants `tenant-a` and `tenant-b`.

## 8. Open questions

None. The product owner approved the approach on 2026-12-19:

- forms by default, with a JSON tab;
- all-or-nothing import with a dry run;
- conflicts unless "Replace existing" is ticked;
- drafts only;
- bundles included;
- one commit.

## 9. Change log

| Date       | Change                                         | By            |
| ---------- | ---------------------------------------------- | ------------- |
| 2026-12-19 | Created and approved with the agreed approach  | Product owner |
| 2026-12-19 | Build notes added to section 5.3 (agent-added) | Agent         |
