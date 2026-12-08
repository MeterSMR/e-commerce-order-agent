import { existsSync } from 'node:fs';
import { defineConfig, type PlaywrightTestConfig } from '@playwright/test';
import { loadEnvConfig } from '@next/env';
import { getModelConfig } from './src/lib/model-config';

loadEnvConfig(process.cwd());
const serve = existsSync('.next/BUILD_ID') ? 'start' : 'dev';
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
  (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
const url = (port: number) => 'http://127.0.0.1:' + port;
const offlinePort = 3341;
const livePort = 3342;

function server(port: number, env: Record<string, string>) {
  return {
    command: 'npm run ' + serve + ' -- --hostname 127.0.0.1 --port ' + port,
    url: url(port), reuseExistingServer: false, timeout: 120_000,
    env: { NEXT_TELEMETRY_DISABLED: '1', ...env },
  };
}

const selectedProjects = process.argv.flatMap((arg, index) =>
  arg === '--project' ? [process.argv[index + 1]] : arg.startsWith('--project=') ? [arg.slice(10)] : []);
const selected = (name: string) => selectedProjects.length === 0 || selectedProjects.includes(name);
const webServer: NonNullable<PlaywrightTestConfig['webServer']> = [];
if (selected('offline')) {
  webServer.push(server(offlinePort, { ARK_API_KEY: '', OPENAI_API_KEY: '', ENABLE_TRACE_LOG: 'false' }));
}
if (selected('live') && getModelConfig().apiKey?.trim()) {
  webServer.push(server(livePort, { ENABLE_TRACE_LOG: 'true', TRACE_INCLUDE_RAW_USER_TEXT: 'false',
    TRACE_DIR: process.env.TRACE_DIR || 'evidence/traces' }));
}

export default defineConfig({
  testDir: './tests/e2e', workers: 1, retries: 0,
  use: { viewport: { width: 1280, height: 800 }, launchOptions: { executablePath } },
  projects: [
    { name: 'offline', testMatch: 'ui-flow.spec.ts', timeout: 45_000, expect: { timeout: 8_000 },
      use: { baseURL: url(offlinePort) } },
    { name: 'live', testMatch: 'live-smoke.spec.ts', repeatEach: 3, timeout: 600_000,
      expect: { timeout: 65_000 }, use: { baseURL: url(livePort) } },
  ],
  webServer,
});
