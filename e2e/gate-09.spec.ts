import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * The Spec 09 gate scenario (docs/specs/09-configuration-forms-and-import.md, section 2), end to
 * end, on the seeded `demo` tenant, with the evidence a person reviews before ticking the gate
 * written into docs/specs/evidence/09/ when GATE_EVIDENCE=1 (set by `pnpm gate:09`). Without the
 * variable every assertion and screenshot still runs, into the Playwright output folder, so
 * `pnpm test:e2e` never rewrites the committed evidence.
 *
 * 1. An entity type built in the form (text, date, category, money, a reference to `party`),
 *    then seen as the same document in the JSON tab.
 * 2. A dimension and an aggregate metric from the pickers (the field list offers only numeric
 *    fields for `sum`), then a formula metric from the metric picker.
 * 3. A metric saved with no field shows the message beside the field input.
 * 4. A three-dimension array with a bad second item is refused as "item 2" with nothing saved;
 *    fixed, it checks as "3 to create" and is created.
 * 5. The civil engineering bundle is checked and created: 17 objects, page and menu as drafts,
 *    one audit row per object plus one `config.import` row.
 * 6. Pasted again, every object is "already exists"; with "Replace existing" ticked it replaces.
 *
 * Steps 1 to 4 use per-run keys. The bundle's keys are fixed: on kept data (`--keep-data`, or an
 * earlier `pnpm test:e2e`) step 5 meets conflicts, imports with "Replace existing" instead,
 * records that, and step 6 still runs. The evidence README says which path ran.
 */

const ROOT = resolve(import.meta.dirname, '..');
const WRITE_EVIDENCE = process.env['GATE_EVIDENCE'] === '1';
const EVIDENCE_DIR = resolve(ROOT, 'docs/specs/evidence/09');
const OUTPUT_DIR = WRITE_EVIDENCE ? EVIDENCE_DIR : resolve(ROOT, 'test-results/gate-09');
const VIEWPORT = { width: 1440, height: 900 };

const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const DEMO_ORIGIN = `http://demo.localhost:${WEB_PORT}`;
const TENANT_PASSWORD = process.env['SEED_TENANT_USER_PASSWORD'] ?? 'tenant-local-password';
const DEMO_ADMIN = 'admin@demo.local';

const suffix = Date.now().toString(36);
const TYPE_KEY = `gate9_${suffix}`;
const DIMENSION_KEY = `${TYPE_KEY}.status`;
const METRIC_KEY = `gate9_cost_${suffix}`;
const FORMULA_KEY = `gate9_cost_double_${suffix}`;
const ARRAY_KEYS = [1, 2, 3].map((n) => `gate9_${suffix}_dim_${n}`);
const BUNDLE_TEXT = readFileSync(
  resolve(ROOT, 'docs/examples/civil-engineering/config/bundle.json'),
  'utf8',
);
const BUNDLE_SIZE = 17;

interface Evidence {
  startedAt: string;
  fresh: boolean;
  steps: { title: string; screenshot: string | null; notes: string[] }[];
  bundlePath: 'created' | 'already present';
  importAudit: { counts: unknown; mode: unknown } | null;
}

const evidence: Evidence = {
  startedAt: new Date().toISOString(),
  fresh: process.env['GATE_FRESH'] === '1',
  steps: [],
  bundlePath: 'created',
  importAudit: null,
};

async function record(page: Page, file: string | null, title: string, notes: string[] = []) {
  if (file) await page.screenshot({ path: resolve(OUTPUT_DIR, file), fullPage: true });
  evidence.steps.push({ title, screenshot: file, notes });
}

async function signInApi(api: APIRequestContext): Promise<boolean> {
  const res = await api.post(`${DEMO_ORIGIN}/api/v1/auth/sign-in`, {
    data: { email: DEMO_ADMIN, password: TENANT_PASSWORD },
  });
  return res.ok();
}

async function open(page: Page, path: string): Promise<void> {
  await page.goto(`${DEMO_ORIGIN}${path}`);
  await expect(page.getByTestId('hydrated')).toBeAttached();
}

async function optionValues(page: Page, testId: string): Promise<string[]> {
  const values = await page
    .getByTestId(testId)
    .locator('option')
    .evaluateAll((options) => options.map((o) => (o as HTMLOptionElement).value));
  return values.filter(Boolean);
}

async function check(page: Page): Promise<void> {
  await page.getByTestId('import-check').click();
  await expect(page.getByTestId('import-summary')).toBeVisible();
}

const create = (page: Page) => page.getByRole('button', { name: 'Create', exact: true }).click();

test.describe.configure({ mode: 'serial' });

test.describe('Gate 9: configuration forms and JSON import', () => {
  test.setTimeout(180_000);
  let page: Page;

  test.beforeAll(async ({ browser, request }) => {
    test.skip(!(await signInApi(request)), 'tenant demo is not seeded: run pnpm demo:seed');
    mkdirSync(OUTPUT_DIR, { recursive: true });
    page = await browser.newPage({ viewport: VIEWPORT });
    await page.goto(`${DEMO_ORIGIN}/sign-in`);
    await page.getByLabel('Email').fill(DEMO_ADMIN);
    await page.getByLabel('Password').fill(TENANT_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByTestId('signed-in-as')).toContainText(DEMO_ADMIN);
  });

  test.afterAll(async () => {
    if (!page) return;
    await page.close();
    if (!WRITE_EVIDENCE) return;
    const lines = [
      '# Gate 9 evidence',
      '',
      `Run started ${evidence.startedAt} on tenant \`demo\` as ${DEMO_ADMIN}; ${
        evidence.fresh ? 'fresh database (`pnpm gate:09`)' : 'kept data (`--keep-data`)'
      }. Written by \`e2e/gate-09.spec.ts\`.`,
      '',
      `Civil engineering bundle: ${evidence.bundlePath}.`,
      '',
      ...evidence.steps.flatMap((s, i) => [
        `## ${i + 1}. ${s.title}`,
        '',
        ...(s.screenshot ? [`![${s.title}](${s.screenshot})`, ''] : []),
        ...s.notes.map((n) => `- ${n}`),
        '',
      ]),
    ];
    if (evidence.importAudit)
      lines.push(
        '## The `config.import` audit row',
        '',
        '```json',
        JSON.stringify(evidence.importAudit, null, 2),
        '```',
        '',
      );
    writeFileSync(resolve(EVIDENCE_DIR, 'README.md'), lines.join('\n'));
  });

  test('1. an entity type by form, the same document in the JSON tab', async () => {
    await open(page, '/admin/entity-types/new');
    await expect(page.getByTestId('entity-type-json-tab-form')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.getByTestId('entity-type-key').fill(TYPE_KEY);
    await page.getByTestId('entity-type-name').fill(`Inspection ${suffix}`);
    await page.getByTestId('entity-type-field-0-key').fill('ref');
    await page.getByTestId('entity-type-field-0-name').fill('Ref');

    const add = async (i: number, key: string, name: string, type: string) => {
      await page.getByTestId('entity-type-field-add').click();
      await page.getByTestId(`entity-type-field-${i}-key`).fill(key);
      await page.getByTestId(`entity-type-field-${i}-name`).fill(name);
      await page.getByTestId(`entity-type-field-${i}-type`).selectOption(type);
    };
    await add(1, 'inspected_on', 'Inspected on', 'date');
    await add(2, 'status', 'Status', 'category');
    await page.getByTestId('entity-type-field-2-values').fill('pass, fail');
    await add(3, 'cost', 'Cost', 'money');
    await page.getByTestId('entity-type-field-3-currency').fill('GBP');
    await add(4, 'site', 'Site', 'reference');
    await page.getByTestId('entity-type-field-4-reference').selectOption('party');

    await expect(page.getByTestId('entity-type-natural-key-ref')).toBeChecked();
    await page.getByTestId('entity-type-time-field').selectOption('inspected_on');
    await record(page, '01-entity-type-form.png', 'An entity type built in the form', [
      'Text key `ref`, date `inspected_on`, category `status` (pass, fail), money `cost` in GBP, reference `site` to `party`.',
      'Natural key `ref` and time field `inspected_on` picked from the current fields.',
    ]);

    await page.getByTestId('entity-type-json-tab-json').click();
    const doc = JSON.parse(await page.getByTestId('entity-type-json-text').inputValue()) as {
      key: string;
      fields: { key: string; type: string }[];
      naturalKey: string[];
      timeField: string;
    };
    expect(doc.key).toBe(TYPE_KEY);
    expect(doc.fields.map((f) => `${f.key}:${f.type}`)).toEqual([
      'ref:text',
      'inspected_on:date',
      'status:category',
      'cost:money',
      'site:reference',
    ]);
    expect(doc.naturalKey).toEqual(['ref']);
    expect(doc.timeField).toBe('inspected_on');
    await record(page, '02-entity-type-json.png', 'The JSON tab holds the same document');

    await create(page);
    await expect(page).toHaveURL(new RegExp(`/admin/entity-types/${TYPE_KEY}$`));
  });

  test('2. a dimension and two metrics from the pickers', async () => {
    await open(page, '/admin/semantic/dimensions/new');
    await page.getByTestId('dimension-entity-type').selectOption(TYPE_KEY);
    await page.getByTestId('dimension-field').selectOption('status');
    await expect(page.getByTestId('dimension-key')).toHaveValue(DIMENSION_KEY);
    await create(page);
    await expect(page).toHaveURL(new RegExp(`/admin/semantic/dimensions/${DIMENSION_KEY}$`));

    await open(page, '/admin/semantic/metrics/new');
    await page.getByTestId('metric-key').fill(METRIC_KEY);
    await page.getByTestId('metric-name').fill('Cost of passes');
    await page.getByTestId('metric-entity-type').selectOption(TYPE_KEY);
    await page.getByTestId('metric-aggregation').selectOption('sum');
    await expect.poll(() => optionValues(page, 'metric-field')).toEqual(['cost']);
    await page.getByTestId('metric-field').selectOption('cost');
    await page.getByTestId('metric-filter-add').click();
    await page.getByTestId('metric-filter-0-ref').selectOption(DIMENSION_KEY);
    await page.getByTestId('metric-filter-0-op').selectOption('eq');
    await page.getByTestId('metric-filter-0-value').fill('pass');
    await page.getByTestId('metric-format-kind').selectOption('money');
    await page.getByTestId('metric-format-currency').fill('GBP');
    await record(page, '03-metric-form.png', 'An aggregate metric from the pickers', [
      'For `sum` the field list offers only `cost`, the numeric field.',
      `Filter on the new dimension \`${DIMENSION_KEY}\` = pass.`,
    ]);
    await create(page);
    await expect(page).toHaveURL(new RegExp(`/admin/semantic/metrics/${METRIC_KEY}$`));

    await open(page, '/admin/semantic/metrics/new');
    await page.getByTestId('metric-kind-formula').check();
    await page.getByTestId('metric-key').fill(FORMULA_KEY);
    await page.getByTestId('metric-name').fill('Cost doubled');
    const formula = page.getByTestId('metric-formula');
    await formula.fill(' * 2');
    await formula.press('Home');
    await page.getByTestId('metric-formula-insert').selectOption(METRIC_KEY);
    await expect(formula).toHaveValue(`${METRIC_KEY} * 2`);
    await create(page);
    await expect(page).toHaveURL(new RegExp(`/admin/semantic/metrics/${FORMULA_KEY}$`));
    evidence.steps.push({
      title: 'A formula metric from the metric picker',
      screenshot: null,
      notes: [`\`${FORMULA_KEY}\` = \`${METRIC_KEY} * 2\`, the key inserted at the cursor.`],
    });
  });

  test('3. a refused save shows its message beside the field', async () => {
    await open(page, '/admin/semantic/metrics/new');
    await page.getByTestId('metric-key').fill(`gate9_broken_${suffix}`);
    await page.getByTestId('metric-name').fill('Broken');
    await page.getByTestId('metric-entity-type').selectOption(TYPE_KEY);
    await page.getByTestId('metric-aggregation').selectOption('sum');
    await create(page);
    await expect(page.getByTestId('metric-field-error')).toBeVisible();
    await expect(page.getByTestId('api-error')).toBeVisible();
    await record(page, '04-field-error.png', 'A refused save: the message beside the field', [
      `Message: "${(await page.getByTestId('metric-field-error').textContent()) ?? ''}".`,
    ]);
  });

  test('4. an array checked item by item, then created in one step', async () => {
    const docs = (second: string) =>
      ARRAY_KEYS.map((key, i) => ({
        key,
        name: `Gate 9 ${i + 1}`,
        entityType: TYPE_KEY,
        field: ['status', second, 'inspected_on'][i],
      }));
    await open(page, '/admin/import?kind=dimensions');
    await page.getByTestId('import-text').fill(JSON.stringify(docs('no_such_field'), null, 2));
    await check(page);
    const second = page.getByTestId('import-row-dimensions-2');
    await expect(second).toContainText('item 2');
    await expect(second).toContainText('field');
    await expect(page.getByTestId('import-create')).toBeDisabled();
    const before = await page.request.get(`${DEMO_ORIGIN}/api/v1/semantic/definitions/dimensions`);
    const keysBefore = ((await before.json()) as { key: string }[]).map((d) => d.key);
    for (const key of ARRAY_KEYS) expect(keysBefore).not.toContain(key);
    await record(page, '05-import-problem.png', 'A pasted array with a bad second item', [
      'Check reports item 2 with its field error; nothing is created.',
    ]);

    await page.getByTestId('import-text').fill(JSON.stringify(docs('ref'), null, 2));
    await check(page);
    await expect(page.getByTestId('import-summary')).toContainText('3 to create');
    await page.getByTestId('import-create').click();
    await expect(page.getByTestId('import-summary')).toContainText('3 created');
    await record(page, '06-import-created.png', 'Fixed: checked as 3 to create, then created');
  });

  test('5. the civil engineering bundle, in dependency order', async () => {
    await open(page, '/admin/import?kind=bundle');
    await page.getByTestId('import-text').fill(BUNDLE_TEXT);
    await check(page);
    if ((await page.getByTestId('import-problems').count()) > 0) {
      // Kept data: some or all of the keys exist. Replace creates the missing ones and replaces
      // the rest, so step 6 meets all 17.
      evidence.bundlePath = 'already present';
      await page.getByTestId('import-replace').check();
      await check(page);
      await page.getByTestId('import-create').click();
      await expect(page.getByTestId('import-summary')).toContainText(/created|replaced/);
      await expect(page.getByTestId('import-created').locator('li')).toHaveCount(BUNDLE_SIZE);
      await record(page, '07-bundle.png', 'The bundle was already on this tenant', [
        'Kept data: part or all of the bundle existed, so it was imported with "Replace existing"; step 6 covers the conflicts.',
      ]);
      return;
    }
    await expect(page.getByTestId('import-summary')).toContainText(`${BUNDLE_SIZE} to create`);
    await page.getByTestId('import-create').click();
    await expect(page.getByTestId('import-summary')).toContainText(`${BUNDLE_SIZE} created`);
    await expect(page.getByTestId('import-created').locator('li')).toHaveCount(BUNDLE_SIZE);

    for (const path of ['/config/pages/concrete_quality', '/config/menus/civil']) {
      const res = await page.request.get(`${DEMO_ORIGIN}/api/v1${path}?state=draft`);
      expect(res.ok(), await res.text()).toBe(true);
      expect(
        ((await res.json()) as { publishedVersion: number | null }).publishedVersion,
      ).toBeNull();
    }

    const audit = await page.request.get(`${DEMO_ORIGIN}/api/v1/audit?limit=100`);
    expect(audit.ok(), await audit.text()).toBe(true);
    const entries = ((await audit.json()) as { entries: { action: string; after: unknown }[] })
      .entries;
    const importIndex = entries.findIndex((e) => e.action === 'config.import');
    expect(importIndex).toBeGreaterThanOrEqual(0);
    // Newest first: the object rows written in the same transaction follow the import row.
    const objectRows = entries.slice(importIndex + 1, importIndex + 1 + BUNDLE_SIZE);
    expect(objectRows).toHaveLength(BUNDLE_SIZE);
    const after = (entries[importIndex]?.after ?? {}) as { counts?: unknown; mode?: unknown };
    evidence.importAudit = { counts: after.counts ?? null, mode: after.mode ?? null };
    await record(page, '07-bundle.png', 'The civil engineering bundle created', [
      '1 entity type, 7 dimensions, 7 metrics, 1 page and 1 menu: 17 objects in one transaction.',
      'Page `concrete_quality` and menu `civil` saved as drafts (no published version).',
      'Audit: one `config.import` row plus one row per object.',
    ]);
  });

  test('6. pasted again: conflicts, then replaced on request', async () => {
    await open(page, '/admin/import?kind=bundle');
    await page.getByTestId('import-text').fill(BUNDLE_TEXT);
    await check(page);
    await expect(page.getByTestId('import-problems').locator('tbody tr')).toHaveCount(BUNDLE_SIZE);
    await expect(page.getByTestId('import-problems')).toContainText(/exists/i);
    await expect(page.getByTestId('import-create')).toBeDisabled();
    await record(page, '08-bundle-conflicts.png', 'Pasted again: every object already exists');

    await page.getByTestId('import-replace').check();
    await check(page);
    await expect(page.getByTestId('import-summary')).toContainText(`${BUNDLE_SIZE} to replace`);
    await page.getByTestId('import-create').click();
    await expect(page.getByTestId('import-summary')).toContainText(`${BUNDLE_SIZE} replaced`);
    await record(page, '09-bundle-replaced.png', 'With "Replace existing": 17 replaced');
  });
});
