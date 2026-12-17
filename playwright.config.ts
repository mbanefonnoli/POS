import { defineConfig } from '@playwright/test';

/**
 * Required test 14 runs against the real hub with the fiscal SIMULATOR.
 * A green run proves the screens and the flow. It proves nothing about a
 * real fiscal device.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,       // one hub, one database
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  /** Boot a hub on a scratch database so every run starts from the same state. */
  webServer: {
    command: 'npx tsx packages/hub/src/main.ts',
    url: 'http://localhost:4100/api/health',
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      PORT: '4100',
      POS_DB: 'e2e/.tmp/e2e.db',
      POS_PAIRING_CODE: '424242',
    },
  },

  use: {
    baseURL: 'http://localhost:4100',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  /**
   * Driven through the Chrome already installed on this machine. Playwright's
   * own browser download is blocked in this environment, and a locally
   * installed Chrome is in any case closer to the tablets this ships on.
   */
  projects: [{ name: 'chrome', use: { browserName: 'chromium', channel: 'chrome' } }],
});
