import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { NextConfig } from 'next';

// The whole monorepo shares one .env at the root; Next.js only reads the app folder's own.
const rootEnv = resolve(process.cwd(), '../../.env');
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const nextConfig: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ['@tessera/ui', '@tessera/widgets', '@tessera/schemas', '@tessera/core'],
};

export default nextConfig;
