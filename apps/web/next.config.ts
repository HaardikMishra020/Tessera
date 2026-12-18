import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { NextConfig } from 'next';

// The whole monorepo shares one .env at the root; Next.js only reads the app folder's own.
const rootEnv = resolve(process.cwd(), '../../.env');
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

/**
 * Workspace packages are consumed as TypeScript source, so Next.js transpiles every `@tessera/*`
 * dependency of this app: the core packages and the module packages whose web entries the
 * generated module index imports (docs/adr/0011).
 */
const ownDependencies = (
  JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
  }
).dependencies;
const workspacePackages = Object.keys(ownDependencies ?? {}).filter((name) =>
  name.startsWith('@tessera/'),
);

const nextConfig: NextConfig = {
  reactStrictMode: true,
  transpilePackages: [...new Set(['@tessera/ui', '@tessera/core', ...workspacePackages])],
};

export default nextConfig;
