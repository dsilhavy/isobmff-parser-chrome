import { defineConfig, devices } from '@playwright/test';

const PORT = 4174;

/**
 * Browser tests of the built panel (`dist/panel.html`), outside DevTools: `e2e/panel.ts` stands in for the
 * DevTools page and hands captured segments to the panel as the network bridge does.
 */
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? 'list' : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    locale: 'en-US',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1600, height: 1000 } } }],
  webServer: {
    command: `npm run build && npx vite preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/panel.html`,
    reuseExistingServer: !process.env.CI,
  },
});
