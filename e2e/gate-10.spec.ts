import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execSync } from 'node:child_process';
import { expect, test, type Browser, type Page } from '@playwright/test';

/**
 * The Spec 10 gate (docs/specs/10-ui-refresh.md, section 2) on the seeded `demo` tenant, with the
 * evidence a person reviews before ticking the gate written into docs/specs/evidence/10/ when
 * GATE_EVIDENCE=1 (set by `pnpm gate:10`). Without the variable every assertion and screenshot
 * still runs, into the Playwright output folder, so `pnpm test:e2e` never rewrites the evidence.
 *
 * 1. Console, dark: the grouped sidebar with the current screen marked, and five screens.
 * 2. Console, light: the same five screens after the switch, remembered across a reload.
 * 3. Portal, both themes: the Viewer's two demo pages in the spacious mood.
 * 4. Phone width (390 px): the console's Sources screen with the sidebar folded and opened, and
 *    the portal's first page; neither scrolls sideways.
 * 5. The token contrast report, from apps/web/app/tokens.test.ts.
 */

const ROOT = resolve(import.meta.dirname, '..');
const WRITE_EVIDENCE = process.env['GATE_EVIDENCE'] === '1';
const EVIDENCE_DIR = resolve(ROOT, 'docs/specs/evidence/10');
const OUTPUT_DIR = WRITE_EVIDENCE ? EVIDENCE_DIR : resolve(ROOT, 'test-results/gate-10');
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const DEMO_ORIGIN = `http://demo.localhost:${WEB_PORT}`;
const PASSWORD = process.env['SEED_TENANT_USER_PASSWORD'] ?? 'tenant-local-password';
const ADMIN = 'admin@demo.local';
const VIEWER = 'viewer@demo.local';

const CONSOLE_SCREENS: [file: string, path: string, title: string][] = [
  ['sources', '/admin/sources', 'Sources'],
  ['entity-type-form', '/admin/entity-types/new', 'Entity type form'],
  ['metric-form', '/admin/semantic/metrics/new', 'Metric form'],
  ['import', '/admin/import', 'Import'],
  ['audit-log', '/admin/audit', 'Audit log'],
];
const PORTAL_PAGES: [file: string, path: string, title: string][] = [
  ['portal-overview', '/overview', 'Overview'],
  ['portal-by-region', '/by_region', 'By region'],
];

const shots: { section: string; title: string; file: string }[] = [];

async function signIn(browser: Browser, email: string, viewport = DESKTOP): Promise<Page> {
  const page = await browser.newPage({ viewport });
  await page.goto(`${DEMO_ORIGIN}/sign-in`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'));
  return page;
}

async function shoot(page: Page, section: string, file: string, title: string): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: resolve(OUTPUT_DIR, `${file}.png`), fullPage: true });
  shots.push({ section, title, file: `${file}.png` });
}

async function openConsole(page: Page, path: string): Promise<void> {
  await page.goto(`${DEMO_ORIGIN}${path}`);
  await expect(page.getByTestId('hydrated')).toBeAttached();
}

async function setTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  const html = page.locator('html');
  if ((await html.getAttribute('data-theme')) !== theme)
    await page.getByTestId('theme-switch').click();
  await expect(html).toHaveAttribute('data-theme', theme);
}

async function noSidewaysScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, 'the page scrolls sideways').toBeLessThanOrEqual(0);
}

test.describe.configure({ mode: 'serial' });

test.describe('Gate 10: UI refresh', () => {
  test.setTimeout(240_000);

  test.beforeAll(async ({ request }) => {
    const res = await request.post(`${DEMO_ORIGIN}/api/v1/auth/sign-in`, {
      data: { email: ADMIN, password: PASSWORD },
    });
    test.skip(!res.ok(), 'tenant demo is not seeded: run pnpm demo:seed');
    mkdirSync(OUTPUT_DIR, { recursive: true });
  });

  test('1 and 2. the console in dark, then light', async ({ browser }) => {
    const page = await signIn(browser, ADMIN);
    await openConsole(page, '/admin/sources');
    expect(await page.locator('html').getAttribute('data-theme')).toBe('dark');
    const nav = page.getByRole('navigation', { name: 'Admin sections' });
    await expect(nav.getByRole('link', { name: 'Sources', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    for (const group of ['Data', 'Model', 'Dashboards', 'Access', 'AI', 'Settings'])
      await expect(nav.getByText(group, { exact: true })).toBeVisible();

    for (const theme of ['dark', 'light'] as const) {
      await openConsole(page, '/admin/sources');
      await setTheme(page, theme);
      for (const [file, path, title] of CONSOLE_SCREENS) {
        await openConsole(page, path);
        expect(await page.locator('html').getAttribute('data-theme')).toBe(theme);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await shoot(page, `Console, ${theme}`, `console-${file}-${theme}`, title);
      }
    }
    await page.reload();
    expect(await page.locator('html').getAttribute('data-theme')).toBe('light');
    await setTheme(page, 'dark');
    await page.close();
  });

  test('3. the portal in both themes', async ({ browser }) => {
    const page = await signIn(browser, VIEWER);
    for (const theme of ['dark', 'light'] as const) {
      for (const [file, path, title] of PORTAL_PAGES) {
        await page.goto(`${DEMO_ORIGIN}${path}`);
        await setTheme(page, theme);
        await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible();
        await expect(page.getByTestId('theme-switch')).toBeVisible();
        await page.waitForLoadState('networkidle');
        await shoot(page, `Portal, ${theme}`, `${file}-${theme}`, title);
      }
    }
    await setTheme(page, 'dark');
    await page.close();
  });

  test('4. phone width', async ({ browser }) => {
    const admin = await signIn(browser, ADMIN, PHONE);
    await openConsole(admin, '/admin/sources');
    const nav = admin.getByRole('navigation', { name: 'Admin sections' });
    await expect(nav).toBeHidden();
    await noSidewaysScroll(admin);
    await shoot(admin, 'Phone width', 'phone-console-sources', 'Sources, sidebar folded');
    await admin.getByRole('button', { name: /menu/i }).click();
    await expect(nav).toBeVisible();
    await shoot(admin, 'Phone width', 'phone-console-menu', 'Sources, menu open');
    await admin.close();

    const viewer = await signIn(browser, VIEWER, PHONE);
    await viewer.goto(`${DEMO_ORIGIN}/overview`);
    await expect(viewer.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible();
    await viewer.waitForLoadState('networkidle');
    await noSidewaysScroll(viewer);
    await shoot(viewer, 'Phone width', 'phone-portal-overview', 'Portal overview');
    await viewer.close();
  });

  test.afterAll(() => {
    if (!WRITE_EVIDENCE) return;
    // The contrast report: the token test's own run, one line per checked pair.
    const report = execSync('pnpm exec vitest run apps/web/app/tokens.test.ts --reporter=verbose', {
      cwd: ROOT,
      encoding: 'utf8',
    })
      .split('\n')
      .filter((l) => /✓|×|Tests/.test(l))
      .map((l) => l.trim());
    writeFileSync(resolve(OUTPUT_DIR, 'contrast.txt'), `${report.join('\n')}\n`);

    const sections = [...new Set(shots.map((s) => s.section))];
    const lines = [
      '# Gate 10 evidence',
      '',
      `Run on ${new Date().toISOString()} on tenant \`demo\` as ${ADMIN} (console) and ${VIEWER} (portal); ${
        process.env['GATE_FRESH'] === '1'
          ? 'fresh database (`pnpm gate:10`)'
          : 'kept data (`--keep-data`)'
      }. Written by \`e2e/gate-10.spec.ts\`. The contrast report is [contrast.txt](contrast.txt).`,
      '',
      ...sections.flatMap((section) => [
        `## ${section}`,
        '',
        ...shots
          .filter((s) => s.section === section)
          .flatMap((s) => [`### ${s.title}`, '', `![${s.title}](${s.file})`, '']),
      ]),
    ];
    writeFileSync(resolve(OUTPUT_DIR, 'README.md'), lines.join('\n'));
  });
});
