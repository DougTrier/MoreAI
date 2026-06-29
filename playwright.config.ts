import { defineConfig, devices } from '@playwright/test';

const allowLivePaidE2e = process.env.MORE_AI_ALLOW_LIVE_PAID_E2E === '1';

// Playwright is the default release-regression harness, so it must fail closed:
// real paid/provider execution stays disabled unless a human explicitly opts in
// with MORE_AI_ALLOW_LIVE_PAID_E2E=1 for a dedicated manual-cost test profile.
const noMoneyEnv = {
  MORE_AI_E2E_NO_MONEY: allowLivePaidE2e ? '0' : '1',
  MORE_AI_DISABLE_PAID_PROVIDER_EXECUTION: allowLivePaidE2e ? '0' : '1',
  VITE_MORE_AI_E2E_NO_MONEY: allowLivePaidE2e ? '0' : '1',
};

Object.assign(process.env, noMoneyEnv);

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : 4,
  reporter: 'html',
  timeout: 60000,
  use: {
    baseURL: 'http://localhost:1420',
    trace: 'on-first-retry',
    navigationTimeout: 30000,
    actionTimeout: 15000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'npm run dev',
    env: {
      ...process.env,
      ...noMoneyEnv,
    },
    url: 'http://localhost:1420',
    reuseExistingServer: process.env.MORE_AI_REUSE_EXISTING_SERVER === '1',
    timeout: 120 * 1000,
  },
});
