import { execSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * `pnpm gate:06`: the Spec 06 gate on a fresh local environment. Tears the docker-compose stack
 * down with its volumes (skip with `--keep-data`), brings it up, migrates, seeds the platform and
 * the `demo` tenant, then runs `e2e/gate-06.spec.ts` on one worker with GATE_EVIDENCE=1 (the spec
 * writes evidence only then) and says where the evidence landed. Playwright starts the API, the
 * web app and the worker itself (playwright.config.ts) and reuses ones already running.
 *
 * AI provider: Playwright starts the API and the worker with `AI_PROVIDER=fake` unless
 * `E2E_AI_PROVIDER` is set, and the gate's requests are the recorded instructions of
 * packages/ai/fixtures/assistant-demo.json, so by default the gate runs on the recorded fixtures.
 * `E2E_AI_PROVIDER=anthropic pnpm gate:06` runs it against a live model (credentials from `.env`
 * or an `ant auth login` profile); the spec then loosens the assertions that depend on the
 * recorded content and the evidence README records the provider and model that answered. An API
 * already running is reused with whatever provider it was started with: stop it first.
 *
 * `demo_insights` must be listed in TESSERA_MODULES (it is in `.env.example`). The gate leaves it
 * disabled for tenant `demo` at the end, with its page and menu kept.
 */
const root = resolve(import.meta.dirname, '..');
const keepData = process.argv.includes('--keep-data');
const evidence = resolve(root, 'docs/specs/evidence/06');
const envFile = resolve(root, '.env');

function run(command: string): void {
  console.log(`\n[gate:06] ${command}`);
  execSync(command, { cwd: root, stdio: 'inherit' });
}

if (!existsSync(envFile)) copyFileSync(resolve(root, '.env.example'), envFile);
process.loadEnvFile(envFile);
if (!(process.env['TESSERA_MODULES'] ?? '').includes('@tessera/demo-insights'))
  throw new Error(
    'list @tessera/demo-insights in TESSERA_MODULES (.env) so the gate can enable it',
  );
const provider = process.env['E2E_AI_PROVIDER'] ?? 'fake';

const started = Date.now();
if (keepData) console.log('[gate:06] --keep-data: keeping the existing containers and volumes');
else run('docker compose down -v');
run('docker compose up -d --wait');
run('pnpm db:migrate');
run('pnpm db:seed');
run('pnpm demo:seed');

mkdirSync(evidence, { recursive: true });
console.log(
  `\n[gate:06] pnpm exec playwright test e2e/gate-06.spec.ts --workers=1 (AI provider: ${provider})`,
);
execSync('pnpm exec playwright test e2e/gate-06.spec.ts --workers=1', {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, GATE_EVIDENCE: '1', ...(keepData ? {} : { GATE_FRESH: '1' }) },
});

const minutes = ((Date.now() - started) / 60_000).toFixed(1);
console.log(`\n[gate:06] passed in ${minutes} min. Evidence: ${evidence}`);
console.log(
  '[gate:06] Review README.md, the proposal JSON, page-history.json, audit-rows.json and the screenshots there, then tick the gate in PROGRESS.md.',
);
