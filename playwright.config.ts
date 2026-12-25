import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  // The happy path includes real Pocket TTS synthesis (~15-40s) plus dev-server
  // cold compiles of deep routes (/api/generations/[id], audio serving,
  // /history). 60s was marginal and flaked when compile order shifted; 180s
  // covers worst-case cold start without masking real failures.
  timeout: 180_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    // Cold `next dev` first-compile can exceed the 30s default on CI runners.
    navigationTimeout: 60_000,
  },
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:3000',
    reuseExistingServer: true,
    timeout: 120_000,
    // Pin the port: an ambient PORT=0 in the environment makes `next dev`
    // bind a random port and the health check against :3000 times out.
    env: { PORT: '3000' },
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
