import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from '@playwright/test';

/**
 * `pnpm screenshots`: the README's screenshots, taken from the running local stack (`pnpm demo`
 * or `pnpm dev` with the demo tenant seeded) into docs/images/. Every shot is a 1440 x 900
 * window at twice the pixel density. Passwords come from .env and are never printed.
 *
 * Pass `--only=<name>` to retake one shot.
 */
const ROOT = resolve(import.meta.dirname, '..');
const OUT = resolve(ROOT, 'docs/images');
process.loadEnvFile(resolve(ROOT, '.env'));

const PORT = process.env['WEB_PORT'] ?? '3000';
const DEMO = `http://demo.localhost:${PORT}`;
const TENANT_PASSWORD = process.env['SEED_TENANT_USER_PASSWORD'] ?? '';
const ONLY = process.argv.find((a) => a.startsWith('--only='))?.slice('--only='.length);

type Theme = 'dark' | 'light';

async function session(
  browser: Browser,
  origin: string,
  email: string,
  password: string,
  theme: Theme,
  viewport = { width: 1440, height: 900 },
): Promise<Page> {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2 });
  const host = new URL(origin).hostname;
  await context.addCookies([{ name: 'tessera-theme', value: theme, domain: host, path: '/' }]);
  const page = await context.newPage();
  await page.goto(`${origin}/sign-in`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'));
  await page.getByRole('button', { name: 'Sign out' }).waitFor();
  return page;
}

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle');
  await page.evaluate('document.fonts.ready');
  // Hide the Next.js development badge so it does not sit on the shots.
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
  await page.waitForTimeout(600);
}

async function shot(page: Page, name: string): Promise<void> {
  await settle(page);
  await page.screenshot({ path: resolve(OUT, `${name}.png`) });
  console.log(`[screenshots] ${name}.png`);
}

const want = (name: string) => !ONLY || ONLY === name;

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const theme of ['dark', 'light'] as const) {
      const name = `portal-dashboard-${theme}`;
      if (!want(name)) continue;
      const page = await session(browser, DEMO, 'viewer@demo.local', TENANT_PASSWORD, theme);
      await page.goto(`${DEMO}/overview`);
      await page.getByRole('heading', { name: 'Overview', level: 1 }).waitFor();
      await settle(page);
      // Frame the figures and charts; the top bar is sticky, so it stays in the shot.
      await page
        .locator('[data-widget-type="kpi_card"]')
        .first()
        .evaluate((el) => {
          const view = el.ownerDocument.defaultView;
          view?.scrollTo(0, el.getBoundingClientRect().top + (view?.scrollY ?? 0) - 96);
        });
      await shot(page, name);
      await page.context().close();
    }

    if (want('portal-phone')) {
      const page = await session(browser, DEMO, 'viewer@demo.local', TENANT_PASSWORD, 'dark', {
        width: 390,
        height: 844,
      });
      await page.goto(`${DEMO}/overview`);
      await page.getByRole('heading', { level: 1 }).waitFor();
      await settle(page);
      // Frame the stacked figures and the first chart rather than the filters.
      await page
        .locator('[data-widget-type="kpi_card"]')
        .nth(1)
        .evaluate((el) => {
          const view = el.ownerDocument.defaultView;
          view?.scrollTo(0, el.getBoundingClientRect().top + (view?.scrollY ?? 0) - 16);
        });
      await shot(page, 'portal-phone');
      await page.context().close();
    }

    const admin = await session(browser, DEMO, 'admin@demo.local', TENANT_PASSWORD, 'dark');
    const open = async (path: string) => {
      await admin.goto(`${DEMO}${path}`);
      await admin.getByTestId('hydrated').waitFor({ state: 'attached' });
    };

    if (want('console-sources')) {
      await open('/admin/sources');
      await shot(admin, 'console-sources');
    }

    if (want('mapping-editor')) {
      await open('/admin/sources');
      await admin.getByRole('link', { name: 'Movements API', exact: true }).click();
      await admin.locator('#mapping').waitFor();
      await settle(admin);
      await admin.locator('#mapping').evaluate((el) => {
        const view = el.ownerDocument.defaultView;
        view?.scrollTo(0, el.getBoundingClientRect().top + (view?.scrollY ?? 0) - 72);
      });
      await shot(admin, 'mapping-editor');
    }

    if (want('entity-type')) {
      await open('/admin/entity-types');
      await admin.getByRole('link', { name: 'transaction', exact: true }).first().click();
      await admin.getByRole('heading', { level: 1 }).waitFor();
      await shot(admin, 'entity-type');
    }

    if (want('semantic-metric')) {
      await open('/admin/semantic');
      await admin.locator('a[href^="/admin/semantic/metrics/"]').first().click();
      await admin.getByRole('heading', { level: 1 }).waitFor();
      await shot(admin, 'semantic-metric');
    }

    if (want('page-builder')) {
      await open('/admin/pages/overview/build');
      await admin.getByTestId('builder').waitFor();
      await shot(admin, 'page-builder');
    }

    if (want('record-lineage')) {
      await open('/admin/records/transaction');
      await admin.getByTestId('record-lineage-open').first().click();
      await admin.getByTestId('record-lineage').waitFor();
      await shot(admin, 'record-lineage');
    }

    if (want('ai-proposal')) {
      await open('/admin/approvals');
      await admin
        .getByRole('link', { name: /spending by counterparty region/ })
        .first()
        .click();
      await admin.getByRole('heading', { level: 1 }).waitFor();
      await shot(admin, 'ai-proposal');
      // The page it proposed, previewed on live data before anything is approved.
      const preview = admin.getByText('with live data, read-only').first();
      await preview.waitFor();
      await settle(admin);
      await preview.evaluate((el) => {
        const view = el.ownerDocument.defaultView;
        view?.scrollTo(0, el.getBoundingClientRect().top + (view?.scrollY ?? 0) - 88);
      });
      await shot(admin, 'ai-proposal-preview');
    }

    if (want('roles')) {
      await open('/admin/roles');
      await admin
        .locator('a[href^="/admin/roles/"]')
        .filter({ hasText: /Analyst|Viewer/ })
        .first()
        .click();
      await admin.getByRole('heading', { level: 1 }).waitFor();
      await shot(admin, 'roles');
    }

    if (want('console-light')) {
      await admin
        .context()
        .addCookies([
          { name: 'tessera-theme', value: 'light', domain: 'demo.localhost', path: '/' },
        ]);
      await open('/admin/entity-types/new');
      await shot(admin, 'console-light');
    }
    await admin.context().close();
  } finally {
    await browser.close();
  }
}

await main();
