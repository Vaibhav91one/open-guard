import { defineConfig } from 'playwright/test'

export default defineConfig({
  testDir: './e2e',
  forbidOnly: true,
  build: { external: ['**/server/dist/**'] },
  use: {
    browserName: 'chromium',
    channel: 'chrome',
    viewport: { width: 1440, height: 900 },
    colorScheme: 'light',
    reducedMotion: 'no-preference',
  },
})
