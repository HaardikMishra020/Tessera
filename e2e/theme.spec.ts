import { expect, test, type Page } from '@playwright/test';

/**
 * The theme switch and the phone-width console (Spec 10, R10.6 to R10.8, R10.13). Runs on the
 * seeded `demo` tenant; each test signs in in its own browser context, so cookies never leak
 * between tests or into other specs.
 */

const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const DEMO_ORIGIN = `http://demo.localhost:${WEB_PORT}`;
const PASSWORD = process.env['SEED_TENANT_USER_PASSWORD'] ?? 'tenant-local-password';
const ADMIN = 'admin@demo.local';

async function signIn(page: Page, email: string): Promise<void> {
  await page.goto(`${DEMO_ORIGIN}/sign-in`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'));
}

const theme = (page: Page) => page.locator('html').getAttribute('data-theme');

test.describe('theme', () => {
  test.beforeEach(async ({ request }) => {
    const res = await request.post(`${DEMO_ORIGIN}/api/v1/auth/sign-in`, {
      data: { email: ADMIN, password: PASSWORD },
    });
    test.skip(!res.ok(), 'tenant demo is not seeded: run pnpm demo:seed');
  });

  test('opens dark, switches to light, and remembers it across a reload and a new sign-in', async ({
    page,
  }) => {
    await signIn(page, ADMIN);
    await page.goto(`${DEMO_ORIGIN}/admin/sources`);
    await expect(page.getByTestId('hydrated')).toBeAttached();
    expect(await theme(page)).toBe('dark');

    const toggle = page.getByTestId('theme-switch');
    await expect(toggle).toHaveAccessibleName('Switch to light theme');
    await toggle.click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(toggle).toHaveAccessibleName('Switch to dark theme');

    // The server renders the remembered theme: the first HTML already carries it.
    const html = await (await page.request.get(`${DEMO_ORIGIN}/admin/sources`)).text();
    expect(html).toMatch(/<html[^>]*data-theme="light"/);
    await page.reload();
    expect(await theme(page)).toBe('light');

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
    expect(await theme(page)).toBe('light');
    await signIn(page, ADMIN);
    await expect(page.getByTestId('signed-in-as')).toContainText(ADMIN);
    expect(await theme(page)).toBe('light');

    await page.getByTestId('theme-switch').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  });

  test('marks the current console screen in the grouped sidebar', async ({ page }) => {
    await signIn(page, ADMIN);
    await page.goto(`${DEMO_ORIGIN}/admin/sources`);
    const nav = page.getByRole('navigation', { name: 'Admin sections' });
    await expect(nav.getByRole('link', { name: 'Sources', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    for (const group of ['Data', 'Model', 'Dashboards'])
      await expect(nav.getByText(group, { exact: true })).toBeVisible();
  });

  test('folds the sidebar behind a menu button at phone width, with no sideways scroll', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, ADMIN);
    await page.goto(`${DEMO_ORIGIN}/admin/sources`);
    await expect(page.getByTestId('hydrated')).toBeAttached();
    const nav = page.getByRole('navigation', { name: 'Admin sections' });
    await expect(nav).toBeHidden();

    const menu = page.getByRole('button', { name: /menu/i });
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await menu.click();
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await expect(nav).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(nav).toBeHidden();
    await expect(menu).toBeFocused();

    await menu.click();
    await nav.getByRole('link', { name: 'Records', exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/records/);
    await expect(nav).toBeHidden();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
