import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ['@tessera/ui', '@tessera/widgets', '@tessera/schemas', '@tessera/core'],
};

export default nextConfig;
