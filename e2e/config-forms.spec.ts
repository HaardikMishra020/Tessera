import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * Configuration forms (Spec 09, T9.2 and T9.3; gate steps 1 to 3) on the seeded `demo` tenant.
 * The administrator builds an entity type with no JSON (text, date, category, money and a
 * reference to the seeded `party` type), sees the same document in the JSON tab, then creates a
 * dimension, an aggregate metric with a filter and a formula metric from the pickers, and finally
 * sees a refused save's message beside the field input.
 *
 * Re-runnable: every key carries a per-run suffix. Skipped when `demo` is not seeded.
 */

const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const DEMO_ORIGIN = `http://demo.localhost:${WEB_PORT}`;
const TENANT_PASSWORD = process.env['SEED_TENANT_USER_PASSWORD'] ?? 'tenant-local-password';
const DEMO_ADMIN = 'admin@demo.local';

const suffix = Date.now().toString(36);
const TYPE_KEY = `inspection_${suffix}`;
const DIMENSION_KEY = `${TYPE_KEY}.status`;
const METRIC_KEY = `cost_total_${suffix}`;
const FORMULA_KEY = `cost_double_${suffix}`;

async function signInApi(api: APIRequestContext): Promise<boolean> {
  const res = await api.post(`${DEMO_ORIGIN}/api/v1/auth/sign-in`, {
    data: { email: DEMO_ADMIN, password: TENANT_PASSWORD },
  });
  return res.ok();
}

/** Navigate and wait for React to hydrate, so typing never races a controlled input. */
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

const create = (page: Page) => page.getByRole('button', { name: 'Create', exact: true }).click();

test.describe.configure({ mode: 'serial' });

test.describe('configuration forms', () => {
  test.setTimeout(120_000);
  let page: Page;

  test.beforeAll(async ({ browser, request }) => {
    test.skip(!(await signInApi(request)), 'tenant demo is not seeded: run pnpm demo:seed');
    page = await browser.newPage();
    await page.goto(`${DEMO_ORIGIN}/sign-in`);
    await page.getByLabel('Email').fill(DEMO_ADMIN);
    await page.getByLabel('Password').fill(TENANT_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByTestId('signed-in-as')).toContainText(DEMO_ADMIN);
  });

  test.afterAll(async () => {
    await page?.close();
  });

  test('1. an entity type built in the form shows as the same document in the JSON tab', async () => {
    await open(page, '/admin/entity-types/new');
    await expect(page.getByTestId('entity-type-json-tab-form')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.getByTestId('entity-type-key').fill(TYPE_KEY);
    await page.getByTestId('entity-type-name').fill(`Inspection ${suffix}`);

    // The first field starts as text; renaming its key carries the natural key along.
    await page.getByTestId('entity-type-field-0-key').fill('ref');
    await page.getByTestId('entity-type-field-0-name').fill('Ref');

    await page.getByTestId('entity-type-field-add').click();
    await page.getByTestId('entity-type-field-1-key').fill('inspected_on');
    await page.getByTestId('entity-type-field-1-name').fill('Inspected on');
    await page.getByTestId('entity-type-field-1-type').selectOption('date');

    await page.getByTestId('entity-type-field-add').click();
    await page.getByTestId('entity-type-field-2-key').fill('status');
    await page.getByTestId('entity-type-field-2-name').fill('Status');
    await page.getByTestId('entity-type-field-2-type').selectOption('category');
    await page.getByTestId('entity-type-field-2-values').fill('pass, fail');

    await page.getByTestId('entity-type-field-add').click();
    await page.getByTestId('entity-type-field-3-key').fill('cost');
    await page.getByTestId('entity-type-field-3-name').fill('Cost');
    await page.getByTestId('entity-type-field-3-type').selectOption('money');
    await page.getByTestId('entity-type-field-3-currency').fill('GBP');

    await page.getByTestId('entity-type-field-add').click();
    await page.getByTestId('entity-type-field-4-key').fill('site');
    await page.getByTestId('entity-type-field-4-name').fill('Site');
    await page.getByTestId('entity-type-field-4-type').selectOption('reference');
    await page.getByTestId('entity-type-field-4-reference').selectOption('party');

    await expect(page.getByTestId('entity-type-natural-key-ref')).toBeChecked();
    await expect.poll(() => optionValues(page, 'entity-type-time-field')).toEqual(['inspected_on']);
    await page.getByTestId('entity-type-time-field').selectOption('inspected_on');

    const expected = {
      key: TYPE_KEY,
      name: `Inspection ${suffix}`,
      fields: [
        { key: 'ref', name: 'Ref', type: 'text', required: true },
        { key: 'inspected_on', name: 'Inspected on', type: 'date' },
        {
          key: 'status',
          name: 'Status',
          type: 'category',
          options: { values: ['pass', 'fail'], synonyms: {} },
        },
        { key: 'cost', name: 'Cost', type: 'money', currency: 'GBP' },
        { key: 'site', name: 'Site', type: 'reference', referenceTo: 'party' },
      ],
      naturalKey: ['ref'],
      timeField: 'inspected_on',
    };
    await page.getByTestId('entity-type-json-tab-json').click();
    expect(JSON.parse(await page.getByTestId('entity-type-json-text').inputValue())).toEqual(
      expected,
    );

    await page.getByTestId('entity-type-json-tab-form').click();
    await create(page);
    await expect(page).toHaveURL(new RegExp(`/admin/entity-types/${TYPE_KEY}$`));

    // The saved type opens in the form; its JSON tab holds the same fields.
    await expect(page.getByTestId('entity-type-key')).toHaveValue(TYPE_KEY);
    await page.getByTestId('entity-type-editor-tab-json').click();
    const saved = JSON.parse(await page.getByTestId('entity-type-editor-text').inputValue()) as {
      fields: unknown[];
      naturalKey: string[];
      timeField: string;
    };
    // The stored definition carries the schema defaults (required: false and the like).
    expect(saved.fields).toMatchObject(expected.fields);
    expect(saved.naturalKey).toEqual(['ref']);
    expect(saved.timeField).toBe('inspected_on');
  });

  test('2. a dimension and metrics built from the pickers', async () => {
    await open(page, '/admin/semantic/dimensions/new');
    await page.getByTestId('dimension-entity-type').selectOption(TYPE_KEY);
    await page.getByTestId('dimension-field').selectOption('status');
    await expect(page.getByTestId('dimension-key')).toHaveValue(DIMENSION_KEY);
    await expect(page.getByTestId('dimension-name')).toHaveValue('Status');
    await create(page);
    await expect(page).toHaveURL(new RegExp(`/admin/semantic/dimensions/${DIMENSION_KEY}$`));

    await open(page, '/admin/semantic/metrics/new');
    await page.getByTestId('metric-key').fill(METRIC_KEY);
    await page.getByTestId('metric-name').fill('Cost of passes');
    await page.getByTestId('metric-entity-type').selectOption(TYPE_KEY);
    await expect(page.getByTestId('metric-field')).toHaveCount(0);
    await page.getByTestId('metric-aggregation').selectOption('sum');
    await expect.poll(() => optionValues(page, 'metric-field')).toEqual(['cost']);
    await page.getByTestId('metric-field').selectOption('cost');

    await page.getByTestId('metric-filter-add').click();
    await page.getByTestId('metric-filter-0-ref').selectOption(DIMENSION_KEY);
    await page.getByTestId('metric-filter-0-op').selectOption('eq');
    await page.getByTestId('metric-filter-0-value').fill('pass');

    await page.getByTestId('metric-format-kind').selectOption('money');
    await page.getByTestId('metric-format-currency').fill('GBP');

    await page.getByTestId('definition-editor-tab-json').click();
    expect(JSON.parse(await page.getByTestId('definition-editor-text').inputValue())).toEqual({
      key: METRIC_KEY,
      name: 'Cost of passes',
      entityType: TYPE_KEY,
      aggregation: 'sum',
      field: 'cost',
      filters: [{ ref: DIMENSION_KEY, op: 'eq', value: 'pass' }],
      format: { kind: 'money', currency: 'GBP' },
    });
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

    await open(page, '/admin/semantic');
    await expect(page.getByTestId(`dimensions-${DIMENSION_KEY}`)).toBeVisible();
    await expect(page.getByTestId(`metrics-${METRIC_KEY}`)).toBeVisible();
    await expect(page.getByTestId(`metrics-${FORMULA_KEY}`)).toBeVisible();
  });

  test('3. a refused save shows its message beside the field input', async () => {
    await open(page, '/admin/semantic/metrics/new');
    await page.getByTestId('metric-key').fill(`broken_${suffix}`);
    await page.getByTestId('metric-name').fill('Broken');
    await page.getByTestId('metric-entity-type').selectOption(TYPE_KEY);
    await page.getByTestId('metric-aggregation').selectOption('sum');
    await create(page);
    await expect(page.getByTestId('metric-field-error')).toContainText('needs a field');
    await expect(page.getByTestId('api-error')).toBeVisible();
    await expect(page).toHaveURL(/\/admin\/semantic\/metrics\/new$/);
  });
});
