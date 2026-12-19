import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * Menus, filter sets and FX rate tables created by form (Spec 09, T9.4, R9.14 to R9.16) on the
 * seeded `demo` tenant: the administrator builds a menu with a child item, a filter set over a
 * seeded dimension and a two-row FX table without typing JSON, saves each, and the JSON tab shows
 * the same document. Keys carry a per-run suffix, and the objects are deleted afterwards, so the
 * spec can run again. Skipped when `demo` is not seeded.
 */

const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const DEMO_ORIGIN = `http://demo.localhost:${WEB_PORT}`;
const TENANT_PASSWORD = process.env['SEED_TENANT_USER_PASSWORD'] ?? 'tenant-local-password';
const DEMO_ADMIN = 'admin@demo.local';

const suffix = Date.now().toString(36);
const MENU_KEY = `e2e_menu_${suffix}`;
const FILTER_SET_KEY = `e2e_filters_${suffix}`;
const FX_KEY = `e2e_fx_${suffix}`;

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

/** The document the JSON tab shows. */
async function jsonTab(page: Page): Promise<unknown> {
  await page.getByTestId('config-editor-tab-json').click();
  return JSON.parse(await page.getByTestId('config-editor-text').inputValue()) as unknown;
}

test.describe.configure({ mode: 'serial' });

test.describe('configuration object forms', () => {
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
    for (const path of [
      `menus/${MENU_KEY}`,
      `filter-sets/${FILTER_SET_KEY}`,
      `fx-rates/${FX_KEY}`,
    ]) {
      await page.request.delete(`${DEMO_ORIGIN}/api/v1/config/${path}`);
    }
    await page.close();
  });

  test('a menu with a child item, built by form', async () => {
    await open(page, '/admin/menus/new');
    await expect(page.getByTestId('config-editor-tab-form')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.getByTestId('menu-key').fill(MENU_KEY);
    await page.getByTestId('menu-item-0-label').fill('Reports');
    await page.getByTestId('menu-item-0-add-child').click();
    await page.getByTestId('menu-item-0-child-0-label').fill('Overview');
    await page.getByTestId('menu-item-0-child-0-page').selectOption('overview');
    await page.getByTestId('menu-item-0-child-0-permission').fill('pages.view');
    await page.getByTestId('menu-add-item').click();
    await page.getByTestId('menu-item-1-label').fill('By region');
    await page.getByTestId('menu-item-1-page').selectOption('by_region');

    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/menus/${MENU_KEY}$`));
    await expect(page.getByTestId('config-versions')).toContainText('Draft version 1');
    await expect(page.getByTestId('menu-key')).toHaveValue(MENU_KEY);

    expect(await jsonTab(page)).toEqual({
      kind: 'menu',
      key: MENU_KEY,
      items: [
        {
          label: 'Reports',
          children: [{ label: 'Overview', pageKey: 'overview', permission: 'pages.view' }],
        },
        { label: 'By region', pageKey: 'by_region' },
      ],
    });
  });

  test('a filter set over a seeded dimension, built by form', async () => {
    await open(page, '/admin/filter-sets/new');
    await page.getByTestId('filter-set-key').fill(FILTER_SET_KEY);
    await page.getByTestId('filter-set-name').fill('Spending filters');
    await page.getByTestId('filter-0-dimension').selectOption('transaction.category');
    await page.getByTestId('filter-0-type').selectOption('in');
    await page.getByTestId('filter-0-label').fill('Category');
    await page.getByTestId('filter-0-default').fill('["food", "travel"]');
    await page.getByTestId('filter-set-add-filter').click();
    await page.getByTestId('filter-1-dimension').selectOption('transaction.occurred_at');
    await page.getByTestId('filter-1-type').selectOption('date_range');
    await page.getByTestId('filter-1-label').fill('Date');

    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/filter-sets/${FILTER_SET_KEY}$`));
    await expect(page.getByTestId('config-versions')).toContainText('Draft version 1');

    expect(await jsonTab(page)).toEqual({
      kind: 'filter_set',
      key: FILTER_SET_KEY,
      name: 'Spending filters',
      filters: [
        {
          dimension: 'transaction.category',
          type: 'in',
          label: 'Category',
          default: ['food', 'travel'],
        },
        { dimension: 'transaction.occurred_at', type: 'date_range', label: 'Date' },
      ],
    });
  });

  test('an FX rate table with two rows, built by form', async () => {
    await open(page, '/admin/fx-rates/new');
    await page.getByTestId('fx-key').fill(FX_KEY);
    await page.getByTestId('fx-name').fill('Test rates');
    await page.getByTestId('fx-base-currency').fill('GBP');
    await page.getByTestId('fx-rate-0-currency').fill('EUR');
    await page.getByTestId('fx-rate-0-valid-from').fill('2026-01-01');
    await page.getByTestId('fx-rate-0-rate').fill('0.85');
    await page.getByTestId('fx-add-rate').click();
    // A new row repeats the previous row's valid-from date.
    await expect(page.getByTestId('fx-rate-1-valid-from')).toHaveValue('2026-01-01');
    await page.getByTestId('fx-rate-1-currency').fill('USD');
    await page.getByTestId('fx-rate-1-rate').fill('0.79');

    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page).toHaveURL(new RegExp(`/admin/fx-rates/${FX_KEY}$`));
    await expect(page.getByTestId('config-versions')).toContainText('Draft version 1');

    expect(await jsonTab(page)).toEqual({
      kind: 'fx_rates',
      key: FX_KEY,
      name: 'Test rates',
      baseCurrency: 'GBP',
      rates: [
        { currency: 'EUR', validFrom: '2026-01-01', rate: '0.85' },
        { currency: 'USD', validFrom: '2026-01-01', rate: '0.79' },
      ],
    });
  });

  test('a refused rate is shown beside its cell', async () => {
    await open(page, `/admin/fx-rates/${FX_KEY}`);
    await page.getByTestId('fx-rate-1-rate').fill('0');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByTestId('fx-rate-1-rate-error')).toBeVisible();
    await expect(page.getByTestId('api-error')).toContainText('rates.1.rate');
  });
});
