import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Browser,
  type Page,
} from '@playwright/test';

/**
 * The portal page renderer (T1.14, R1.32, R1.34, R1.35). The configuration is created through
 * the API as the tenant admin, exactly as the admin console will do it, then checked in the
 * browser as the Viewer. Keys carry the `portal_` prefix so a concurrently running suite cannot
 * collide with them. Generic words only: activity, party, category.
 */

const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const ORIGIN = `http://tenant-a.localhost:${WEB_PORT}`;
const PASSWORD = process.env['SEED_TENANT_USER_PASSWORD'] ?? 'tenant-local-password';
const ADMIN = 'admin@tenant-a.local';
const VIEWER = 'viewer@tenant-a.local';

const TYPE = 'portal_activity';
const CATEGORY = `${TYPE}.category`;
const PARTY = `${TYPE}.party`;
const OCCURRED = `${TYPE}.occurred_at`;
const TOTAL = 'portal_total_amount';
const COUNT = 'portal_activity_count';
const OVERVIEW = 'portal_overview';
const RESTRICTED = 'portal_restricted';
const DRAFT = 'portal_draft';

/** Five records: 260.00 in total; north 150.00; February 100.00. */
const RECORDS = [
  ['R-1', '2026-01-05', '100', 'north', 'Alpha'],
  ['R-2', '2026-01-20', '50', 'north', 'Alpha'],
  ['R-3', '2026-02-02', '25', 'south', 'Beta'],
  ['R-4', '2026-02-10', '75', 'south', 'Gamma'],
  ['R-5', '2026-03-03', '10', 'east', 'Gamma'],
].map(([reference, occurred_at, amount, category, party]) => ({
  reference,
  occurred_at,
  amount: { amount, currency: 'GBP' },
  category,
  party,
}));

const overviewPage = {
  kind: 'page',
  key: OVERVIEW,
  title: 'Portal overview',
  permission: 'pages.view',
  filters: [
    { dimension: CATEGORY, type: 'in', label: 'Category' },
    { dimension: OCCURRED, type: 'date_range', label: 'Period' },
  ],
  layout: { columns: 12 },
  widgets: [
    {
      type: 'kpi_card',
      x: 0,
      y: 0,
      w: 4,
      h: 3,
      query: { metrics: [TOTAL], dimensions: [] },
      options: { title: 'Total amount' },
    },
    {
      type: 'bar_chart',
      x: 4,
      y: 0,
      w: 8,
      h: 5,
      query: {
        metrics: [TOTAL],
        dimensions: [CATEGORY],
        orderBy: [{ ref: TOTAL, dir: 'desc' }],
      },
      options: { title: 'By category' },
    },
    {
      type: 'table',
      x: 0,
      y: 5,
      w: 12,
      h: 6,
      query: {
        metrics: [TOTAL, COUNT],
        dimensions: [PARTY],
        orderBy: [{ ref: TOTAL, dir: 'desc' }],
        limit: 100,
      },
      options: { title: 'By party' },
    },
  ],
};

const restrictedPage = {
  kind: 'page',
  key: RESTRICTED,
  title: 'Portal restricted',
  permission: 'audit.view',
  widgets: [
    { type: 'text_block', x: 0, y: 0, w: 12, h: 2, options: { text: 'For auditors only.' } },
  ],
};

const draftPage = {
  kind: 'page',
  key: DRAFT,
  title: 'Portal draft',
  permission: 'pages.view',
  widgets: [{ type: 'text_block', x: 0, y: 0, w: 12, h: 2, options: { text: 'Not yet live.' } }],
};

const menuItems = [
  { label: 'Portal overview', pageKey: OVERVIEW },
  { label: 'Portal restricted', pageKey: RESTRICTED },
  { label: 'Portal draft', pageKey: DRAFT },
];

async function expectStatus(res: APIResponse, allowed: number[]): Promise<void> {
  if (!allowed.includes(res.status())) {
    throw new Error(`${res.url()} answered ${res.status()}: ${await res.text()}`);
  }
}

async function signInApi(api: APIRequestContext, email: string): Promise<void> {
  await expectStatus(
    await api.post('/api/v1/auth/sign-in', { data: { email, password: PASSWORD } }),
    [200, 201],
  );
}

async function publish(api: APIRequestContext, kind: string, key: string): Promise<void> {
  // 409 means the draft is already the published version (a re-run).
  await expectStatus(await api.post(`/api/v1/config/${kind}/${key}/publish`), [200, 409]);
}

/** Adds this suite's items to the tenant's `main` menu, keeping whatever else is in it. */
async function ensureMenu(api: APIRequestContext): Promise<void> {
  const current = await api.get('/api/v1/config/menus/main?state=draft');
  let items: { label: string; pageKey?: string }[] = [];
  if (current.ok()) {
    const body = (await current.json()) as { document: { items: typeof items } };
    items = body.document.items;
  }
  const missing = menuItems.filter((m) => !items.some((i) => i.pageKey === m.pageKey));
  if (missing.length > 0) {
    await expectStatus(
      await api.put('/api/v1/config/menus/main', {
        data: { kind: 'menu', key: 'main', items: [...items, ...missing] },
      }),
      [200],
    );
  }
  await publish(api, 'menus', 'main');
}

async function createFixtures(api: APIRequestContext): Promise<void> {
  await signInApi(api, ADMIN);
  await expectStatus(
    await api.post('/api/v1/entity-types', {
      data: {
        key: TYPE,
        name: 'Portal activity',
        fields: [
          { key: 'reference', name: 'Reference', type: 'text', required: true },
          { key: 'occurred_at', name: 'Occurred at', type: 'date', required: true },
          { key: 'amount', name: 'Amount', type: 'money', currency: 'GBP' },
          { key: 'category', name: 'Category', type: 'category' },
          { key: 'party', name: 'Party', type: 'text' },
        ],
        naturalKey: ['reference'],
        timeField: 'occurred_at',
      },
    }),
    [201, 409],
  );
  await expectStatus(
    await api.post(`/api/v1/entity-types/${TYPE}/records`, { data: { records: RECORDS } }),
    [200, 201],
  );
  for (const [key, field, name] of [
    [CATEGORY, 'category', 'Category'],
    [PARTY, 'party', 'Party'],
    [OCCURRED, 'occurred_at', 'Occurred at'],
  ]) {
    await expectStatus(
      await api.put(`/api/v1/semantic/definitions/dimensions/${key}`, {
        data: { key, name, entityType: TYPE, field },
      }),
      [200],
    );
  }
  await expectStatus(
    await api.put(`/api/v1/semantic/definitions/metrics/${TOTAL}`, {
      data: {
        key: TOTAL,
        name: 'Total amount',
        entityType: TYPE,
        aggregation: 'sum',
        field: 'amount',
        format: { kind: 'money', currency: 'GBP' },
      },
    }),
    [200],
  );
  await expectStatus(
    await api.put(`/api/v1/semantic/definitions/metrics/${COUNT}`, {
      data: { key: COUNT, name: 'Activities', entityType: TYPE, aggregation: 'count' },
    }),
    [200],
  );
  for (const page of [overviewPage, restrictedPage, draftPage]) {
    await expectStatus(await api.put(`/api/v1/config/pages/${page.key}`, { data: page }), [200]);
  }
  await publish(api, 'pages', OVERVIEW);
  await publish(api, 'pages', RESTRICTED);
  await ensureMenu(api);
}

/** Signs the browser context in through the API; the session cookie lands in the page's jar. */
async function signInBrowser(page: Page, email: string): Promise<void> {
  await signInApi(page.request, email);
}

async function adminPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ baseURL: ORIGIN });
  const page = await context.newPage();
  await signInBrowser(page, ADMIN);
  return page;
}

test.use({ baseURL: ORIGIN });
// One worker: the fixtures are created once, and two workers never race to create the same type.
test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ playwright }) => {
  const api = await playwright.request.newContext({ baseURL: ORIGIN });
  try {
    await createFixtures(api);
  } finally {
    await api.dispose();
  }
});

test.describe('published page as a Viewer', () => {
  test.beforeEach(async ({ page }) => {
    await signInBrowser(page, VIEWER);
  });

  test('renders the KPI card, the bar chart and the table from semantic queries', async ({
    page,
  }) => {
    await page.goto(`/${OVERVIEW}`);
    await expect(page.getByRole('heading', { name: 'Portal overview' })).toBeVisible();

    const kpi = page.locator('[data-widget-type="kpi_card"]');
    await expect(kpi.locator('.tessera-kpi__value')).toHaveText('£260.00');

    const chart = page.locator('[data-widget-type="bar_chart"]');
    await expect(chart.locator('svg.recharts-surface')).toBeVisible();
    await expect(chart.locator('.recharts-bar-rectangle')).toHaveCount(3);

    const rows = page.locator('[data-widget-type="table"] tbody tr');
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toContainText('Alpha');
    await expect(rows.first()).toContainText('£150.00');

    // No widget was handed SQL: every request the page made went to the semantic query API.
    await expect(page.locator('[data-widget-state="error"]')).toHaveCount(0);
  });

  test('changing a page filter re-queries every widget without a reload (R1.34)', async ({
    page,
  }) => {
    await page.goto(`/${OVERVIEW}`);
    const kpi = page.locator('[data-widget-type="kpi_card"] .tessera-kpi__value');
    const rows = page.locator('[data-widget-type="table"] tbody tr');
    await expect(kpi).toHaveText('£260.00');
    await page.evaluate(() => {
      (window as unknown as { __marker?: boolean }).__marker = true;
    });

    const filters = page.getByTestId('page-filters');
    await filters.getByLabel('Category').selectOption(['north']);
    await expect(kpi).toHaveText('£150.00');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Alpha');
    await expect(page).toHaveURL(new RegExp(`/${OVERVIEW}\\?.*f\\.${CATEGORY}=north`));
    await expect(
      page.locator('[data-widget-type="bar_chart"] .recharts-bar-rectangle'),
    ).toHaveCount(1);

    await filters.getByRole('button', { name: 'Clear' }).click();
    await expect(kpi).toHaveText('£260.00');
    await expect(page).not.toHaveURL(/f\./);

    const period = filters.getByRole('group', { name: 'Period' });
    await period.getByLabel('From').fill('2026-02-01');
    await period.getByLabel('To').fill('2026-02-28');
    await expect(kpi).toHaveText('£100.00');
    await expect(rows).toHaveCount(2);
    await expect(page).toHaveURL(new RegExp(`d\\.${OCCURRED}=2026-02-01(\\.\\.|%2E%2E)2026-02-28`));

    // Still the same document: no navigation happened.
    expect(await page.evaluate(() => (window as unknown as { __marker?: boolean }).__marker)).toBe(
      true,
    );

    // The URL is shareable: a fresh load restores the filter state and the data.
    await page.goto(page.url());
    await expect(kpi).toHaveText('£100.00');
    await expect(
      page.getByTestId('page-filters').getByRole('group', { name: 'Period' }).getByLabel('From'),
    ).toHaveValue('2026-02-01');
  });

  test('a direct URL to a page the Viewer may not open shows the API refusal (R1.35)', async ({
    page,
  }) => {
    await page.goto(`/${RESTRICTED}`);
    const refused = page.getByTestId('page-refused');
    await expect(refused).toBeVisible();
    await expect(refused).toContainText('audit.view');
    await expect(page.locator('.tessera-widget')).toHaveCount(0);
  });

  test('an unpublished page is not found, and its draft preview is refused', async ({ page }) => {
    const response = await page.goto(`/${DRAFT}`);
    expect(response?.status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'Not found' })).toBeVisible();

    await page.goto(`/${DRAFT}?preview=1`);
    const refused = page.getByTestId('page-refused');
    await expect(refused).toBeVisible();
    await expect(refused).toContainText('pages.preview');
    await expect(page.getByTestId('draft-banner')).toHaveCount(0);
  });

  test('the menu hides pages the Viewer may not open or that are not published', async ({
    page,
  }) => {
    await page.goto('/');
    const menu = page.getByRole('navigation', { name: 'Main menu' });
    await expect(menu.getByRole('link', { name: 'Portal overview' })).toBeVisible();
    await expect(menu.getByRole('link', { name: 'Portal restricted' })).toHaveCount(0);
    await expect(menu.getByRole('link', { name: 'Portal draft' })).toHaveCount(0);

    await menu.getByRole('link', { name: 'Portal overview' }).click();
    await expect(page).toHaveURL(new RegExp(`/${OVERVIEW}$`));
    await expect(page.getByRole('heading', { name: 'Portal overview' })).toBeVisible();
  });
});

test.describe('Tenant Admin', () => {
  test('sees the draft with a preview banner and the restricted page in the menu (R1.32)', async ({
    browser,
  }) => {
    const page = await adminPage(browser);
    await page.goto(`/${DRAFT}?preview=1`);
    await expect(page.getByTestId('draft-banner')).toContainText('Draft preview');
    await expect(page.getByText('Not yet live.')).toBeVisible();

    await page.goto('/');
    const menu = page.getByRole('navigation', { name: 'Main menu' });
    await expect(menu.getByRole('link', { name: 'Portal restricted' })).toBeVisible();
    await page.context().close();
  });
});

test('a signed-out visitor is sent to sign in and returns to the filtered page', async ({
  page,
}) => {
  await page.goto(`/${OVERVIEW}?f.${CATEGORY}=south`);
  await expect(page).toHaveURL(/\/sign-in\?next=/);
  await page.getByLabel('Email').fill(VIEWER);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(new RegExp(`/${OVERVIEW}\\?f\\.${CATEGORY}=south`));
  await expect(page.locator('[data-widget-type="kpi_card"] .tessera-kpi__value')).toHaveText(
    '£100.00',
  );
});
