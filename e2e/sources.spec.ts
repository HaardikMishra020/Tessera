import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/**
 * Admin console sources screens (Spec 02, T2.8, R2.16) against the REST stand-in and the local
 * Postgres. Tenant A's administrator signs in on the tenant host, creates a REST source through
 * the wizard (connector, generated configuration form, test connection, schedule), runs it, waits
 * for the worker to land the run, maps it to the transaction type, previews, saves, replays, and
 * deletes the source. A second test drives the Postgres connector's test connection through the
 * same form with a good and a wrong connection string.
 */
const WEB_PORT = process.env['WEB_PORT'] ?? '3000';
const ORIGIN = `http://tenant-a.localhost:${WEB_PORT}`;
const ADMIN_EMAIL = 'admin@tenant-a.local';
const TENANT_PASSWORD = process.env['SEED_TENANT_USER_PASSWORD'] ?? 'tenant-local-password';
const DATABASE_URL =
  process.env['DATABASE_URL'] ?? 'postgres://tessera:tessera@localhost:5435/tessera';
const ROOT = resolve(import.meta.dirname, '..');
const suffix = Date.now().toString(36);
const sourceName = `Movements ${suffix}`;

async function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => done(port));
    });
  });
}

/** Starts `tooling/demo-server` on a free port and waits for its health route. */
async function startDemoServer(): Promise<{ child: ChildProcess; url: string }> {
  const port = await freePort();
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', resolve(ROOT, 'tooling/demo-server/src/main.ts')],
    {
      cwd: ROOT,
      env: { ...process.env, DEMO_SERVER_PORT: String(port) },
      stdio: 'ignore',
    },
  );
  const url = `http://localhost:${port}`;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/healthz`);
      if (res.ok) return { child, url };
    } catch {
      // not listening yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill();
  throw new Error('demo server did not start');
}

async function open(page: Page, path: string): Promise<void> {
  await page.goto(`${ORIGIN}${path}`);
  await expect(page.getByTestId('hydrated')).toBeAttached();
}

async function signIn(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/sign-in?next=/admin/sources`);
  await page.getByLabel('Email').fill(ADMIN_EMAIL);
  await page.getByLabel('Password').fill(TENANT_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByTestId('signed-in-as')).toContainText(ADMIN_EMAIL);
}

async function ensureArchetypeType(page: Page, archetype: string): Promise<void> {
  await open(page, '/admin/entity-types');
  await expect(page.getByTestId('entity-type-list')).toBeVisible();
  if ((await page.getByTestId(`entity-type-${archetype}`).count()) > 0) return;
  await open(page, '/admin/entity-types/new');
  // Choosing an archetype fills the empty key, name and fields from it (Spec 09, R9.7).
  await page.getByTestId('entity-type-archetype').selectOption(archetype);
  await expect(page.getByTestId('entity-type-key')).toHaveValue(archetype);
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/entity-types/${archetype}$`));
}

const movementMapping = {
  kind: 'mapping',
  entityType: 'transaction',
  skipRows: 0,
  columns: [
    { source: 'reference', target: 'reference', transforms: [{ op: 'trim' }] },
    {
      source: 'occurred_at',
      target: 'occurred_at',
      transforms: [{ op: 'parse_date', format: 'yyyy-MM-dd' }],
    },
    {
      // amount and currency are two fields but one money value: "6247.24 EUR".
      source: 'amount',
      target: 'amount',
      transforms: [{ op: 'trim' }, { op: 'concat', columns: ['currency'], separator: ' ' }],
    },
    { source: 'category', target: 'category', transforms: [{ op: 'trim' }, { op: 'lower' }] },
  ],
  locale: { decimal: '.', dateFormat: 'yyyy-MM-dd', timezone: 'UTC', currency: 'GBP' },
};

test.describe.serial('sources: REST stand-in end to end', () => {
  test.setTimeout(180_000);
  let page: Page;
  let demo: { child: ChildProcess; url: string };
  let sourceId: string;

  test.beforeAll(async ({ browser }) => {
    demo = await startDemoServer();
    page = await browser.newPage();
    await signIn(page);
  });
  test.afterAll(async () => {
    await page?.close();
    demo?.child.kill();
  });

  test('lists the sources section and its empty or existing table', async () => {
    await open(page, '/admin/sources');
    await expect(page.getByTestId('sources-table')).toBeVisible();
    await expect(page.getByTestId('source-new')).toBeVisible();
  });

  test('creates a REST source through the wizard with a tested configuration and a schedule', async () => {
    await open(page, '/admin/sources/new');
    await page.getByTestId('connector-card-rest_api').click();
    await expect(page.getByTestId('source-config-form')).toBeVisible();

    await page.getByTestId('source-name').fill(sourceName);
    await page.getByTestId('source-field-url').fill(`${demo.url}/api/movements`);
    await page.getByTestId('source-field-recordsPath').fill('items');
    await page.getByTestId('source-field-idField').fill('id');
    await page.getByTestId('source-field-pagination.kind').selectOption('page');
    await page.getByTestId('source-field-pagination.param').fill('page');
    await page.getByTestId('source-field-pagination.sizeParam').fill('size');
    await page.getByTestId('source-field-pagination.size').fill('100');

    // The JSON view shows the same document the form built.
    await page.getByTestId('source-config-view-json').click();
    await expect(page.getByTestId('source-config-json')).toHaveValue(/"sizeParam": "size"/);
    await page.getByTestId('source-config-view-form').click();

    await page.getByTestId('source-test').click();
    const result = page.getByTestId('source-test-result');
    await expect(result).toContainText('HTTP 200');
    await expect(result).toHaveAttribute('data-ok', 'true');

    await page.getByTestId('source-next').click();
    await page.getByTestId('source-schedule-kind').selectOption('interval');
    await page.getByTestId('source-schedule-every').selectOption('15');
    await page.getByTestId('source-save').click();

    await expect(page).toHaveURL(/\/admin\/sources\/[0-9a-f-]{36}$/);
    sourceId = page.url().split('/').pop() ?? '';
    await expect(page.getByTestId('hydrated')).toBeAttached();
    await expect(page.getByTestId('source-title')).toHaveText(sourceName);
    await expect(
      page.getByTestId('source-header').getByTestId('source-schedule-summary'),
    ).toHaveText('Every 15 min');
    // Unknown until a run lands; creating a job scheduler makes BullMQ fire one run at once, and
    // under load the worker can finish it against the stand-in before this page renders.
    await expect(page.getByTestId('source-header').getByTestId('source-health')).toHaveText(
      /^(Unknown|Healthy)$/,
    );
  });

  test('runs the source now and the worker lands a succeeded run with fetched records', async () => {
    // Saving the schedule makes BullMQ fire one run at once; a "Run now" that overlaps it is
    // correctly skipped as already running, so wait for that run to finish first.
    await expect
      .poll(
        async () => {
          const res = await page.request.get(`${ORIGIN}/api/v1/sources/${sourceId}/runs?limit=10`);
          if (!res.ok()) return 'unreadable';
          const runs = (await res.json()) as { status: string }[];
          if (runs.length === 0) return 'none yet';
          return runs.some((r) => r.status === 'running') ? 'running' : 'settled';
        },
        { timeout: 90_000 },
      )
      .toBe('settled');
    await open(page, `/admin/sources/${sourceId}`);
    await page.getByTestId('source-run-now').click();
    await expect(page.getByTestId('source-run-now-status')).toContainText('Run queued');
    const firstRow = page.getByTestId('source-runs-table').locator('tbody tr').first();
    await expect(firstRow).toHaveAttribute('data-testid', /^run-row-/);
    await expect(firstRow.getByTestId('run-status')).toHaveText('succeeded', { timeout: 90_000 });
    const fetched = Number(await firstRow.getByTestId('run-fetched').textContent());
    expect(fetched).toBeGreaterThan(0);
    // No mapping yet: the run is marked as awaiting one.
    await expect(firstRow).toContainText('awaiting a mapping');
  });

  test('changes the schedule from the source page', async () => {
    await page.getByTestId('source-schedule-every').selectOption('5');
    await page.getByTestId('source-schedule-save').click();
    await expect(page.getByTestId('source-schedule-status')).toContainText('Every 5 min');
  });

  test('maps the run to the transaction type, previews, saves and replays', async () => {
    await ensureArchetypeType(page, 'party');
    await ensureArchetypeType(page, 'item');
    await ensureArchetypeType(page, 'transaction');

    await open(page, `/admin/sources/${sourceId}`);
    await page.getByTestId('source-mapping-entity-type').selectOption('transaction');
    // The section loads the sample columns from the latest run; the source select then offers them.
    await expect(page.getByTestId('mapping-source-reference')).toBeVisible();
    await expect(
      page
        .getByTestId('mapping-source-reference')
        .locator('option', { hasText: 'reference' })
        .first(),
    ).toBeAttached();

    await page.getByTestId('mapping-view-json').click();
    await page.getByTestId('mapping-text').fill(JSON.stringify(movementMapping, null, 2));
    await page.getByTestId('mapping-preview').click();
    await expect(page.getByTestId('mapping-preview-summary')).toContainText('rows previewed');
    expect(await page.getByTestId('preview-row').count()).toBeGreaterThan(0);
    await expect(page.getByTestId('preview-row').first()).toContainText('MV-');

    await page.getByTestId('mapping-save').click();
    await expect(page.getByTestId('mapping-status')).toContainText('Saved mapping version 1');

    await page
      .getByTestId(/^run-replay-/)
      .first()
      .click();
    await expect(page.getByTestId('run-replay-status')).toContainText('Replay queued');
  });

  test('lists the source with its schedule and health, then deletes it', async () => {
    await open(page, '/admin/sources');
    const row = page.getByTestId(`source-row-${sourceId}`);
    await expect(row).toContainText(sourceName);
    await expect(row.getByTestId('source-schedule-summary')).toHaveText('Every 5 min');
    await expect(row.getByTestId('source-health')).toHaveText('Healthy');

    await open(page, `/admin/sources/${sourceId}`);
    page.once('dialog', (dialog) => void dialog.accept());
    await page.getByTestId('source-delete').click();
    await expect(page).toHaveURL(/\/admin\/sources$/);
    await expect(page.getByTestId('hydrated')).toBeAttached();
    await expect(page.getByTestId(`source-row-${sourceId}`)).toHaveCount(0);
  });
});

test.describe('sources: Postgres connector test connection', () => {
  test.setTimeout(90_000);

  test('reports success for a readable table and a failure without the connection string', async ({
    browser,
  }) => {
    const page = await browser.newPage();
    await signIn(page);
    await open(page, '/admin/sources/new');
    await page.getByTestId('connector-card-postgres').click();
    await expect(page.getByTestId('source-config-form')).toBeVisible();

    const connection = page.getByTestId('source-field-connectionString');
    await expect(connection).toHaveAttribute('type', 'password');
    await connection.fill(DATABASE_URL);
    await expect(page.getByTestId('source-field-mode.kind')).toHaveValue('table');
    await page.getByTestId('source-field-mode.table').fill('tenants');
    await page.getByTestId('source-test').click();
    const result = page.getByTestId('source-test-result');
    await expect(result).toContainText('Connected to');
    await expect(result).toHaveAttribute('data-ok', 'true');

    const wrong = DATABASE_URL.replace(/:\/\/([^:]+):[^@]+@/, '://$1:wrong-password-e2e@');
    await connection.fill(wrong);
    await page.getByTestId('source-test').click();
    await expect(result).toContainText('Authentication failed');
    await expect(result).toHaveAttribute('data-ok', 'false');
    const text = (await result.textContent()) ?? '';
    expect(text).not.toContain('wrong-password-e2e');
    expect(text).not.toContain('postgres://');
    await page.close();
  });
});
