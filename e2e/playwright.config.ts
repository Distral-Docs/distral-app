import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests against a running Distral server, normally the Docker
 * container CI builds. Point them at it with:
 *   E2E_BASE_URL=http://127.0.0.1:3333 E2E_ADMIN_PASSWORD=... npm run e2e
 */
export default defineConfig({
  testDir: './tests',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]] : 'list',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3333',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
