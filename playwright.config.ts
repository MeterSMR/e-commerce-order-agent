import { existsSync } from 'node:fs';
import { defineConfig } from '@playwright/test';
import { loadEnvConfig } from '@next/env';

loadEnvConfig(process.cwd());
const live = process.argv.some(arg => arg === '--project=live' || arg === 'live');
const port = live ? 3342 : 3341;
const serve = existsSync('.next/BUILD_ID') ? 'start' : 'dev';
const baseURL = 'http://127.0.0.1:' + port;
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
  (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);

export default defineConfig({
  testDir: './tests/e2e',
  workers: 1,
  retries: 0,
  timeout: live ? 600_000 : 45_000,
  expect: { timeout: live ? 65_000 : 8_000 },
  use: { baseURL, viewport: { width: 1280, height: 800 }, launchOptions: { executablePath } },
  projects: [
    { name: 'offline', testMatch: 'ui-flow.spec.ts' },
    { name: 'live', testMatch: 'live-smoke.spec.ts', repeatEach: 3 },
  ],
  webServer: live && !process.env.OPENAI_API_KEY ? undefined : {
    command: 'npm run ' + serve + ' -- --hostname 127.0.0.1 --port ' + port,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
    env: live ? { NEXT_TELEMETRY_DISABLED: '1', ENABLE_TRACE_LOG: 'true', TRACE_INCLUDE_RAW_USER_TEXT: 'false', TRACE_DIR: process.env.TRACE_DIR || 'evidence/traces' }
      : { NEXT_TELEMETRY_DISABLED: '1', OPENAI_API_KEY: '', ENABLE_TRACE_LOG: 'false' },
  },
});
