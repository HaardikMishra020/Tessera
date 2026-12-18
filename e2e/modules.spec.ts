import { expect, test, type APIResponse, type Browser, type Page } from '@playwright/test';

/**
 * Modules per tenant in the admin console and the portal (Spec 06, T6.2; R6.2 to R6.4). A tenant
 * admin enables the first customer module the deployment loads on the Modules screen, sees its
 * pages seeded as drafts, publishes one and finds it in the portal menu and its widget types in the
 * builder palette; after disabling the module the menu entry, the page and the palette entries are
 * gone. The tenant's own `main` menu is published first, so the entry reaches the portal through
 * the module's menu appended to it. The suite creates its own tenant per run, so the first enable always seeds and no other
 * suite's menu changes. It needs a customer module in TESSERA_MODULES (for example
 * `@tessera/demo-insights`) and skips with that reason when none is loaded.
 */

const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const PLATFORM = `http://admin.localhost:${WEB_PORT}`;
const PLATFORM_EMAIL = process.env['SEED_PLATFORM_ADMIN_EMAIL'] ?? 'admin@tessera.local';
const PLATFORM_PASSWORD = process.env['SEED_PLATFORM_ADMIN_PASSWORD'] ?? 'admin-local-password';
const suffix = Date.now().toString(36);
const SLUG = `modules-${suffix}`;
const ORIGIN = `http://${SLUG}.localhost:${WEB_PORT}`;
const ADMIN_EMAIL = `admin@${SLUG}.local`;
const ADMIN_PASSWORD = `modules-${suffix}-password`;

interface ModuleBody {
  key: string;
  name: string;
  platform: boolean;
  enabled: boolean;
  contributes: { widgetTypes: string[]; pages: string[]; menus: string[] };
}

async function expectStatus(res: APIResponse, allowed: number[]): Promise<void> {
  if (!allowed.includes(res.status()))
    throw new Error(`${res.url()} answered ${res.status()}: ${await res.text()}`);
}

/** The platform administrator creates this run's tenant with its first Tenant Admin. */
async function createTenant(browser: Browser): Promise<void> {
  const context = await browser.newContext({ baseURL: PLATFORM });
  try {
    const api = context.request;
    await expectStatus(
      await api.post('/api/v1/auth/platform/sign-in', {
        data: { email: PLATFORM_EMAIL, password: PLATFORM_PASSWORD },
      }),
      [200, 201],
    );
    await expectStatus(
      await api.post('/api/v1/platform/tenants', {
        data: {
          slug: SLUG,
          name: `Modules ${suffix}`,
          adminEmail: ADMIN_EMAIL,
          adminPassword: ADMIN_PASSWORD,
        },
      }),
      [200, 201],
    );
  } finally {
    await context.close();
  }
}

/** Navigate and wait for React to hydrate, so a click never races the client bundle. */
async function open(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.getByTestId('hydrated')).toBeAttached();
}

test.describe.serial('modules per tenant', () => {
  test.setTimeout(120_000);
  let page: Page;
  let module: ModuleBody | undefined;

  test.beforeAll(async ({ browser }) => {
    await createTenant(browser);
    const context = await browser.newContext({ baseURL: ORIGIN });
    page = await context.newPage();
    await expectStatus(
      await page.request.post('/api/v1/auth/sign-in', {
        data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
      }),
      [200, 201],
    );
    // The tenant's own main menu: the portal shows it, and enabled modules' menus after it.
    const main = { kind: 'menu', key: 'main', items: [{ label: 'Help' }] };
    await expectStatus(await page.request.put('/api/v1/config/menus/main', { data: main }), [200]);
    await expectStatus(await page.request.post('/api/v1/config/menus/main/publish'), [200]);
    const res = await page.request.get('/api/v1/modules');
    await expectStatus(res, [200]);
    module = ((await res.json()) as ModuleBody[]).find(
      (m) => !m.platform && m.contributes.pages.length > 0,
    );
  });
  test.afterAll(async () => {
    await page?.context().close();
  });

  test('the Modules screen lists the modules with platform modules always on', async () => {
    await open(page, '/admin/modules');
    await expect(page.getByRole('link', { name: 'Modules' })).toBeVisible();
    await expect(page.getByTestId('module-list')).toBeVisible();
    await expect(page.getByTestId('module-platform_bi-platform')).toBeVisible();
    await expect(page.getByTestId('module-platform_bi-always-on')).toBeVisible();
  });

  test('enabling a module seeds its pages as drafts and offers its widget types', async () => {
    test.skip(
      !module,
      'No customer module with a page is loaded: list one (such as @tessera/demo-insights, in .env.example) in TESSERA_MODULES',
    );
    if (!module) return;
    const pageKey = module.contributes.pages[0] ?? '';

    await open(page, '/admin/modules');
    await expect(page.getByTestId(`module-${module.key}-state`)).toHaveText('Disabled');
    await page.getByTestId(`module-${module.key}-enable`).click();
    await expect(page.getByTestId(`module-${module.key}-status`)).toContainText('is enabled');
    const seeded = page.getByTestId(`module-${module.key}-seeded`);
    await expect(seeded).toContainText('Seeded as drafts');
    await expect(seeded.getByRole('link', { name: pageKey })).toHaveAttribute(
      'href',
      `/admin/pages/${pageKey}`,
    );
    await expect(page.getByTestId(`module-${module.key}-state`)).toHaveText('Enabled');

    // A draft only: the portal does not list it until it is published.
    const draft = await page.request.get(`/api/v1/config/pages/${pageKey}?state=draft`);
    await expectStatus(draft, [200]);
    expect(((await draft.json()) as { publishedVersion: number | null }).publishedVersion).toBe(
      null,
    );

    await open(page, `/admin/pages/${pageKey}/build`);
    for (const type of module.contributes.widgetTypes)
      await expect(page.getByTestId(`builder-palette-${type}`)).toBeVisible();

    await expectStatus(await page.request.post(`/api/v1/config/pages/${pageKey}/publish`), [200]);
    for (const menuKey of module.contributes.menus)
      await expectStatus(await page.request.post(`/api/v1/config/menus/${menuKey}/publish`), [200]);
    await page.goto('/');
    await expect(page.locator(`header a[href="/${pageKey}"]`)).toBeVisible();
  });

  test('disabling hides its page, menu entry and widget types and keeps the data', async () => {
    test.skip(!module, 'No customer module with a page is loaded');
    if (!module) return;
    const pageKey = module.contributes.pages[0] ?? '';

    await open(page, '/admin/modules');
    page.once('dialog', (dialog) => {
      expect(dialog.message()).toContain('data and configuration are kept');
      void dialog.accept();
    });
    await page.getByTestId(`module-${module.key}-disable`).click();
    await expect(page.getByTestId(`module-${module.key}-state`)).toHaveText('Disabled');

    await page.goto('/');
    await expect(page.locator(`header a[href="/${pageKey}"]`)).toHaveCount(0);
    const published = await page.request.get(`/api/v1/config/pages/${pageKey}`);
    expect(published.status()).toBe(404);

    // The draft is kept for administrators; the module's widget types leave the palette.
    await open(page, `/admin/pages/${pageKey}/build`);
    await expect(page.getByTestId('builder-palette')).toBeVisible();
    for (const type of module.contributes.widgetTypes)
      await expect(page.getByTestId(`builder-palette-${type}`)).toHaveCount(0);
  });
});
