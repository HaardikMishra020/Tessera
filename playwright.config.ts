import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';

if (existsSync('.env')) process.loadEnvFile('.env');

/** Web port; set WEB_PORT when another checkout already serves 3000 on this machine. */
const WEB_PORT = process.env['WEB_PORT'] ?? '3000';

/**
 * End-to-end tests run against the web app, the API and the worker started from source, on top of the local
 * docker-compose Postgres, migrated and seeded by e2e/global-setup.ts. Tenants are addressed as
 * `<slug>.localhost`, which browsers resolve to loopback without any hosts-file entry.
 */
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  reporter: process.env['CI'] ? 'github' : 'list',
  globalSetup: './e2e/global-setup.ts',
  use: { baseURL: `http://tenant-a.localhost:${WEB_PORT}`, trace: 'on-first-retry' },
  webServer: [
    {
      command: 'pnpm --filter @tessera/api dev',
      url: `http://localhost:${process.env['API_PORT'] ?? '4000'}/api/v1/health`,
      reuseExistingServer: !process.env['CI'],
      timeout: 120_000,
      // The assistant suites answer from the recorded fixtures, never a real model (Spec 06).
      env: { AI_PROVIDER: 'fake' },
    },
    {
      command: `pnpm --filter @tessera/web exec next dev --port ${WEB_PORT}`,
      url: `http://localhost:${WEB_PORT}/healthz`,
      reuseExistingServer: !process.env['CI'],
      timeout: 180_000,
    },
    {
      // Uploads become records only when the worker runs the parse job (gate-01 waits for it).
      command: 'pnpm --filter @tessera/worker dev',
      url: `http://localhost:${process.env['WORKER_PORT'] ?? '4001'}/healthz`,
      reuseExistingServer: !process.env['CI'],
      timeout: 120_000,
      env: { AI_PROVIDER: 'fake' },
    },
  ],
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
