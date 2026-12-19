# Walkthrough: your own domain, from spreadsheet to dashboard

This walkthrough takes data the platform has never seen (a civil engineering lab's concrete cube test register) and turns it into a working dashboard. None of the four archetypes (party, item, transaction, document) fits it, and it does not need to. Everything here was run end to end on a local stack on 2026-12-19, and the numbers you should see are given at each step.

## What you will build

```
concrete-cube-tests.xlsx
  → upload             302 rows stored as raw records, exactly as typed
  → mapping + replay   raw records become typed "Concrete cube test" records
  → semantic model     dimensions (Project, Supplier, ...) and metrics (Pass rate, ...)
  → page + menu        a "Concrete quality" dashboard in the portal
```

## What is in this folder

| File                        | What it is                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------ |
| `concrete-cube-tests.xlsx`  | The data. Sheet 1 "Cube tests" is what gets uploaded; sheet 2 "Read me" explains it. |
| `config/1-entity-type.json` | The entity type: the record's fields and their types.                                |
| `config/2-mapping.json`     | The mapping: which spreadsheet column fills which field, and how it is cleaned.      |
| `config/3-dimensions.json`  | Seven dimensions: the things you group and filter by.                                |
| `config/4-metrics.json`     | Seven metrics: the numbers you measure.                                              |
| `config/5-page.json`        | The dashboard page.                                                                  |
| `config/6-menu.json`        | The demo tenant's main menu with the new page added.                                 |
| `config/bundle.json`        | Files 1, 3, 4 and 5 plus a small menu in one file, for the Import screen.            |

You can type everything in by hand from the explanations below, or paste these files into the console's JSON editors. Both end in the same place.

## The data

Each row is one concrete cube crushed in the lab. A site casts a pour of concrete, the lab takes cubes from it and crushes one at 7 days and one at 28 days. A cube passes when it reaches its specified strength (at 28 days) or 65% of it (at 7 days).

| Column                   | Example          | Notes                                                    |
| ------------------------ | ---------------- | -------------------------------------------------------- |
| Cube Ref                 | `RB-0018`        | Unique per cube: this identifies the record              |
| Project                  | Riverside Bridge | Four projects                                            |
| Structural Element       | Pier             | Pile cap, Column, Deck slab, ...                         |
| Pour Location            | Pier D3 lift 2   | Free text                                                |
| Concrete Grade           | C32/40           | Typed inconsistently: `c32/40`, `C32-40`, `C32/40`       |
| Cast Date                | 09-Aug-2026      | A real Excel date                                        |
| Test Date                | 06/09/2026       | Typed as text, day/month/year                            |
| Age (days)               | 28               | 7 or 28                                                  |
| Slump (mm)               | 100              | Workability of the fresh concrete                        |
| Specified Strength (MPa) | 40               | What the design asks for                                 |
| Measured Strength (MPa)  | 42.6             | What the cube reached                                    |
| Result                   | PASS             | Typed inconsistently: `PASS`, `pass`, `Pass`             |
| Supplier                 | CityCem Supplies | Three ready-mix suppliers; one is weaker than the others |
| Lab Technician           | P. Sharma        |                                                          |
| Remarks                  |                  | Mostly empty                                             |

The file also contains problems on purpose, so you can watch the platform deal with them: two cubes with no measured strength, one impossible date (31/02/2026), one row with no Cube Ref, and two rows pasted twice.

## Before you start

- The stack is running (`pnpm demo`).
- Open the console as the demo tenant's admin: <http://demo.localhost:3000/admin>, signed in as `admin@demo.local` (password: `SEED_TENANT_USER_PASSWORD` in `.env`). Tenant Admin has every permission this walkthrough needs.

## Step 1. Decide what one record is

The first decision is not technical: **what does one row of your data mean?** Here, one row is one cube test. That becomes an _entity type_ called "Concrete cube test" (key `cube_test`).

Then, for each column, decide two things: which **field type** it is, and whether it is **required**. The type matters, because it decides what the platform can do with the field later.

| Field                            | Type     | Why this type                                                           |
| -------------------------------- | -------- | ----------------------------------------------------------------------- |
| `cube_ref`                       | text     | An identifier, never added up. Required, and it is the **natural key**. |
| `project`, `element`, `supplier` | category | A short list of values you will group and filter by.                    |
| `grade`                          | category | Same, with the allowed values listed (C25/30 ... C40/50).               |
| `result`                         | category | Allowed values Pass and Fail.                                           |

Listing a category's allowed values makes the field strict: a value that is not on the list is rejected. Matching ignores case and spaces at the ends, so `c30/37` is stored as `C30/37` and `pass` as `Pass` without any extra work. A field can also list **synonyms** (`"options": { "synonyms": { "C30-37": "C30/37" } }`) for other spellings; this walkthrough handles those in the mapping instead, so you see both tools.
| `cast_date`, `test_date` | date | `test_date` is the **time field**: what "by month" and date filters use. |
| `age_days` | integer | A whole number you filter by (7 or 28). |
| `slump` | quantity, unit `mm` | A measurement: a number with a unit. |
| `specified_strength`, `measured_strength` | quantity, unit `MPa` | The numbers you average. |
| `pour_location`, `technician`, `remarks` | text | Free text, shown but not measured. |

Two settings decide how records behave:

- **Natural key** (`cube_ref`). The field, or fields, that identify one record. When a later upload has a row with the same Cube Ref, it updates that record instead of creating a second one.
- **Time field** (`test_date`). The date the dashboards use by default for "by month" charts and date filters.

Required fields are a quality gate: a row missing any of them is rejected, with the reason recorded, instead of being written half empty.

## Step 2. Create the entity type

1. In the console, open **Entity types**, then **Create an entity type**.
2. The page offers two ways. **From an archetype** copies a ready-made template; none fits this data, so use **From JSON**.
3. Replace the starter text with the contents of `config/1-entity-type.json` and press **Create**.

You land on the new entity type's page, with its 15 fields.

## Step 3. Upload the spreadsheet (raw records)

1. Open **Uploads**, then **Concrete cube test**.
2. Choose `concrete-cube-tests.xlsx` and upload it.

You should see one run in the **Runs** table: status `succeeded`, **Rows 300**, **Written 0**.

What happened:

- The platform read the **first sheet**, taking **row 1 as the column names**. It stored every row exactly as typed, as a **raw record**. Raw records are never edited. If the mapping is wrong, you fix the mapping and parse again; the original data is always there.
- 302 rows became **300** raw records, because the two rows pasted twice were recognised as identical and stored once.
- Nothing was written yet, because there is no mapping. The platform does not yet know which column means what. That is the next step.

If you upload the same file again, nothing new is stored: every row is already there.

## Step 4. Map columns to fields (raw → typed)

Lower on the same page is the **Mapping** section. It lists each field of the entity type with a **Source column** dropdown, filled with the column names from your upload.

For each field, pick its source column, then add the **Transforms** it needs. Transforms clean a value on its way in:

| Field                               | Source column       | Transforms                                                                                                                                           |
| ----------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cube_ref`                          | Cube Ref            | trim                                                                                                                                                 |
| `project`                           | Project             | trim                                                                                                                                                 |
| `element`                           | Structural Element  | trim                                                                                                                                                 |
| `grade`                             | Concrete Grade      | trim, upper, map_value `C30-37 → C30/37` (and the other grades). Without the map_value, `C30-37` would be rejected as not one of the allowed grades. |
| `cast_date`                         | Cast Date           | split on `T`, take part 0; parse_date `yyyy-MM-dd`                                                                                                   |
| `test_date`                         | Test Date           | parse_date `dd/MM/yyyy`                                                                                                                              |
| `age_days`, `slump`, both strengths | the matching column | parse_number                                                                                                                                         |
| `result`                            | Result              | trim, map_value `pass → Pass`, `fail → Fail`. Strictly the field already ignores case; the map makes the intent plain.                               |
| the rest                            | the matching column | none                                                                                                                                                 |

Why the two dates differ: **Cast Date** is a real Excel date, which reaches the platform as a full timestamp such as `2026-08-09T00:00:00.000Z`, so the time part is cut off first. **Test Date** was typed as text, so it only needs its day/month/year pattern.

To skip the clicking, switch the **Mapping view** to JSON and paste `config/2-mapping.json`.

Then press **Preview**. It runs the mapping over the first 50 rows without writing anything. You should see **49 would be created, 1 rejected**: row 12, `measured_strength: required`, the first damaged cube. Every other row shows its clean values; `c35/45` has become `C35/45` and `pass` has become `Pass`.

Press **Save mapping**.

## Step 5. Replay the upload

Saving a mapping does not touch data that is already uploaded. To parse the raw records you stored in step 3, press **Replay** on that upload's row in the **Runs** table.

A new run appears (trigger `replay`): **Rows 300, Written 296, Merged 0, Rejected 4**. The four rejections are exactly the planted problems:

| Row       | Problem              | Why it is rejected            |
| --------- | -------------------- | ----------------------------- |
| `HW-0001` | No measured strength | Measured strength is required |
| `RB-0018` | No measured strength | Measured strength is required |
| `NT-0030` | Test date 31/02/2026 | Not a real date               |
| (no ref)  | Cube Ref is empty    | The natural key is missing    |

To look at the result, open **Records**, then **Concrete cube test**. The 296 typed records are there, quantities carry their units (`42.6 MPa`), and each record's **lineage** shows the upload, the raw row and the mapping version that produced it.

The console shows how many rows were rejected, but it has no screen that lists them. Preview shows the reasons for rows among the first 50. For the full list, open <http://demo.localhost:3000/api/v1/entity-types/cube_test/records/rejected> in the same browser while signed in: each entry has the values as mapped and the reason, such as `{"field": "cube_ref", "message": "required"}`. To fix rejected rows, correct the file (or the mapping) and upload or replay again; the raw records stay as they were.

From now on, every new upload of this entity type is parsed straight away with the saved mapping. Replay is only for data uploaded before a mapping existed, or after you change the mapping.

## Step 6. Describe the data for dashboards (semantic model)

Dashboards never read tables directly. They ask the **semantic model** for "this metric, grouped by that dimension", and the platform writes the query. So next you tell it which fields you group by and what you measure.

Open **Semantic**.

**Dimensions** are the things you group and filter by. Choose **Create a dimension** once for each object in `config/3-dimensions.json`: Project, Structural element, Concrete grade, Supplier, Result, Age (days) and Test date. Each names a field, for example `{ "key": "cube_test.supplier", "entityType": "cube_test", "field": "supplier" }`.

**Metrics** are the numbers. Choose **Create a metric** once for each object in `config/4-metrics.json`. They show the three kinds of metric:

| Metric                           | Kind               | Definition                                      |
| -------------------------------- | ------------------ | ----------------------------------------------- |
| Cubes tested                     | aggregate          | count of records                                |
| Cubes passed                     | aggregate + filter | count where Result = Pass                       |
| Cubes failed                     | aggregate + filter | count where Result = Fail                       |
| Pass rate                        | formula            | `passed_cubes / cube_count`, shown as a percent |
| Average 28-day strength (MPa)    | aggregate + filter | average of measured strength where Age = 28     |
| Average specified strength (MPa) | aggregate + filter | average of specified strength where Age = 28    |
| 28-day strength vs specified     | formula            | the two averages divided, shown as a percent    |

A filtered metric is how you say "only some records" (failed cubes, 28-day cubes). A formula metric combines other metrics, which is how ratios such as a pass rate are made. Formulas name other metrics, never fields.

## Step 7. Build the dashboard page

Open **Pages** and create a page. Either build it in the visual builder, or paste `config/5-page.json` into the JSON editor. Then press **Save draft**, and **Publish draft**.

The page has:

- **Page filters** for Project, Supplier and Test date. The portal draws them as a filter bar at the top, and every widget on the page follows them.
- Four **KPI cards**: Cubes tested, Pass rate, Failed cubes, Average 28-day strength.
- A **line chart**: average 28-day strength against specified strength, by month of test.
- Two **bar charts**: strength vs specified by supplier, and failed cubes by structural element.
- Two **tables**: by concrete grade, and by project and supplier.

Widgets sit on a 12-column grid: `x` and `w` are the column and width (out of 12), `y` and `h` are the row and height.

Do not add a `filter_bar` widget as well as page filters: the page filters already draw the bar, so you would get two.

Saving a draft changes nothing anyone can see. Only **Publish draft** makes the page live, and each published version is kept, so **Roll back to this version** in the History table undoes a bad change.

## Step 8. Put it in the menu

A published page is reachable at its address, but users find pages through the menu, and the menu is also a draft-and-publish object.

Open **Menus**, then **main**. Add the item `{ "label": "Concrete quality", "pageKey": "concrete_quality" }` to the list (`config/6-menu.json` is the whole menu with it added). Then press **Save draft** and **Publish draft**.

## Step 9. Look at it

Open the portal at <http://demo.localhost:3000/concrete_quality>, or choose **Concrete quality** in the menu. With no filters you should see:

| Card                    | Value    |
| ----------------------- | -------- |
| Cubes tested            | 296      |
| Pass rate               | 97.3%    |
| Failed cubes            | 8        |
| Average 28-day strength | 48.3 MPa |

Now use it:

- In **Strength vs specified, by supplier**, CityCem Supplies sits at about 105% against 118% and 125% for the others.
- Choose **CityCem Supplies** in the Supplier filter: all 8 failed cubes are theirs, and their pass rate is 91.7%. The **By project and supplier** table shows which sites took the weak deliveries.
- Narrow **Test date** to a few months to see whether the problem is recent.

That is the finding the data was built to hide. A real register would hide something else, but the steps to find it are the same.

Viewers see the same page with the same filters (Viewer role: `pages.view` and `semantic.query`), but none of the console.

## Next month: new data

Upload next month's file to the same entity type. The saved mapping parses it straight away:

- Rows identical to ones already stored are skipped, so re-sending old rows is harmless.
- A row whose Cube Ref already exists but whose values changed (a corrected strength, say) **updates** that record. It shows as **Merged** in the run.
- New Cube Refs are new records.

The dashboard needs no change: it queries whatever records exist.

## Shortcut: import everything at once

`config/bundle.json` holds the entity type, the seven dimensions, the seven metrics, the page and a small menu in one file. Instead of steps 2, 6, 7 and 8 one by one:

1. Open **Import** in the console.
2. Choose **Bundle (several kinds)**, paste the contents of `config/bundle.json` and press **Check**. Nothing is saved yet; you should see 17 objects, each marked "To create".
3. Press **Create**. All 17 are saved in one step, in order: the entity type first, then the dimensions and metrics that name it, then the page and the menu. If any of them has a problem, none is saved and the problem is listed by item.

Three things to know:

- The page and the menu are saved as **drafts**. Open each from the list of created objects and press **Publish draft**, as in steps 7 and 8.
- The bundle's menu has its own key, `civil`, with one item for the new page, so it does not touch the demo tenant's `main` menu. To add the page to `main` instead, follow step 8.
- The mapping is not in the bundle, because it belongs to the upload. Do steps 3 to 5 as before, after the import.

If you import the bundle a second time, every object is listed as already existing and nothing is saved. Tick **Replace existing** to update them instead.

## Shortcut: let the assistant draft it

With an AI provider set up (`AI_PROVIDER=groq` or `anthropic` in `.env`), the **Assistant** screen can draft the entity type, dimensions, metrics and the page from a plain description, such as "a dashboard of concrete cube pass rates by supplier and project". It produces proposals, not live changes: you review each one, and nothing is applied until someone with `ai.approve` approves it. Doing it by hand once, as above, makes those proposals much easier to judge.

## Limits to know

- **Upload layout:** an upload reads the first sheet only, and row 1 must hold the column names. A title or notes above the header row are read as the header. Keep notes on a later sheet, as this workbook does. The mapping's `skipRows` setting does not help here, because the upload splits the rows into columns before any mapping runs.
- **File size:** uploads are `.csv` or `.xlsx`, up to 25 MB.
- **Rejected rows:** there is no console screen that lists them yet. Use Preview, or the API address in step 5.
