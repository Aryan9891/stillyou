import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  timeout: 60_000,
  use: {
    baseURL: 'http://localhost:3105',
    headless: true,
    launchOptions: {
      args: [
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
      ],
    },
  },
  webServer: {
    command: 'node node_modules/next/dist/bin/next start -p 3105',
    url: 'http://localhost:3105',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
