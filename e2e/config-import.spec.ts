import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * The JSON import screen (Spec 09, T9.5, gate steps 4 to 6) on the seeded `demo` tenant:
 *
 * - a three-dimension array whose second item names an unknown field is refused item by item and
 *   nothing is saved; fixed, it checks as "3 to create" and is created;
 * - the civil engineering bundle (17 objects) is checked and created;
 * - pasted again, every object is a conflict; with "Replace existing" ticked it is replaced.
 *
 * The dimensions carry a per-run suffix and are deleted afterwards. The bundle's keys are fixed,
 * so on a tenant where some or all of it already exists the create step imports it with "Replace
 * existing" instead (with an annotation), and the conflict and replace steps still run. Skipped when `demo` is not seeded.
 */

const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const DEMO_ORIGIN = `http://demo.localhost:${WEB_PORT}`;
const TENANT_PASSWORD = process.env['SEED_TENANT_USER_PASSWORD'] ?? 'tenant-local-password';
const DEMO_ADMIN = 'admin@demo.local';

const suffix = Date.now().toString(36);
const DIMENSION_KEYS = [1, 2, 3].map((n) => `e2e_import_${suffix}_${n}`);
const BUNDLE_TEXT = readFileSync(
  resolve(import.meta.dirname, '../docs/examples/civil-engineering/config/bundle.json'),
  'utf8',
);
const BUNDLE_SIZE = 17;

function dimensions(secondField: string): unknown[] {
  const fields = ['category', secondField, 'occurred_at'];
  return DIMENSION_KEYS.map((key, i) => ({
    key,
    name: `Import check ${i + 1}`,
    entityType: 'transaction',
    field: fields[i],
  }));
}

async function signInApi(api: APIRequestContext, email: string): Promise<boolean> {
  const res = await api.post(`${DEMO_ORIGIN}/api/v1/auth/sign-in`, {
    data: { email, password: TENANT_PASSWORD },
  });
  return res.ok();
}

async function signInBrowser(page: Page, email: string): Promise<void> {
  await page.goto(`${DEMO_ORIGIN}/sign-in`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(TENANT_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('signed-in-as')).toContainText(email);
}

/** Navigate and wait for React to hydrate, so typing never races a controlled input. */
async function open(page: Page, path: string): Promise<void> {
  await page.goto(`${DEMO_ORIGIN}${path}`);
  await expect(page.getByTestId('hydrated')).toBeAttached();
}

async function dimensionKeys(api: APIRequestContext): Promise<string[]> {
  const res = await api.get(`${DEMO_ORIGIN}/api/v1/semantic/definitions/dimensions`);
  expect(res.ok(), await res.text()).toBe(true);
  return ((await res.json()) as { key: string }[]).map((d) => d.key);
}

async function check(page: Page): Promise<void> {
  await page.getByTestId('import-check').click();
  await expect(page.getByTestId('import-summary')).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test.describe('configuration import', () => {
  test.setTimeout(120_000);
  let page: Page;

  test.beforeAll(async ({ browser, request }) => {
    test.skip(
      !(await signInApi(request, DEMO_ADMIN)),
      'tenant demo is not seeded: run pnpm demo:seed',
    );
    page = await browser.newPage();
    await signInBrowser(page, DEMO_ADMIN);
  });

  test.afterAll(async () => {
    if (!page) return;
    for (const key of DIMENSION_KEYS)
      await page.request.delete(`${DEMO_ORIGIN}/api/v1/semantic/definitions/dimensions/${key}`);
    await page.close();
  });

  test('the list screens link to the import with their kind chosen', async () => {
    await open(page, '/admin/menus');
    await page.getByTestId('menus-import').click();
    await expect(page).toHaveURL(/\/admin\/import\?kind=menus$/);
    await expect(page.getByTestId('hydrated')).toBeAttached();
    await expect(page.getByTestId('import-kind')).toHaveValue('menus');
  });

  test('an array with a bad second item is refused by item and nothing is saved', async () => {
    await open(page, '/admin/import?kind=dimensions');
    await expect(page.getByTestId('import-kind')).toHaveValue('dimensions');
    await expect(page.getByTestId('import-create')).toBeDisabled();

    await page.getByTestId('import-text').fill('[{"key": ');
    await page.getByTestId('import-check').click();
    await expect(page.getByTestId('import-local-error')).toContainText('Not valid JSON');

    await page
      .getByTestId('import-text')
      .fill(JSON.stringify(dimensions('no_such_field'), null, 2));
    await page.getByTestId('import-check').click();
    const problems = page.getByTestId('import-problems');
    await expect(problems).toBeVisible();
    const second = page.getByTestId('import-row-dimensions-2');
    await expect(second).toContainText('item 2');
    await expect(second).toContainText('field');
    await expect(page.getByTestId('import-row-dimensions-1')).toHaveCount(0);
    await expect(page.getByTestId('import-create')).toBeDisabled();

    const keys = await dimensionKeys(page.request);
    for (const key of DIMENSION_KEYS) expect(keys).not.toContain(key);
  });

  test('fixed, the array checks as three to create and is created', async () => {
    await page.getByTestId('import-text').fill(JSON.stringify(dimensions('counterparty'), null, 2));
    await check(page);
    await expect(page.getByTestId('import-summary')).toContainText('3 to create');
    await expect(page.getByTestId('import-report').locator('tbody tr')).toHaveCount(3);

    // Changing the text after a Check withdraws Create until the next Check.
    await page.getByTestId('import-text').press('End');
    await page.getByTestId('import-text').pressSequentially(' ');
    await expect(page.getByTestId('import-create')).toBeDisabled();
    await check(page);

    await page.getByTestId('import-create').click();
    await expect(page.getByTestId('import-summary')).toContainText('3 created');
    for (const key of DIMENSION_KEYS)
      await expect(page.getByTestId(`import-link-dimensions-${key}`)).toHaveAttribute(
        'href',
        `/admin/semantic/dimensions/${key}`,
      );
    const keys = await dimensionKeys(page.request);
    for (const key of DIMENSION_KEYS) expect(keys).toContain(key);
  });

  test('the civil engineering bundle checks and creates 17 objects', async () => {
    await open(page, '/admin/import');
    await page.getByTestId('import-kind').selectOption('bundle');
    await page.getByTestId('import-text').fill(BUNDLE_TEXT);
    await check(page);

    if ((await page.getByTestId('import-problems').count()) > 0) {
      // An earlier run (or the walkthrough by hand) already created some of these keys. Replace
      // creates the missing ones and replaces the rest, so the next test meets all 17.
      await expect(page.getByTestId('import-problems')).toContainText(/exists/i);
      await page.getByTestId('import-replace').check();
      await check(page);
      await page.getByTestId('import-create').click();
      await expect(page.getByTestId('import-summary')).toContainText(/created|replaced/);
      await expect(page.getByTestId('import-created').locator('li')).toHaveCount(BUNDLE_SIZE);
      test.info().annotations.push({
        type: 'kept-data',
        description: 'part of the bundle already existed; imported with Replace existing',
      });
      return;
    }
    await expect(page.getByTestId('import-summary')).toContainText(`${BUNDLE_SIZE} to create`);
    await page.getByTestId('import-create').click();
    await expect(page.getByTestId('import-summary')).toContainText(`${BUNDLE_SIZE} created`);
    await expect(page.getByTestId('import-created').locator('li')).toHaveCount(BUNDLE_SIZE);
    await expect(page.getByTestId('import-link-entityTypes-cube_test')).toBeVisible();
    await expect(page.getByTestId('import-link-menus-civil')).toHaveAttribute(
      'href',
      '/admin/menus/civil',
    );

    // Pages and menus are saved as drafts only.
    const menu = await page.request.get(`${DEMO_ORIGIN}/api/v1/config/menus/civil?state=draft`);
    expect(menu.ok(), await menu.text()).toBe(true);
    expect(
      ((await menu.json()) as { publishedVersion: number | null }).publishedVersion,
    ).toBeNull();
  });

  test('pasted again, every object conflicts; with Replace ticked they are replaced', async () => {
    await open(page, '/admin/import?kind=bundle');
    await page.getByTestId('import-text').fill(BUNDLE_TEXT);
    await check(page);
    await expect(page.getByTestId('import-problems').locator('tbody tr')).toHaveCount(BUNDLE_SIZE);
    await expect(page.getByTestId('import-problems')).toContainText(/exists/i);
    await expect(page.getByTestId('import-create')).toBeDisabled();

    await page.getByTestId('import-replace').check();
    await check(page);
    await expect(page.getByTestId('import-summary')).toContainText(`${BUNDLE_SIZE} to replace`);
    await page.getByTestId('import-create').click();
    await expect(page.getByTestId('import-summary')).toContainText(`${BUNDLE_SIZE} replaced`);
  });
});
