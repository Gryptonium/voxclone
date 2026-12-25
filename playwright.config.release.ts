import { defineConfig } from '@playwright/test';

/**
 * Release-verification config: runs the same happy-path E2E against an
 * ALREADY-RUNNING packaged VoxClone build (the v1.1.0 portable exe serving
 * localhost:3116 with bundled engines), instead of a `next dev` server.
 *
 * Run with: npx playwright test --config=playwright.config.release.ts
 */
export default defineConfig({
  testDir: './tests/e2e',
  timeout: 180_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:3116',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    navigationTimeout: 60_000,
  },
  webServer: {
    // Release verification never starts a dev server: the packaged exe on
    // :3116 must already be serving (reuseExistingServer with a URL that is
    // expected to respond — the run fails fast if the release build is down).
    command: 'npm run dev',
    url: 'http://localhost:3116',
    reuseExistingServer: true,
    timeout: 10_000,
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
