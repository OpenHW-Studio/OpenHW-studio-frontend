import { defineConfig, devices } from '@playwright/test';

// TEMP micro:bit-owned stable config: run e2e against a dedicated vite
// preview snapshot (immune to other agents' Vite HMR full-reloads).
export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: 'line',
  use: { baseURL: 'http://127.0.0.1:5186', trace: 'off' },
  projects: [{ name: 'chromium', use: {
    ...devices['Desktop Chrome'],
    launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
  } }],
  webServer: undefined,
});
