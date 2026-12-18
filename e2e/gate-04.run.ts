import { execSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * `pnpm gate:04`: the Spec 04 gate on a fresh local environment. Tears the docker-compose stack
 * down with its volumes (skip with `--keep-data`), brings it up, migrates, seeds the platform and
 * the `demo` tenant, runs `e2e/gate-04.spec.ts` on one worker with GATE_EVIDENCE=1 (the spec
 * writes evidence only then) and says where the evidence landed. Playwright starts the API, the
 * web app and the worker itself (playwright.config.ts) and reuses ones already running.
 *
 * The builder needs no live source, so unlike `pnpm gate:02` no REST stand-in is started: the
 * seed serves its fixtures itself while it runs, and the gate reads only what the seed wrote.
 */
const root = resolve(import.meta.dirname, '..');
const keepData = process.argv.includes('--keep-data');
const evidence = resolve(root, 'docs/specs/evidence/04');
const envFile = resolve(root, '.env');

function run(command: string): void {
  console.log(`\n[gate:04] ${command}`);
  execSync(command, { cwd: root, stdio: 'inherit' });
}

if (!existsSync(envFile)) copyFileSync(resolve(root, '.env.example'), envFile);
process.loadEnvFile(envFile);

const started = Date.now();
if (keepData) console.log('[gate:04] --keep-data: keeping the existing containers and volumes');
else run('docker compose down -v');
run('docker compose up -d --wait');
run('pnpm db:migrate');
run('pnpm db:seed');
run('pnpm demo:seed');

console.log('\n[gate:04] pnpm exec playwright test e2e/gate-04.spec.ts --workers=1');
execSync('pnpm exec playwright test e2e/gate-04.spec.ts --workers=1', {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, GATE_EVIDENCE: '1' },
});

const minutes = ((Date.now() - started) / 60_000).toFixed(1);
console.log(`\n[gate:04] passed in ${minutes} min. Evidence: ${evidence}`);
console.log(
  '[gate:04] Review README.md, query-log.md, page-document.json and the screenshots there, then tick the gate in PROGRESS.md.',
);
