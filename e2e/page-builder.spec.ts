import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * The page builder (Spec 04, T4.3) end to end on the seeded `demo` tenant: the tenant's
 * administrator creates a page from blank with a KPI card (total amount), a bar chart (records by
 * category, highest first, top 5) and a table (total amount by region, through the relation),
 * adds a category page filter, saves, publishes and adds the page to the menu, all without
 * touching JSON. The Viewer then opens the page in the portal, sees the three widgets render and
 * the menu entry, and filters it by category.
 *
 * Re-runnable: each run builds a page under a fresh key; pages and menu entries left by earlier
 * runs (key prefix below) are removed before the run starts. Skipped when `demo` is not seeded.
 */

const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const DEMO_ORIGIN = `http://demo.localhost:${WEB_PORT}`;
const TENANT_PASSWORD = process.env['SEED_TENANT_USER_PASSWORD'] ?? 'tenant-local-password';
const DEMO_ADMIN = 'admin@demo.local';
const DEMO_VIEWER = 'viewer@demo.local';
const VIEWPORT = { width: 1440, height: 900 };

const KEY_PREFIX = 'e2e_builder_';
const PAGE_KEY = `${KEY_PREFIX}${Date.now().toString(36)}`;
const PAGE_TITLE = `Builder check ${PAGE_KEY.slice(KEY_PREFIX.length)}`;
const MENU_KEY = 'main';

interface ConfigView {
  key: string;
  draftVersion: number;
  publishedVersion: number | null;
  document: unknown;
}

interface MenuItemView {
  label: string;
  pageKey?: string;
  children?: MenuItemView[];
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

function withoutEarlierRuns(items: readonly MenuItemView[]): MenuItemView[] {
  return items
    .filter((item) => !item.pageKey?.startsWith(KEY_PREFIX))
    .map((item) =>
      item.children ? { ...item, children: withoutEarlierRuns(item.children) } : item,
    );
}

/** Removes the menu entries and pages earlier runs of this spec left behind. */
async function removeEarlierRuns(api: APIRequestContext): Promise<void> {
  const menuRes = await api.get(`${DEMO_ORIGIN}/api/v1/config/menus/${MENU_KEY}?state=draft`);
  if (menuRes.ok()) {
    const menu = (await menuRes.json()) as ConfigView;
    const document = menu.document as { kind: 'menu'; key: string; items: MenuItemView[] };
    const items = withoutEarlierRuns(document.items);
    if (JSON.stringify(items) !== JSON.stringify(document.items)) {
      const saved = await api.put(
        `${DEMO_ORIGIN}/api/v1/config/menus/${MENU_KEY}?version=${menu.draftVersion}`,
        { data: { ...document, items } },
      );
      expect(saved.ok(), await saved.text()).toBe(true);
      const published = await api.post(`${DEMO_ORIGIN}/api/v1/config/menus/${MENU_KEY}/publish`);
      expect(published.ok(), await published.text()).toBe(true);
    }
  }
  const pagesRes = await api.get(`${DEMO_ORIGIN}/api/v1/config/pages`);
  expect(pagesRes.ok()).toBe(true);
  for (const page of (await pagesRes.json()) as ConfigView[]) {
    if (!page.key.startsWith(KEY_PREFIX)) continue;
    const deleted = await api.delete(`${DEMO_ORIGIN}/api/v1/config/pages/${page.key}`);
    expect(deleted.ok(), await deleted.text()).toBe(true);
  }
}

test.describe.configure({ mode: 'serial' });

test.describe('page builder', () => {
  test.beforeAll(async ({ request }) => {
    test.skip(
      !(await signInApi(request, DEMO_ADMIN)),
      'tenant demo is not seeded: run pnpm demo:seed',
    );
    await removeEarlierRuns(request);
  });

  test('the administrator builds, saves, publishes and adds a page to the menu', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: VIEWPORT });
    const page = await context.newPage();
    await signInBrowser(page, DEMO_ADMIN);

    await page.goto(`${DEMO_ORIGIN}/admin/pages/new/build`);
    await page.getByTestId('builder-new-key').fill(PAGE_KEY);
    await page.getByTestId('builder-new-title').fill(PAGE_TITLE);
    await page.getByTestId('builder-new-start').click();
    await expect(page.getByTestId('builder-canvas')).toBeVisible();

    // KPI card: one metric.
    await page.getByTestId('builder-palette-kpi_card').click();
    await expect(page.getByTestId('builder-widget-0')).toHaveAttribute('data-selected', 'true');
    await page.getByTestId('builder-query-metric').selectOption('total_amount');
    await page.getByTestId('builder-widget-title').fill('Total amount');
    await page.getByTestId('builder-widget-title').press('Enter');
    await expect(page.getByTestId('builder-widget-0').locator('.tessera-kpi__value')).toBeVisible();

    // Bar chart: records by category, highest first, top 5.
    await page.getByTestId('builder-palette-bar_chart').click();
    await expect(page.getByTestId('builder-widget-1')).toHaveAttribute('data-selected', 'true');
    await page.getByTestId('builder-query-metric-record_count').check();
    await page.getByTestId('builder-query-dimension').selectOption('transaction.category');
    await page.getByTestId('builder-query-sort-add').click();
    await expect(page.getByTestId('builder-query-sort-0-ref')).toHaveValue('record_count');
    await page.getByTestId('builder-query-sort-0-dir').selectOption('desc');
    await page.getByTestId('builder-query-limit').fill('5');
    await page.getByTestId('builder-query-limit').press('Tab');
    await page.getByTestId('builder-widget-title').fill('Records by category');
    await page.getByTestId('builder-widget-title').press('Enter');

    // Table: total amount by region, a dimension reached through a relation.
    await page.getByTestId('builder-palette-table').click();
    await expect(page.getByTestId('builder-widget-2')).toHaveAttribute('data-selected', 'true');
    await page.getByTestId('builder-query-metric-total_amount').check();
    await page.getByTestId('builder-query-dimension-party.region').check();
    await page.getByTestId('builder-widget-title').fill('By region');
    await page.getByTestId('builder-widget-title').press('Enter');

    // A category filter for the whole page.
    await page.getByTestId('builder-page-settings').click();
    await page.getByTestId('builder-page-filter-add').click();
    await page.getByTestId('builder-page-filter-0-dimension').selectOption('transaction.category');
    await expect(page.getByTestId('builder-page-filter-0-type')).toHaveValue('in');
    await expect(page.getByTestId('builder-preview-filters')).toBeVisible();

    // The live preview renders every widget without an error.
    const canvas = page.getByTestId('builder-canvas');
    await expect
      .poll(() => canvas.locator('[data-widget-type="bar_chart"] .recharts-bar-rectangle').count())
      .toBeGreaterThan(0);
    await expect
      .poll(() => canvas.locator('[data-widget-type="table"] tbody tr').count())
      .toBeGreaterThan(0);
    await expect(canvas.locator('[data-widget-state="placeholder"]')).toHaveCount(0);

    // The document holds the queries the builder assembled.
    const document = JSON.parse(
      (await page.getByTestId('builder-json-document').textContent()) ?? '{}',
    ) as { widgets: { type: string; query?: unknown }[]; filters: unknown[] };
    expect(document.widgets.map((w) => [w.type, w.query])).toEqual([
      ['kpi_card', { metrics: ['total_amount'], dimensions: [], filters: [] }],
      [
        'bar_chart',
        {
          metrics: ['record_count'],
          dimensions: ['transaction.category'],
          filters: [],
          orderBy: [{ ref: 'record_count', dir: 'desc' }],
          limit: 5,
        },
      ],
      ['table', { metrics: ['total_amount'], dimensions: ['party.region'], filters: [] }],
    ]);
    expect(document.filters).toEqual([
      { dimension: 'transaction.category', type: 'in', label: 'Category' },
    ]);

    await page.getByTestId('builder-save').click();
    await expect(page.getByTestId('builder-notice')).toHaveText('Saved draft version 1.');
    await expect(page.getByTestId('builder-dirty')).toHaveAttribute('data-dirty', 'false');
    await expect(page).toHaveURL(new RegExp(`/admin/pages/${PAGE_KEY}/build$`));

    await page.getByTestId('builder-publish').click();
    await expect(page.getByTestId('builder-notice')).toContainText('Published version');

    await page.getByTestId('builder-menu-open').click();
    await expect(page.getByTestId('builder-menu-dialog')).toBeVisible();
    await expect(page.getByTestId('builder-menu-label')).toHaveValue(PAGE_TITLE);
    await page.getByTestId('builder-menu-confirm').click();
    await expect(page.getByTestId('builder-notice')).toHaveText(
      'Added to the menu and published the menu.',
    );
    await context.close();
  });

  test('the Viewer opens the published page from the menu and sees its widgets', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: VIEWPORT, baseURL: DEMO_ORIGIN });
    const page = await context.newPage();
    await signInBrowser(page, DEMO_VIEWER);
    await page.goto('/');
    const menu = page.getByRole('navigation', { name: 'Main menu' });
    await menu.getByRole('link', { name: PAGE_TITLE }).click();
    await expect(page).toHaveURL(new RegExp(`/${PAGE_KEY}$`));
    await expect(page.getByRole('heading', { level: 1, name: PAGE_TITLE })).toBeVisible();

    await expect(page.locator('[data-widget-type="kpi_card"] .tessera-kpi__value')).toHaveText(
      /\d/,
    );
    await expect
      .poll(() => page.locator('[data-widget-type="bar_chart"] .recharts-bar-rectangle').count())
      .toBeGreaterThan(0);
    await expect
      .poll(() => page.locator('[data-widget-type="table"] tbody tr').count())
      .toBeGreaterThan(0);
    await expect(page.locator('[data-widget-state="error"]')).toHaveCount(0);
    const category = page.getByTestId('page-filters').getByLabel('Category');
    await expect(category).toBeVisible();
    await expect.poll(() => category.locator('option').count()).toBeGreaterThan(0);
    const first = await category.locator('option').first().getAttribute('value');
    expect(first).toBeTruthy();
    await category.selectOption(first ?? '');
    await expect(page).toHaveURL(/f\.transaction\.category=/);
    await expect(page.locator('[data-widget-state="error"]')).toHaveCount(0);
    await context.close();
  });
});
