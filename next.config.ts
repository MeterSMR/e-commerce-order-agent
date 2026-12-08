import type { NextConfig } from 'next';

const config: NextConfig = {
  devIndicators: false,
  serverExternalPackages: ['undici'],
  outputFileTracingIncludes: { '/api/agent/*': ['./data/runtime/*.json'] },
};
export default config;
