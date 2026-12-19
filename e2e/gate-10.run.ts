import { execSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * `pnpm gate:10`: the Spec 10 gate on a fresh local environment. Tears the docker-compose stack
 * down with its volumes (skip with `--keep-data`), brings it up, migrates, seeds the platform and
 * the `demo` tenant, then runs `e2e/gate-10.spec.ts` on one worker with GATE_EVIDENCE=1 (the spec
 * writes evidence only then) and says where the evidence landed. Playwright starts the API, the
 * web app and the worker itself (playwright.config.ts) and reuses ones already running.
 *
 * The gate takes screenshots of the console and the portal in both themes and at phone width,
 * and writes the token contrast report (from apps/web/app/tokens.test.ts) next to them.
 */
const root = resolve(import.meta.dirname, '..');
const keepData = process.argv.includes('--keep-data');
const evidence = resolve(root, 'docs/specs/evidence/10');
const envFile = resolve(root, '.env');

function run(command: string): void {
  console.log(`\n[gate:10] ${command}`);
  execSync(command, { cwd: root, stdio: 'inherit' });
}

if (!existsSync(envFile)) copyFileSync(resolve(root, '.env.example'), envFile);
process.loadEnvFile(envFile);

const started = Date.now();
if (keepData) console.log('[gate:10] --keep-data: keeping the existing containers and volumes');
else run('docker compose down -v');
run('docker compose up -d --wait');
run('pnpm db:migrate');
run('pnpm db:seed');
run('pnpm demo:seed');

mkdirSync(evidence, { recursive: true });
console.log('\n[gate:10] pnpm exec playwright test e2e/gate-10.spec.ts --workers=1');
execSync('pnpm exec playwright test e2e/gate-10.spec.ts --workers=1', {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, GATE_EVIDENCE: '1', ...(keepData ? {} : { GATE_FRESH: '1' }) },
});

const minutes = ((Date.now() - started) / 60_000).toFixed(1);
console.log(`\n[gate:10] passed in ${minutes} min. Evidence: ${evidence}`);
