import { defineConfig, devices } from '@playwright/test';

/**
 * Where `npm run demo:preview` serves the built site for the tests. Not Vite's default, 4173,
 * which Troupe's demo uses, so a Troupe preview left running isn't mistaken for this one.
 */
const PORT = 4174;
const BASE_URL = `http://localhost:${String(PORT)}/`;

// The built demo in Chromium. `npm run test:e2e` builds it first.
export default defineConfig({
  testDir: 'e2e',
  forbidOnly: process.env.CI !== undefined,
  retries: 0,
  reporter: process.env.CI === undefined ? 'list' : [['list'], ['github']],
  use: { baseURL: BASE_URL },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
      testIgnore: [/phone\.spec/, /frames\.spec/],
    },
    // The phone width from milestone 3's open question 5.
    {
      name: 'phone',
      use: { ...devices['Desktop Chrome'], viewport: { width: 375, height: 812 } },
      testMatch: /phone\.spec/,
    },
    // The frame budget, measured once the others are done, since frames slow down for want of a
    // CPU while other tests run beside it, with none of the time spent in the page's own work.
    {
      name: 'frames',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } },
      testMatch: /frames\.spec/,
      dependencies: ['chromium', 'phone'],
    },
  ],
  webServer: {
    command: `npm run demo:preview -- --port ${String(PORT)} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: process.env.CI === undefined,
    timeout: 30_000,
  },
});
