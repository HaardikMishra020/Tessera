import { execSync } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Brings the local database to the seeded state the e2e tests expect (R1.3). Needs Docker.
 * Idempotent: migrate applies nothing new, seed resets the seeded accounts.
 */
export default function globalSetup(): void {
  const root = resolve(import.meta.dirname, '..');
  if (!existsSync(resolve(root, '.env')))
    copyFileSync(resolve(root, '.env.example'), resolve(root, '.env'));
  const run = (cmd: string): void => {
    execSync(cmd, { cwd: root, stdio: 'inherit' });
  };
  run('docker compose up -d --wait postgres redis minio');
  run('pnpm db:migrate');
  run('pnpm db:seed');
}
