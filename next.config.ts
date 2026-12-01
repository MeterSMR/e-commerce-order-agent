import type { NextConfig } from 'next';

const config: NextConfig = {
  devIndicators: false,
  outputFileTracingIncludes: { '/api/agent/*': ['./data/runtime/*.json'] },
};
export default config;
