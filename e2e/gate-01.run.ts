import { execSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * `pnpm gate:01`: the Spec 01 gate on a fresh local environment. Tears the docker-compose stack
 * down with its volumes (skip with `--keep-data`), brings it up, migrates and seeds, runs
 * `e2e/gate-01.spec.ts` on one worker and says where the evidence landed. Playwright starts the
 * API, the web app and the worker itself (playwright.config.ts) and reuses ones already running.
 */
const root = resolve(import.meta.dirname, '..');
const keepData = process.argv.includes('--keep-data');
const evidence = resolve(root, 'docs/specs/evidence/01');

function run(command: string): void {
  console.log(`\n[gate:01] ${command}`);
  execSync(command, { cwd: root, stdio: 'inherit' });
}

if (!existsSync(resolve(root, '.env')))
  copyFileSync(resolve(root, '.env.example'), resolve(root, '.env'));

const started = Date.now();
if (keepData) console.log('[gate:01] --keep-data: keeping the existing containers and volumes');
else run('docker compose down -v');
run('docker compose up -d --wait');
run('pnpm db:migrate');
run('pnpm db:seed');
run('pnpm exec playwright test e2e/gate-01.spec.ts --workers=1');

const minutes = ((Date.now() - started) / 60_000).toFixed(1);
console.log(`\n[gate:01] passed in ${minutes} min. Evidence: ${evidence}`);
console.log(
  '[gate:01] Review README.md, query-log.md and the screenshots there, then tick the gate in PROGRESS.md.',
);
