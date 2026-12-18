import { expect, test, type Page } from '@playwright/test';

/**
 * Onboarding checklist (Spec 05, T5.3, R5.1 to R5.4): a platform administrator creates a fresh
 * tenant through the existing provisioning form, opens its Onboarding page from the confirmation,
 * sees few of the eight steps done, marks step 6 not needed and sees the progress move; the tenant
 * list then links the same progress. The slug carries a per-run suffix so runs never collide.
 */
const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const ADMIN = `http://admin.localhost:${WEB_PORT}`;
const ADMIN_EMAIL = process.env['SEED_PLATFORM_ADMIN_EMAIL'] ?? 'admin@tessera.local';
const ADMIN_PASSWORD = process.env['SEED_PLATFORM_ADMIN_PASSWORD'] ?? 'admin-local-password';
const slug = `onb-${Date.now().toString(36)}`;

async function open(page: Page, path: string): Promise<void> {
  await page.goto(`${ADMIN}${path}`);
  await expect(page.getByTestId('hydrated')).toBeAttached();
}

async function completed(page: Page): Promise<number> {
  const text = (await page.getByTestId('onboarding-progress').textContent()) ?? '';
  const match = /(\d+) of 8 steps complete/.exec(text);
  if (!match) throw new Error(`unexpected progress text: ${text}`);
  return Number(match[1]);
}

test('a fresh tenant onboarding checklist tracks step 6 marked not needed', async ({ page }) => {
  test.setTimeout(90_000);
  await open(page, '/');
  await page.getByLabel('Email').fill(ADMIN_EMAIL);
  await page.getByLabel('Password').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('tenant-list')).toBeVisible();

  const form = page.getByTestId('create-tenant-form');
  await form.getByLabel(/^Slug/).fill(slug);
  await form.getByLabel('Name', { exact: true }).fill(`Onboarding ${slug}`);
  await form.getByLabel('First administrator email').fill(`admin@${slug}.local`);
  await form.getByLabel(/First administrator password/).fill('onboarding-password');
  await form.getByRole('button', { name: 'Create tenant' }).click();
  await expect(page.getByTestId('create-tenant-status')).toContainText(`(${slug})`);

  await page.getByTestId('create-tenant-onboarding').click();
  await expect(page).toHaveURL(/\/admin\/onboarding$/);
  await expect(page.getByTestId('acting-tenant')).toContainText(`(${slug})`);
  await expect(page.getByTestId('onboarding-steps').locator('tbody tr')).toHaveCount(8);
  await expect(page.getByTestId('onboarding-step-tenant')).toHaveAttribute('data-status', 'done');
  await expect(page.getByTestId('onboarding-step-modules')).toHaveAttribute('data-status', 'todo');
  const before = await completed(page);
  expect(before).toBeLessThanOrEqual(2);

  await page.getByTestId('onboarding-not-needed-modules').click();
  await expect(page.getByTestId('onboarding-step-modules')).toHaveAttribute(
    'data-status',
    'not_needed',
  );
  await expect(page.getByTestId('onboarding-progress')).toContainText(
    `${before + 1} of 8 steps complete`,
  );

  // The platform tenant list shows the same progress and opens the checklist again.
  await open(page, '/admin');
  const link = page.getByTestId(`onboarding-open-${slug}`);
  await expect(link).toHaveText(`${before + 1} of 8`);
  await link.click();
  await expect(page).toHaveURL(/\/admin\/onboarding$/);
  await expect(page.getByTestId('onboarding-step-modules')).toHaveAttribute(
    'data-status',
    'not_needed',
  );
});
