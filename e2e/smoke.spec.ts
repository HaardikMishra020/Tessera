import { expect, test } from '@playwright/test';

test('web application starts and renders the Tessera heading', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Tessera' })).toBeVisible();
});
