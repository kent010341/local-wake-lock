import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  timeout: 20_000,
  workers: 4, // more browsers starting at once can exceed the timeout
  reporter: 'list',
  // Full Chromium in new headless mode: the headless shell lacks Wake Lock / Picture-in-Picture support.
  use: { ...devices['Desktop Chrome'], channel: 'chromium', locale: 'en-US', trace: 'retain-on-failure' },
});
