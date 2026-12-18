import { execSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * `pnpm gate:03`: the Spec 03 gate on a fresh local environment. Tears the docker-compose stack
 * down with its volumes (skip with `--keep-data`), brings it up, migrates, seeds the platform and
 * the `demo` tenant (which uploads and parses the three demo statements, R3.26), runs
 * `e2e/gate-03.spec.ts` on one worker with GATE_EVIDENCE=1 (the spec writes evidence only then)
 * and says where the evidence landed. Playwright starts the API, the web app and the worker itself
 * (playwright.config.ts) and reuses ones already running.
 *
 * The AI provider is the one `.env` names in `AI_PROVIDER` (`fake` when unset, so a gate run never
 * calls a paid model by accident). The seed gets it as `AI_PROVIDER`, and Playwright, which
 * otherwise forces the fake provider on the servers it starts, gets it as `E2E_AI_PROVIDER`; the
 * evidence states which provider and model ran. Servers that are already running keep their own
 * provider: stop them first when switching.
 */
const root = resolve(import.meta.dirname, '..');
const keepData = process.argv.includes('--keep-data');
const evidence = resolve(root, 'docs/specs/evidence/03');
const envFile = resolve(root, '.env');

function run(command: string, env: NodeJS.ProcessEnv = process.env): void {
  console.log(`\n[gate:03] ${command}`);
  execSync(command, { cwd: root, stdio: 'inherit', env });
}

if (!existsSync(envFile)) copyFileSync(resolve(root, '.env.example'), envFile);
process.loadEnvFile(envFile);
const provider = process.env['AI_PROVIDER']?.trim() || 'fake';
const env: NodeJS.ProcessEnv = { ...process.env, AI_PROVIDER: provider };
console.log(`[gate:03] AI provider: ${provider}`);
if (provider === 'groq' && !process.env['GROQ_API_KEY']?.trim())
  console.warn('[gate:03] AI_PROVIDER is groq but GROQ_API_KEY is empty: the seed will not parse');

const started = Date.now();
if (keepData) console.log('[gate:03] --keep-data: keeping the existing containers and volumes');
else run('docker compose down -v');
run('docker compose up -d --wait');
run('pnpm db:migrate');
run('pnpm db:seed');
run('pnpm demo:seed', env);

console.log('\n[gate:03] pnpm exec playwright test e2e/gate-03.spec.ts --workers=1');
execSync('pnpm exec playwright test e2e/gate-03.spec.ts --workers=1', {
  cwd: root,
  stdio: 'inherit',
  env: { ...env, E2E_AI_PROVIDER: provider, GATE_EVIDENCE: '1' },
});

const minutes = ((Date.now() - started) / 60_000).toFixed(1);
console.log(
  `\n[gate:03] passed in ${minutes} min with the ${provider} provider. Evidence: ${evidence}`,
);
console.log(
  '[gate:03] Review README.md and the screenshots there, then tick the gate in PROGRESS.md.',
);
