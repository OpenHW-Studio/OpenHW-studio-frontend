// SCRATCH ONLY (untracked, engine §fee2e lane): mirrors playwright.config.js
// but drives system Google Chrome (channel 'chrome') instead of the bundled
// headless_shell, which freezes at page-boot under storm load (§236/§234).
// Repo config untouched. Run with PW_BASE_URL=http://localhost:5199.
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '../tests/e2e',
  fullyParallel: false,
  forbidOnly: false,
  retries: 0,
  workers: 1,
  reporter: 'line',
  use: {
    baseURL: process.env.PW_BASE_URL || 'http://localhost:5199',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium-chrome',
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chrome',
        launchOptions: {
          args: [
            '--no-sandbox',
            '--use-fake-device-for-media-stream',
            '--use-fake-ui-for-media-stream',
          ],
        },
      },
    },
  ],
  webServer: {
    command: 'npm run dev',
    url: process.env.PW_BASE_URL || 'http://localhost:5199',
    reuseExistingServer: true,
    timeout: 180000,
  },
});
