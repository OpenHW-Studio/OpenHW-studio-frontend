import { defineConfig, devices } from '@playwright/test';

// Stable config for the esp32sc cells: point at a static `vite preview` of a
// built dist so another agent's source edits cannot HMR-reload the page
// mid-run. Override with SC_BASE_URL (default: the dev server on 5173).
export default defineConfig({
  testDir: '.',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'line',
  use: {
    baseURL: process.env.SC_BASE_URL || 'http://localhost:5173',
    trace: 'off',
    ...devices['Desktop Chrome'],
    launchOptions: {
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    },
  },
});
